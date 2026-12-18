import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import wechat_ingest as wi  # noqa: E402


def create_mock_wechat_db(db_path: Path) -> None:
    conn = sqlite3.connect(db_path)
    conn.executescript(
        """
        CREATE TABLE contacts(username text primary key, display text, nick text, remark text, alias text, kind text);
        CREATE TABLE chats(username text primary key, name text, kind text, msg_count int, first_ts int, last_ts int, summary text);
        CREATE TABLE messages(
          id integer primary key autoincrement,
          chat text, local_id int, ts int, sender text, sender_name text,
          direction text, raw_type int, type text, text text
        );
        INSERT INTO contacts VALUES ('u_alice', '张小明', 'Alice', '张小明', '', 'person');
        INSERT INTO contacts VALUES ('u_bob', 'Bob', 'Bob', '', '', 'person');
        INSERT INTO contacts VALUES ('u_bob2', 'Bob哥哥', 'Bob哥哥', '', '', 'person');
        INSERT INTO chats VALUES ('u_alice', '张小明', 'person', 8, 1000, 2000, '');
        INSERT INTO chats VALUES ('u_bob', 'Bob', 'person', 4, 1000, 2000, '');
        INSERT INTO chats VALUES ('u_bob2', 'Bob哥哥', 'person', 2, 1000, 2000, '');
        INSERT INTO chats VALUES ('g_room@chatroom', '技术交流群', 'group', 2, 1000, 2000, '');

        -- Valid private 1-on-1 Q&A with burst merge
        INSERT INTO messages(chat,local_id,ts,sender,sender_name,direction,raw_type,type,text) VALUES
          ('u_alice', 1, 1000, 'u_alice', '张小明', 'in', 1, '文本', '你觉得微服务架构拆分最容易踩什么坑？'),
          ('u_alice', 2, 1020, 'self_id', '我', 'out', 1, '文本', '说白了最容易踩的坑就是过早拆分，'),
          ('u_alice', 3, 1040, 'self_id', '我', 'out', 1, '文本', '团队没那么大却整了一堆分布式事务和链路排障成本。');

        -- Sensitive financial private Q&A (must be filtered out)
        INSERT INTO messages(chat,local_id,ts,sender,sender_name,direction,raw_type,type,text) VALUES
          ('u_alice', 4, 1500, 'u_alice', '张小明', 'in', 1, '文本', '那笔报销转账你收到没有？'),
          ('u_alice', 5, 1520, 'self_id', '我', 'out', 1, '文本', '银行卡刚收到转账，密码我已经改好了。');

        -- Mentions real contact remark name (must be filtered out)
        INSERT INTO messages(chat,local_id,ts,sender,sender_name,direction,raw_type,type,text) VALUES
          ('u_bob', 6, 1600, 'u_bob', 'Bob', 'in', 1, '文本', '周末还约张小明一起吃饭吗？'),
          ('u_bob', 7, 1620, 'self_id', '我', 'out', 1, '文本', '我回头问一下张小明这周有没有空一起聊聊。');

        -- Valid private Q&A in another chat
        INSERT INTO messages(chat,local_id,ts,sender,sender_name,direction,raw_type,type,text) VALUES
          ('u_bob', 8, 2000, 'u_bob', 'Bob', 'in', 1, '文本', 'AI Agent 落地怎么避免模型乱来？'),
          ('u_bob', 9, 2030, 'self_id', '我', 'out', 1, '文本', '核心是把状态机和接口边界写死，让确定性代码兜底，别把流程控制全扔给大模型玄学发挥。'),
          ('u_bob', 12, 2400, 'u_bob', 'Bob', 'in', 1, '文本', '我下午打算去趟书店逛逛'),
          ('u_bob', 13, 2420, 'self_id', '我', 'out', 1, '文本', '哦'),
          ('u_bob', 14, 2800, 'u_bob', 'Bob', 'in', 1, '文本', '最近月供压力太大了还要做磁共振'),
          ('u_bob', 15, 2820, 'self_id', '我', 'out', 1, '文本', '月供可以少还一点先去医院看看');

        -- Group chat message (must be excluded when only_private=True)
        INSERT INTO messages(chat,local_id,ts,sender,sender_name,direction,raw_type,type,text) VALUES
          ('g_room@chatroom', 10, 3000, 'u_alice', 'Alice', 'in', 1, '文本', '群里有人用过 Docker 吗？'),
          ('g_room@chatroom', 11, 3020, 'self_id', '我', 'out', 1, '文本', '群里回复测试：单容器部署最省心，监控也简单。');
        """
    )
    conn.commit()
    conn.close()


