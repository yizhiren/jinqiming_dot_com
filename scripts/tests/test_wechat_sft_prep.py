import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import wechat_sft_prep as wsp  # noqa: E402


def create_sft_mock_db(db_path: Path) -> None:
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
        INSERT INTO contacts VALUES ('u_hr', '某公司HR', 'HR', '某公司HR', '', 'person');
        INSERT INTO contacts VALUES ('u_pal', '老友', '老友', '', '', 'person');
        INSERT INTO contacts VALUES ('u_prop', '物业小张', '物业小张', '', '', 'person');
        INSERT INTO chats VALUES ('u_hr', '某公司HR', 'person', 4, 1000, 1200, '');
        INSERT INTO chats VALUES ('u_pal', '老友', 'person', 6, 2000, 2200, '');
        INSERT INTO chats VALUES ('u_prop', '物业小张', 'person', 2, 3000, 3020, '');

        -- HR conversation kept in work mode (2 turns within 180s)
        INSERT INTO messages(chat,local_id,ts,sender,sender_name,direction,raw_type,type,text) VALUES
          ('u_hr', 1, 1000, 'u_hr', '某公司HR', 'in', 1, '文本', '您好，方便约个时间聊聊架构师岗位吗？'),
          ('u_hr', 2, 1040, 'self', '我', 'out', 1, '文本', '可以，明天晚上七点后都行');

        -- Friend multi-turn conversation with ultra-short reply '哦'
        INSERT INTO messages(chat,local_id,ts,sender,sender_name,direction,raw_type,type,text) VALUES
          ('u_pal', 3, 2000, 'u_pal', '老友', 'in', 1, '文本', '我刚买了个新机械键盘'),
          ('u_pal', 4, 2015, 'self', '我', 'out', 1, '文本', '哦'),
          ('u_pal', 5, 2050, 'u_pal', '老友', 'in', 1, '文本', '手感贼爽你要不要试试'),
          ('u_pal', 6, 2080, 'self', '我', 'out', 1, '文本', '行吧 下次去你那摸一下');

        -- Property service chat (excluded by exclude_pattern)
        INSERT INTO messages(chat,local_id,ts,sender,sender_name,direction,raw_type,type,text) VALUES
          ('u_prop', 7, 3000, 'u_prop', '物业小张', 'in', 1, '文本', '明天上午停水检修'),
          ('u_prop', 8, 3010, 'self', '我', 'out', 1, '文本', '好的知道了');
        """
    )
    conn.commit()
    conn.close()


class WeChatSftPrepTests(unittest.TestCase):
    def test_extracts_tight_multiturn_sessions_keeps_hr_and_ultra_short_replies(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            db_path = root / "wechat.db"
            out_dir = root / "lora_ds"
            create_sft_mock_db(db_path)

            stats = wsp.extract_raw_candidates(
                db_path=db_path,
                out_dir=out_dir,
                mode_specs={"friend": ["老友"]},
                default_mode="work",
                exclude_names=set(),
                exclude_pattern=r"物业|房东",
                max_per_mode=20,
                max_per_chat=10,
                shard_size=10,
            )
            self.assertEqual(stats["work"], 1)
            self.assertEqual(stats["friend"], 1)

            friend_items = json.loads((out_dir / "raw" / "friend_candidates.json").read_text(encoding="utf-8"))
            self.assertEqual(len(friend_items), 1)
            turns = friend_items[0]["turns"]
            self.assertEqual(len(turns), 4)
            self.assertEqual(turns[1]["content"], "哦")
            self.assertEqual(turns[3]["content"], "行吧 下次去你那摸一下")

    def test_assemble_preserves_original_assistant_text_and_builds_scheme2_pairs(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            raw_dir = root / "raw"
            judged_dir = root / "judged"
            raw_dir.mkdir(parents=True)
            judged_dir.mkdir(parents=True)

            raw_items = [
                {
                    "id": "sft-friend-0001",
                    "mode": "friend",
                    "turns": [
                        {"role": "user", "content": "周末去爬山吗"},
                        {"role": "assistant", "content": "哦 不太想去"},
                    ],
                },
                {
                    "id": "sft-friend-0002",
                    "mode": "friend",
                    "turns": [
                        {"role": "user", "content": "张三把钱转给你了吗"},
                        {"role": "assistant", "content": "转了"},
                    ],
                },
            ]
            (raw_dir / "friend_candidates.json").write_text(json.dumps(raw_items, ensure_ascii=False), encoding="utf-8")
            judged_items = [
                {
                    "id": "sft-friend-0001",
                    "keep": True,
                    "reason": "clean casual",
                    "ai_draft": "谢谢你的邀请呀！不过我这周末可能比较累，暂时不太想去爬山，下次有机会再一起吧！",
                },
                {
                    "id": "sft-friend-0002",
                    "keep": False,
                    "reason": "private name and money",
                    "ai_draft": "",
                },
            ]
            (judged_dir / "friend_judged.json").write_text(json.dumps(judged_items, ensure_ascii=False), encoding="utf-8")

            summary = wsp.assemble_dataset(root, valid_ratio=0.0)
            self.assertEqual(summary["keptSessions"], 1)
            self.assertEqual(summary["droppedSessions"], 1)
            # 1 direct sample + 1 style-transfer rewrite sample = 2 training samples
            self.assertEqual(summary["trainSamples"], 2)

            train_rows = [
                json.loads(line)
                for line in (root / "train.jsonl").read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
            sys_tags = {r["messages"][0]["content"] for r in train_rows}
            self.assertEqual(sys_tags, {"mode:friend", "mode:friend|rewrite"})
            # Original assistant text must remain byte-for-byte intact
            for row in train_rows:
                self.assertEqual(row["messages"][-1]["content"], "哦 不太想去")
            self.assertTrue((root / "REVIEW_DATASET.md").exists())
            review_md = (root / "REVIEW_DATASET.md").read_text(encoding="utf-8")
            self.assertIn("private name and money", review_md)

    def test_assemble_renders_tech_anchors_and_drop_summary_in_review_doc(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            raw_dir = root / "raw"
            judged_dir = root / "judged"
            raw_dir.mkdir(parents=True)
            judged_dir.mkdir(parents=True)
            (raw_dir / "work_candidates.json").write_text("[]", encoding="utf-8")
            (judged_dir / "work_judged.json").write_text("[]", encoding="utf-8")
            anchors = [
                {
                    "user": "你的框架怎么部署？",
                    "ai_draft": "你好！直接用 Docker 一键部署就可以啦！",
                    "assistant": "单容器直接跑，配置丢 instance/ 里就行。",
                }
            ]
            (judged_dir / "tech_anchors.json").write_text(json.dumps(anchors, ensure_ascii=False), encoding="utf-8")

            summary = wsp.assemble_dataset(root, valid_ratio=0.0)
            self.assertEqual(summary["techSamples"], 2)
            review_md = (root / "REVIEW_DATASET.md").read_text(encoding="utf-8")
            self.assertIn("技术/作品风格改写锚点", review_md)
            self.assertIn("你的框架怎么部署？", review_md)
            self.assertIn("单容器直接跑，配置丢 instance/ 里就行。", review_md)

    def test_assemble_scheme1_omits_rewrite_and_injects_rag_facts_in_system(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            raw_dir = root / "raw"
            judged_dir = root / "judged"
            out_dir = root / "scheme1_out"
            raw_dir.mkdir(parents=True)
            judged_dir.mkdir(parents=True)

            raw_items = [
                {
                    "id": "sft-partner-0001",
                    "mode": "partner",
                    "turns": [
                        {"role": "user", "content": "晚上吃啥"},
                        {"role": "assistant", "content": "随便吃点"},
                    ],
                }
            ]
            judged_items = [
                {
                    "id": "sft-partner-0001",
                    "keep": True,
                    "reason": "ok",
                    "ai_draft": "晚上我们可以去吃火锅或者日料呀！",
                }
            ]
            rag_anchors = [
                {
                    "mode": "work",
                    "facts": ["示例应用（app.example.com）是自主 Agent 驱动的创作工作台。"],
                    "user": "你的示例应用是什么？",
                    "assistant": "自主 Agent 驱动的创作工作台，域名 app.example.com。",
                },
                {
                    "mode": "work",
                    "facts": [],
                    "user": "帮我写个冒泡排序",
                    "assistant": "不代写通用代码，这里只聊我自己的项目和架构。",
                },
            ]
            (raw_dir / "partner_candidates.json").write_text(json.dumps(raw_items, ensure_ascii=False), encoding="utf-8")
            (judged_dir / "partner_judged.json").write_text(json.dumps(judged_items, ensure_ascii=False), encoding="utf-8")
            (judged_dir / "rag_anchors_scheme1.json").write_text(json.dumps(rag_anchors, ensure_ascii=False), encoding="utf-8")

            summary = wsp.assemble_scheme1_dataset(
                dataset_dir=root,
                out_dir=out_dir,
                valid_ratio=0.0,
                distractor_count=0,
            )
            self.assertEqual(summary["keptSessions"], 1)
            self.assertEqual(summary["ragAnchors"], 2)
            self.assertEqual(summary["trainSamples"], 3)

            train_rows = [
                json.loads(line)
                for line in (out_dir / "train.jsonl").read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
            sys_prompts = [r["messages"][0]["content"] for r in train_rows]
            # No |rewrite tags and no <draft> blocks in Scheme 1
            for row in train_rows:
                self.assertNotIn("|rewrite", row["messages"][0]["content"])
                for m in row["messages"]:
                    self.assertNotIn("<draft>", m["content"])
            self.assertIn("mode:partner", sys_prompts)
            self.assertTrue(any("[已知事实]" in sp and "app.example.com" in sp for sp in sys_prompts))
            self.assertIn("mode:work", sys_prompts)
            # Scheme-2 directory must stay untouched
            self.assertFalse((root / "train.jsonl").exists())


if __name__ == "__main__":
    unittest.main()