class WeChatIngestTests(unittest.TestCase):
    def test_sqlite_private_only_filters_groups_sensitive_and_contact_names(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            db_path = Path(td) / "wechat.db"
            create_mock_wechat_db(db_path)

            chats_msgs, contact_names = wi.load_sqlite_chats(db_path, only_private=True)
            self.assertEqual(set(chats_msgs.keys()), {"u_alice", "u_bob", "u_bob2"})
            self.assertIn("张小明", contact_names)

            records, report = wi.extract_private_qa_records(
                chats_msgs,
                extra_redact_words=[],
                blocked_names=contact_names,
                max_records=20,
                max_per_chat=5,
            )
            self.assertEqual(len(records), 3)
            prompts = [r["userPrompt"] for r in records]
            replies = [r["assistantReply"] for r in records]
            self.assertTrue(any("微服务架构" in p for p in prompts))
            self.assertTrue(any("AI Agent" in p for p in prompts))
            self.assertIn("哦", replies)
            self.assertTrue(all("转账" not in r and "张小明" not in r and "月供" not in r for r in replies))
            self.assertTrue(all("群里回复" not in r for r in replies))
            self.assertGreaterEqual(report["totalSelfTurns"], 3)

    def test_staging_review_and_safe_merge_preserves_handwritten_memories(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            stage_dir = root / "staging"
            memories_path = root / "memories.jsonl"
            memories_path.write_text(
                json.dumps({"id": "qm-fact-01", "type": "fact", "topic": "核心", "content": "手写记忆"}, ensure_ascii=False)
                + "\n"
                + json.dumps({"id": "wx-style-old", "type": "style", "topic": "旧", "userPrompt": "旧", "assistantReply": "旧"}, ensure_ascii=False)
                + "\n",
                encoding="utf-8",
            )

            candidates = [
                {
                    "id": "wx-style-aaa111",
                    "type": "style",
                    "topic": "架构与工程",
                    "tags": ["架构"],
                    "userPrompt": "怎么看架构拆分？",
                    "assistantReply": "先跑通最小闭环再拆边界。",
                },
                {
                    "id": "wx-style-bbb222",
                    "type": "style",
                    "topic": "日常聊天",
                    "tags": ["日常"],
                    "userPrompt": "待删除条目？",
                    "assistantReply": "这条会在审核文档中被删除。",
                },
            ]
            wi.write_staging_bundle(stage_dir, candidates, {"totalSelfTurns": 10}, export_sft=True)
            review_md = stage_dir / "review_candidates.md"
            self.assertTrue(review_md.exists())
            self.assertTrue((stage_dir / "sft_candidates.jsonl").exists())

            # Simulate user deleting wx-style-bbb222 from review_candidates.md
            filtered_md = "\n".join(
                line for line in review_md.read_text(encoding="utf-8").splitlines()
                if "wx-style-bbb222" not in line
            )
            review_md.write_text(filtered_md, encoding="utf-8")

            summary = wi.merge_reviewed_candidates(
                stage_dir / "candidates.jsonl",
                review_md,
                memories_path,
            )
            self.assertEqual(summary["keptExisting"], 1)
            self.assertEqual(summary["mergedWechat"], 1)

            merged_lines = [
                json.loads(line)
                for line in memories_path.read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
            ids = [r["id"] for r in merged_lines]
            self.assertEqual(ids, ["qm-fact-01", "wx-style-aaa111"])

    def test_multi_mode_routing_exact_match_and_per_mode_staging_merge(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            db_path = root / "wechat.db"
            create_mock_wechat_db(db_path)

            chats_msgs, chat_names, contact_names = wi.load_sqlite_chats_with_names(
                db_path, only_private=True
            )
            grouped = wi.partition_chats_by_mode(
                chats_msgs,
                chat_names,
                mode_specs={"friend": ["Bob"]},
                default_mode="work",
                exclude_names={"Bob哥哥"},
            )
            self.assertEqual(set(grouped["friend"].keys()), {"u_bob"})
            self.assertNotIn("u_bob2", grouped["work"])
            self.assertIn("u_alice", grouped["work"])

            stage_dir = root / "stage_modes"
            all_records, mode_reports = wi.extract_multi_mode_records(
                grouped,
                extra_redact_words=[],
                blocked_names=contact_names,
                max_per_mode=20,
                max_per_chat=5,
            )
            self.assertEqual(set(mode_reports.keys()), {"work", "friend"})
            modes_found = {r["mode"] for r in all_records}
            self.assertEqual(modes_found, {"work", "friend"})

            wi.write_multi_mode_staging(stage_dir, all_records, mode_reports, export_sft=True)
            self.assertTrue((stage_dir / "review_work.md").exists())
            self.assertTrue((stage_dir / "review_friend.md").exists())
            self.assertTrue((stage_dir / "mode_reports.json").exists())
            self.assertTrue((stage_dir / "sft_friend.jsonl").exists())

            # Deleting all entries from review_work.md leaves only friend entries on merge
            (stage_dir / "review_work.md").write_text("# empty\n", encoding="utf-8")
            memories_path = root / "memories.jsonl"
            summary = wi.merge_staging_dir(stage_dir, memories_path)
            self.assertEqual(summary["mergedWechat"], 2)
            merged = [json.loads(line) for line in memories_path.read_text(encoding="utf-8").splitlines() if line.strip()]
            self.assertTrue(all(r["mode"] == "friend" for r in merged))


if __name__ == "__main__":
    unittest.main()
