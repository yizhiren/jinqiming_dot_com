#!/usr/bin/env python3
"""
Local WeChat Chat History -> Sanitized Knowledge Base & SFT Staging Pipeline

Runs strictly locally on your computer. Never commit raw WeChat exports or instance/ to Git!
Supports:
  - SQLite 3 exports (wechat.db with contacts/chats/messages tables; supports --only-private)
  - Standard CSV dialogue files (sender / content / timestamp columns)
  - JSON / TXT exports

Recommended privacy-first workflow (review before publishing):
  1) Stage & inspect:
     python3 scripts/wechat_ingest.py \
       --input /path/to/export/wechat.db \
       --only-private \
       --stage-dir ./instance/wechat_staging \
       --max-records 150 \
       --export-sft

  2) Open ./instance/wechat_staging/review_candidates.md and delete any entries you do not want public.

  3) Safely merge remaining entries into ./instance/memories.jsonl (preserves hand-written records):
     python3 scripts/wechat_ingest.py \
       --merge-staging ./instance/wechat_staging \
       --output-dir ./instance
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import re
import sqlite3
import sys
import urllib.request
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any

# Common PII & secret patterns to scrub before saving to knowledge base
PII_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\b(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b"), "[KEY]"),
    (re.compile(r"\b[1-9]\d{5}(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b"), "[ID_CARD]"),
    (re.compile(r"\b\d{16,19}\b"), "[CARD]"),
    (re.compile(r"(?<!\d)1[3-9]\d{9}(?!\d)"), "[PHONE]"),
    (re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"), "[EMAIL]"),
    (re.compile(r"(验证码|校验码|动态码|口令)[^\d]{0,6}\d{4,8}"), r"\1[CODE]"),
    (re.compile(r"(密码|passwd|password)\s*[:：是为]?\s*\S{4,32}", re.IGNORECASE), r"\1:[REDACTED]"),
    (re.compile(r"https?://\S*(token|secret|key|auth|signature)=\S+", re.IGNORECASE), "[PRIVATE_URL]"),
]

# Private-life, financial, medical, address, and confidential work topics excluded from public twin
SENSITIVE_PRIVATE_RE = re.compile(
    r"(转账|红包|打款|付款|收款|支付宝|微信支付|银行卡|工资|薪资|年终奖|房贷|车贷|月供|首付|还贷|凑齐|\d+万|借钱|欠款|报销|发票|账单|余额|"
    r"身份证|户口|社保|公积金|密码|验证码|银行账号|开户行|税号|"
    r"门牌|几楼|单元|收货地址|车牌|航班号|酒店房间|体检|病历|确诊|挂号|医保|吃药|药丸|药水|激素|磁共振|心脏|发烧|住院|医院|蛇医|核酸|手术|"
    r"离婚|分手|彩礼|嫁妆|吵架|pua|备胎|我妈|我爸|妈妈|爸爸|老婆|老公|媳妇|儿子|女儿|婆婆|丈母娘|外婆|外公|爷爷|奶奶|亲戚|"
    r"机密|保密协议|堡垒机|内网密码|离职补偿|裁员|绩效打分|背调|工资条|视频面试|"
    r"\[KEY\]|\[ID_CARD\]|\[CARD\]|\[PHONE\]|\[EMAIL\]|\[PRIVATE_URL\]|\[REDACTED\])",
    re.IGNORECASE,
)

# Context-dependent logistics / ephemeral chat fragments with low standalone value
DEICTIC_FILLER_RE = re.compile(
    r"(发我一下|发你了|发过去了|看下文件|看下群|上面那个|刚才那个|截图|快递|外卖|下班了吗|吃饭了吗|到了吗|"
    r"在吗|在不在|睡了吗|起没起|过来一下|打个电话|语音一下|视频一下|https?://|www\.)",
    re.IGNORECASE,
)

PLACEHOLDER_EXACT = {
    "[图片]", "[动画表情]", "[表情]", "[语音]", "[视频]", "[文件]", "[链接]", "[位置]", "[名片]",
}

XML_OR_SYSTEM_RE = re.compile(r"^\s*(<\?xml|<msg>|<sysmsg>|\[转账\]|\[红包\]|\[引用\]|\[应用消息\]|你撤回了一条消息|.+撤回了一条消息)")

GENERIC_NAME_ALLOWLIST = {
    "微信团队", "文件传输助手", "腾讯新闻", "朋友", "老师", "同事", "同学", "老板", "客户", "群主", "助手", "官方", "客服",
}

QUESTION_CUE_RE = re.compile(r"[？?]|(怎么|为啥|为什么|如何|什么|觉得|推荐|看法|区别|对比|合适|好用|靠谱|吗$|呢$)")
OPINION_CUE_RE = re.compile(r"(其实|说白了|本质|核心|关键|主要|建议|一般|不如|看场景|看情况|取决于|没必要|最怕|重点|逻辑|架构|方案|思路)")


def parse_timestamp(raw: Any) -> float | None:
    if raw is None or raw == "":
        return None
    if isinstance(raw, (int, float)):
        val = float(raw)
        return val / 1000.0 if val > 1e12 else val
    s = str(raw).strip()
    if s.isdigit():
        val = float(s)
        return val / 1000.0 if val > 1e12 else val
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y/%m/%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M:%S"):
        try:
            return datetime.strptime(s[:19], fmt).timestamp()
        except ValueError:
            continue
    return None


def sanitize_text(text: str, extra_words: list[str]) -> str:
    cleaned = re.sub(r"\s+", " ", text.strip())
    for pattern, repl in PII_PATTERNS:
        cleaned = pattern.sub(repl, cleaned)
    for word in extra_words:
        if word:
            cleaned = cleaned.replace(word, "[REDACTED]")
    return cleaned.strip()


def is_noise(text: str) -> bool:
    if not text or text in PLACEHOLDER_EXACT:
        return True
    if XML_OR_SYSTEM_RE.match(text):
        return True
    return bool(re.fullmatch(r"(\[[^\]]{1,12}\]|\s)+", text))


def is_private_safe(text: str, name_index: dict[str, list[str]]) -> bool:
    if SENSITIVE_PRIVATE_RE.search(text):
        return False
    if DEICTIC_FILLER_RE.search(text):
        return False
    return not contains_blocked_name(text, name_index)


def build_name_index(names: set[str]) -> dict[str, list[str]]:
    index: dict[str, list[str]] = {}
    for raw in names:
        name = raw.strip()
        if 2 <= len(name) <= 6 and name not in GENERIC_NAME_ALLOWLIST and re.fullmatch(r"[\u4e00-\u9fff]{2,5}", name):
            index.setdefault(name[:2], []).append(name)
    return index


def contains_blocked_name(text: str, name_index: dict[str, list[str]]) -> bool:
    if not name_index or len(text) < 2:
        return False
    for i in range(len(text) - 1):
        bucket = name_index.get(text[i : i + 2])
        if bucket and any(text.startswith(name, i) for name in bucket):
            return True
    return False


def load_sqlite_chats_with_names(
    db_path: Path, only_private: bool = True
) -> tuple[dict[str, list[dict[str, Any]]], dict[str, str], set[str]]:
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        contact_names = _read_contact_names(conn)
        kind_clause = "AND c.kind = 'person' AND m.chat NOT LIKE '%@chatroom'" if only_private else ""
        chat_rows = conn.execute(
            f"SELECT username, name FROM chats WHERE kind = 'person'" if only_private else "SELECT username, name FROM chats"
        ).fetchall()
        chat_names = {str(u): str(n or "") for u, n in chat_rows}
        query = (
            "SELECT m.chat, m.ts, m.direction, m.text "
            "FROM messages m JOIN chats c ON m.chat = c.username "
            f"WHERE m.type = '文本' AND m.text IS NOT NULL AND m.text != '' {kind_clause} "
            "ORDER BY m.chat, m.ts, m.id"
        )
        by_chat: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for chat_id, ts, direction, text in conn.execute(query):
            by_chat[chat_id].append({"is_self": direction == "out", "content": str(text), "ts": float(ts)})
        for cid in chat_names:
            by_chat.setdefault(cid, [])
        return dict(by_chat), chat_names, contact_names
    finally:
        conn.close()


def load_sqlite_chats(db_path: Path, only_private: bool = True) -> tuple[dict[str, list[dict[str, Any]]], set[str]]:
    by_chat, _chat_names, contact_names = load_sqlite_chats_with_names(db_path, only_private=only_private)
    return by_chat, contact_names


def partition_chats_by_mode(
    chats_msgs: dict[str, list[dict[str, Any]]],
    chat_names: dict[str, str],
    mode_specs: dict[str, list[str]],
    default_mode: str = "work",
    exclude_names: set[str] | None = None,
) -> dict[str, dict[str, list[dict[str, Any]]]]:
    excluded = {n.strip() for n in (exclude_names or set()) if n.strip()}
    name_to_mode: dict[str, str] = {}
    grouped: dict[str, dict[str, list[dict[str, Any]]]] = {default_mode: {}}
    for mode_id, exact_names in mode_specs.items():
        grouped.setdefault(mode_id, {})
        for exact in exact_names:
            name_to_mode[exact.strip()] = mode_id

    for chat_id, msgs in chats_msgs.items():
        cname = chat_names.get(chat_id, "").strip()
        if cname in excluded:
            continue
        target_mode = name_to_mode.get(cname, default_mode)
        grouped[target_mode][chat_id] = msgs
    return grouped


def _read_contact_names(conn: sqlite3.Connection) -> set[str]:
    names: set[str] = set()
    try:
        rows = conn.execute("SELECT display, remark, nick FROM contacts WHERE kind = 'person'").fetchall()
    except sqlite3.Error:
        return names
    for display, remark, nick in rows:
        for val in (display, remark, nick):
            if isinstance(val, str) and val.strip():
                names.add(val.strip())
    return names


def load_messages(input_path: Path, self_names: set[str]) -> list[dict[str, Any]]:
    ext = input_path.suffix.lower()
    if ext == ".csv":
        return _load_csv_messages(input_path, self_names)
    if ext == ".json":
        return _load_json_messages(input_path, self_names)
    if ext in (".txt", ".log"):
        return _load_txt_messages(input_path, self_names)
    raise ValueError(f"Unsupported file format: {ext} (use .db, .csv, .json, or .txt)")


def _load_csv_messages(input_path: Path, self_names: set[str]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    with input_path.open("r", encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            content = row.get("StrContent") or row.get("content") or row.get("message") or row.get("msg") or row.get("text") or ""
            sender = (row.get("NickName") or row.get("Sender") or row.get("sender") or row.get("Talker") or "").strip()
            flag = row.get("IsSender") or row.get("is_sender") or row.get("isSelf")
            is_self = str(flag).strip().lower() in ("1", "true", "yes", "self") if flag not in (None, "") else sender in self_names
            ts = parse_timestamp(row.get("CreateTime") or row.get("StrTime") or row.get("time") or row.get("timestamp"))
            rows.append({"is_self": is_self, "content": content, "ts": ts})
    return rows


def _load_json_messages(input_path: Path, self_names: set[str]) -> list[dict[str, Any]]:
    data = json.loads(input_path.read_text(encoding="utf-8"))
    items = data.get("messages", data) if isinstance(data, dict) else data
    rows: list[dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or item.get("StrContent") or item.get("text") or "")
        sender = str(item.get("sender") or item.get("NickName") or item.get("name") or "").strip()
        if any(k in item for k in ("is_sender", "IsSender", "is_self")):
            flag = item.get("is_sender", item.get("IsSender", item.get("is_self")))
            is_self = str(flag).lower() in ("1", "true", "yes")
        else:
            is_self = sender in self_names
        ts = parse_timestamp(item.get("timestamp") or item.get("CreateTime") or item.get("time"))
        rows.append({"is_self": is_self, "content": content, "ts": ts})
    return rows


def _load_txt_messages(input_path: Path, self_names: set[str]) -> list[dict[str, Any]]:
    line_re = re.compile(r"^(?:(\d{4}[-/]\d{2}[-/]\d{2}\s+\d{2}:\d{2}(?::\d{2})?)\s+)?([^:：]{1,32})[:：]\s*(.+)$")
    rows: list[dict[str, Any]] = []
    for line in input_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        m = line_re.match(line.strip())
        if m:
            rows.append({"is_self": m.group(2).strip() in self_names, "content": m.group(3).strip(), "ts": parse_timestamp(m.group(1))})
    return rows


def merge_consecutive(messages: list[dict[str, Any]], gap_seconds: int = 90) -> list[dict[str, Any]]:
    merged: list[dict[str, Any]] = []
    for msg in messages:
        if (
            merged
            and merged[-1]["is_self"] == msg["is_self"]
            and (merged[-1]["ts"] is None or msg["ts"] is None or abs(msg["ts"] - merged[-1]["ts"]) <= gap_seconds)
            and len(merged[-1]["content"]) + len(msg["content"]) < 320
        ):
            merged[-1]["content"] = f"{merged[-1]['content']} {msg['content']}"
            merged[-1]["ts"] = msg["ts"] or merged[-1]["ts"]
        else:
            merged.append(dict(msg))
    return merged


def infer_topic(text: str) -> tuple[str, list[str]]:
    rules = [
        ("创意与AIGC", ["aigc", "视频", "分镜", "提示词", "设计", "创作", "摄影", "音乐", "电影", "画面", "剪辑"]),
        ("架构与工程", ["架构", "系统", "接口", "服务", "代码", "docker", "数据库", "状态机", "重构", "部署", "性能", "bug", "并发", "内存"]),
        ("AI与Agent", ["agent", "大模型", "llm", "deepseek", "qwen", "gpt", "claude", "rag", "prompt", "微调", "模型", "向量"]),
        ("兴趣与娱乐", ["动漫", "游戏", "漫画", "剧情", "世界观", "旅行", "运动", "读书", "看书"]),
        ("博客与开源", ["博客", "文章", "写作", "记录", "分享", "github", "开源"]),
    ]
    lower = text.lower()
    for topic, kws in rules:
        hits = [kw for kw in kws if kw in lower]
        if hits:
            return topic, hits[:5]
    return "日常思考", ["对话"]


def score_qa_pair(prompt: str, reply: str, topic: str) -> float:
    score = 0.0
    if QUESTION_CUE_RE.search(prompt):
        score += 3.0
    if OPINION_CUE_RE.search(reply):
        score += 2.0
    if topic != "日常思考":
        score += 1.5
    if 6 <= len(prompt) <= 80:
        score += 1.5
    if 1 <= len(reply) <= 22:
        score += 1.5
    elif len(reply) <= 60:
        score += 1.0
    return score


def compute_style_report(
    self_utterances: list[str],
    exported_count: int,
    chat_count: int,
    filtered_sensitive: int,
) -> dict[str, Any]:
    total = max(len(self_utterances), 1)
    avg_len = round(sum(len(u) for u in self_utterances) / total, 1)
    short_ratio = round(sum(1 for u in self_utterances if len(u) <= 20) / total, 3)
    phrase_counter: Counter[str] = Counter()
    for u in self_utterances:
        for seg in re.findall(r"[\u4e00-\u9fff]{2,4}", u):
            if len(seg) >= 2:
                phrase_counter[seg] += 1

    return {
        "scannedPrivateChats": chat_count,
        "totalSelfTurns": len(self_utterances),
        "filteredSensitivePairs": filtered_sensitive,
        "exportedCandidates": exported_count,
        "avgReplyChars": avg_len,
        "shortReplyRatio": short_ratio,
        "exclamationRate": round(sum(1 for u in self_utterances if "!" in u or "！" in u) / total, 3),
        "questionRate": round(sum(1 for u in self_utterances if "?" in u or "？" in u) / total, 3),
        "ellipsisRate": round(sum(1 for u in self_utterances if "..." in u or "……" in u) / total, 3),
        "topFrequentPhrases": [p for p, _ in phrase_counter.most_common(30)],
    }


def extract_private_qa_records(
    chats_msgs: dict[str, list[dict[str, Any]]],
    extra_redact_words: list[str],
    blocked_names: set[str],
    max_records: int = 150,
    max_per_chat: int = 8,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    name_index = build_name_index(blocked_names)
    self_utterances: list[str] = []
    scored_candidates: list[tuple[float, str, dict[str, Any]]] = []
    seen_hashes: set[str] = set()
    filtered_sensitive = 0

    for chat_id, raw_msgs in chats_msgs.items():
        cleaned = _clean_chat_messages(raw_msgs, extra_redact_words)
        turns = merge_consecutive(cleaned)
        filtered_sensitive += _collect_chat_candidates(
            chat_id, turns, name_index, seen_hashes, self_utterances, scored_candidates
        )

    selected = _select_diverse_top(scored_candidates, max_records, max_per_chat)
    report = compute_style_report(self_utterances, len(selected), len(chats_msgs), filtered_sensitive)
    return selected, report


def _clean_chat_messages(raw_msgs: list[dict[str, Any]], extra_words: list[str]) -> list[dict[str, Any]]:
    cleaned: list[dict[str, Any]] = []
    for m in raw_msgs:
        text = sanitize_text(m["content"], extra_words)
        if not is_noise(text):
            cleaned.append({"is_self": m["is_self"], "content": text, "ts": m["ts"]})
    return cleaned


def _collect_chat_candidates(
    chat_id: str,
    turns: list[dict[str, Any]],
    name_index: dict[str, list[str]],
    seen_hashes: set[str],
    self_utterances: list[str],
    scored_candidates: list[tuple[float, str, dict[str, Any]]],
) -> int:
    filtered = 0
    for i, turn in enumerate(turns):
        if not turn["is_self"]:
            continue
        reply = turn["content"]
        self_utterances.append(reply)
        if not (1 <= len(reply) <= 120) or i == 0:
            continue
        prev = turns[i - 1]
        if prev["is_self"] or not (5 <= len(prev["content"]) <= 120):
            continue
        if prev["ts"] is not None and turn["ts"] is not None and not (0 <= turn["ts"] - prev["ts"] <= 300):
            continue
        prompt = prev["content"]
        if not (is_private_safe(prompt, name_index) and is_private_safe(reply, name_index)):
            filtered += 1
            continue
        key = hashlib.sha1(f"{prompt}=>{reply}".encode("utf-8")).hexdigest()[:12]
        if key in seen_hashes:
            continue
        seen_hashes.add(key)
        topic, tags = infer_topic(f"{prompt} {reply}")
        score = score_qa_pair(prompt, reply, topic)
        rec = {
            "id": f"wx-style-{key}",
            "type": "style",
            "topic": topic,
            "tags": tags,
            "userPrompt": prompt,
            "assistantReply": reply,
        }
        scored_candidates.append((score, chat_id, rec))
    return filtered


def _length_bucket(reply: str) -> str:
    n = len(reply)
    if n <= 6:
        return "ultra_short"
    if n <= 22:
        return "short"
    return "medium"


def _select_diverse_top(
    scored_candidates: list[tuple[float, str, dict[str, Any]]],
    max_records: int,
    max_per_chat: int,
) -> list[dict[str, Any]]:
    scored_candidates.sort(key=lambda item: (-item[0], len(item[2]["assistantReply"])))
    bucket_quotas = {
        "ultra_short": int(max_records * 0.35),
        "short": int(max_records * 0.45),
        "medium": max_records - int(max_records * 0.35) - int(max_records * 0.45),
    }
    per_chat_count: Counter[str] = Counter()
    per_reply_count: Counter[str] = Counter()
    bucket_count: Counter[str] = Counter()
    selected: list[dict[str, Any]] = []
    overflow: list[tuple[float, str, dict[str, Any]]] = []
    max_same_reply = max(4, max_records // 25)

    for item in scored_candidates:
        _score, chat_id, rec = item
        reply = rec["assistantReply"]
        bucket = _length_bucket(reply)
        if per_chat_count[chat_id] >= max_per_chat or per_reply_count[reply] >= max_same_reply:
            continue
        if bucket_count[bucket] < bucket_quotas[bucket]:
            per_chat_count[chat_id] += 1
            per_reply_count[reply] += 1
            bucket_count[bucket] += 1
            selected.append(rec)
            if len(selected) >= max_records:
                return selected
        else:
            overflow.append(item)

    for _score, chat_id, rec in overflow:
        if len(selected) >= max_records:
            break
        reply = rec["assistantReply"]
        if per_chat_count[chat_id] >= max_per_chat or per_reply_count[reply] >= max_same_reply:
            continue
        per_chat_count[chat_id] += 1
        per_reply_count[reply] += 1
        selected.append(rec)
    return selected


def extract_multi_mode_records(
    grouped_chats: dict[str, dict[str, list[dict[str, Any]]]],
    extra_redact_words: list[str],
    blocked_names: set[str],
    max_per_mode: int = 80,
    max_per_chat: int = 6,
) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]:
    all_records: list[dict[str, Any]] = []
    mode_reports: dict[str, dict[str, Any]] = {}
    for mode_id, mode_chats in grouped_chats.items():
        effective_per_chat = max_per_mode if len(mode_chats) <= 2 else max_per_chat
        recs, report = extract_private_qa_records(
            mode_chats,
            extra_redact_words=extra_redact_words,
            blocked_names=blocked_names,
            max_records=max_per_mode,
            max_per_chat=effective_per_chat,
        )
        for rec in recs:
            key = rec["id"].split("-")[-1]
            rec["id"] = f"wx-style-{mode_id}-{key}"
            rec["mode"] = mode_id
        all_records.extend(recs)
        mode_reports[mode_id] = report
    return all_records, mode_reports


def _write_review_markdown(path: Path, title: str, records: list[dict[str, Any]]) -> None:
    md_lines = [
        f"# {title}",
        "",
        "> **使用方式**：在编辑器中浏览，**删除任何不想公开的条目块**（保留对应的 `wx-style-...` ID 行即表示保留），保存后执行 `--merge-staging` 安全合入 `instance/memories.jsonl`。",
        f"> 候选总数：**{len(records)}** 条（已排除群聊、隐私敏感词与联系人真名）",
        "",
    ]
    for idx, rec in enumerate(records, start=1):
        md_lines.extend(
            [
                f"## {idx}. `{rec['id']}` · {rec['topic']}",
                f"- **Q**：{rec['userPrompt']}",
                f"- **A**：{rec['assistantReply']}",
                "",
            ]
        )
    path.write_text("\n".join(md_lines), encoding="utf-8")


def _write_sft_jsonl(path: Path, records: list[dict[str, Any]]) -> None:
    with path.open("w", encoding="utf-8") as f:
        for rec in records:
            sample = {
                "messages": [
                    {"role": "user", "content": rec["userPrompt"]},
                    {"role": "assistant", "content": rec["assistantReply"]},
                ]
            }
            f.write(json.dumps(sample, ensure_ascii=False) + "\n")


def write_staging_bundle(
    stage_dir: Path,
    records: list[dict[str, Any]],
    report: dict[str, Any],
    export_sft: bool = False,
) -> None:
    stage_dir.mkdir(parents=True, exist_ok=True)
    with (stage_dir / "candidates.jsonl").open("w", encoding="utf-8") as f:
        for rec in records:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    (stage_dir / "style_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    _write_review_markdown(stage_dir / "review_candidates.md", "微信 1 对 1 私聊语感样板审核清单", records)
    if export_sft:
        _write_sft_jsonl(stage_dir / "sft_candidates.jsonl", records)


def write_multi_mode_staging(
    stage_dir: Path,
    all_records: list[dict[str, Any]],
    mode_reports: dict[str, dict[str, Any]],
    export_sft: bool = False,
) -> None:
    stage_dir.mkdir(parents=True, exist_ok=True)
    with (stage_dir / "candidates.jsonl").open("w", encoding="utf-8") as f:
        for rec in all_records:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    (stage_dir / "mode_reports.json").write_text(
        json.dumps(mode_reports, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    by_mode: dict[str, list[dict[str, Any]]] = {m: [] for m in mode_reports}
    for rec in all_records:
        by_mode.setdefault(str(rec.get("mode", "work")), []).append(rec)
    for mode_id, recs in by_mode.items():
        _write_review_markdown(
            stage_dir / f"review_{mode_id}.md",
            f"微信私聊语感审核清单 · [{mode_id}] 模式",
            recs,
        )
        if export_sft:
            _write_sft_jsonl(stage_dir / f"sft_{mode_id}.jsonl", recs)


def merge_reviewed_candidates(
    candidates_jsonl: Path,
    review_md: Path,
    target_memories_jsonl: Path,
) -> dict[str, int]:
    return _merge_with_review_files(candidates_jsonl, [review_md], target_memories_jsonl)


def merge_staging_dir(stage_dir: Path, target_memories_jsonl: Path) -> dict[str, int]:
    review_files = sorted(stage_dir.glob("review_*.md"))
    if not review_files:
        review_files = [stage_dir / "review_candidates.md"]
    return _merge_with_review_files(stage_dir / "candidates.jsonl", review_files, target_memories_jsonl)


def _merge_with_review_files(
    candidates_jsonl: Path,
    review_files: list[Path],
    target_memories_jsonl: Path,
) -> dict[str, int]:
    approved_ids: set[str] = set()
    id_re = re.compile(r"\bwx-(?:style|fact)-[a-z0-9_-]{6,32}\b")
    for md_file in review_files:
        if md_file.exists():
            approved_ids.update(id_re.findall(md_file.read_text(encoding="utf-8")))

    approved_records: list[dict[str, Any]] = []
    for line in candidates_jsonl.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        rec = json.loads(line)
        if rec.get("id") in approved_ids:
            approved_records.append(rec)

    existing_non_wx: list[dict[str, Any]] = []
    if target_memories_jsonl.exists():
        for line in target_memories_jsonl.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            rec = json.loads(line)
            if not str(rec.get("id", "")).startswith("wx-"):
                existing_non_wx.append(rec)

    target_memories_jsonl.parent.mkdir(parents=True, exist_ok=True)
    with target_memories_jsonl.open("w", encoding="utf-8") as f:
        for rec in existing_non_wx + approved_records:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")

    return {"keptExisting": len(existing_non_wx), "mergedWechat": len(approved_records)}


def _parse_mode_specs(raw_specs: list[str]) -> dict[str, list[str]]:
    specs: dict[str, list[str]] = {}
    for raw in raw_specs:
        if "=" not in raw:
            continue
        mode_id, names_csv = raw.split("=", 1)
        mode_id = mode_id.strip()
        names = [n.strip() for n in names_csv.split(",") if n.strip()]
        if mode_id and names:
            specs.setdefault(mode_id, []).extend(names)
    return specs


def _run_merge_mode(stage_dir: Path, output_dir: Path) -> int:
    summary = merge_staging_dir(stage_dir, output_dir / "memories.jsonl")
    print(
        f"Merged safely into {output_dir / 'memories.jsonl'}: "
        f"kept {summary['keptExisting']} hand-written records + {summary['mergedWechat']} approved WeChat records."
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Sanitize WeChat exports into staged RAG/SFT candidates.")
    parser.add_argument("--input", help="Path to exported WeChat .db / .csv / .json / .txt file")
    parser.add_argument("--self-name", default="我", help="Comma-separated self display names (for CSV/JSON/TXT)")
    parser.add_argument("--only-private", action="store_true", help="SQLite only: exclude group chats")
    parser.add_argument(
        "--mode-spec",
        action="append",
        default=[],
        help="Repeatable mode mapping: mode_id=ExactChatName1,ExactChatName2 (unmatched private chats go to --default-mode)",
    )
    parser.add_argument("--default-mode", default="work", help="Default mode for unmatched chats when using --mode-spec")
    parser.add_argument("--exclude-chat", default="", help="Comma-separated exact chat names to exclude completely")
    parser.add_argument("--stage-dir", default="./instance/wechat_staging", help="Staging directory for review")
    parser.add_argument("--merge-staging", help="Merge reviewed staging dir into --output-dir/memories.jsonl")
    parser.add_argument("--output-dir", default="./instance", help="Target instance directory (gitignored)")
    parser.add_argument("--redact-words", default="", help="Comma-separated custom sensitive words to mask")
    parser.add_argument("--max-records", type=int, default=150, help="Max candidate Q&A records (or per mode when --mode-spec is used)")
    parser.add_argument("--max-per-chat", type=int, default=8, help="Max candidate Q&A records per contact")
    parser.add_argument("--export-sft", action="store_true", help="Also export OpenAI SFT JSONL into staging dir")
    args = parser.parse_args()

    if args.merge_staging:
        return _run_merge_mode(Path(args.merge_staging).expanduser().resolve(), Path(args.output_dir).expanduser().resolve())
    if not args.input:
        print("Error: provide --input or --merge-staging.", file=sys.stderr)
        return 1

    input_path = Path(args.input).expanduser().resolve()
    if not input_path.exists():
        print(f"Error: input file not found: {input_path}", file=sys.stderr)
        return 1

    extra_words = [w.strip() for w in args.redact_words.split(",") if w.strip()]
    exclude_names = {n.strip() for n in args.exclude_chat.split(",") if n.strip()}
    stage_dir = Path(args.stage_dir).expanduser().resolve()
    mode_specs = _parse_mode_specs(args.mode_spec)

    if input_path.suffix.lower() == ".db" and mode_specs:
        chats_msgs, chat_names, contact_names = load_sqlite_chats_with_names(input_path, only_private=args.only_private)
        grouped = partition_chats_by_mode(
            chats_msgs, chat_names, mode_specs, default_mode=args.default_mode, exclude_names=exclude_names
        )
        records, reports = extract_multi_mode_records(
            grouped, extra_words, contact_names, max_per_mode=args.max_records, max_per_chat=args.max_per_chat
        )
        write_multi_mode_staging(stage_dir, records, reports, export_sft=args.export_sft)
        print(f"Staged {len(records)} multi-mode candidates into {stage_dir}")
        for mid, rep in reports.items():
            print(f"  [{mid}] chats={rep['scannedPrivateChats']} turns={rep['totalSelfTurns']} staged={rep['exportedCandidates']}")
        return 0

    if input_path.suffix.lower() == ".db":
        chats_msgs, contact_names = load_sqlite_chats(input_path, only_private=args.only_private)
    else:
        self_names = {s.strip() for s in args.self_name.split(",") if s.strip()}
        chats_msgs, contact_names = {"default": load_messages(input_path, self_names)}, set()

    records, report = extract_private_qa_records(
        chats_msgs, extra_words, contact_names, max_records=args.max_records, max_per_chat=args.max_per_chat
    )
    write_staging_bundle(stage_dir, records, report, export_sft=args.export_sft)
    print(
        f"Staged {len(records)} candidates from {report['scannedPrivateChats']} chats "
        f"({report['totalSelfTurns']} self turns, {report['filteredSensitivePairs']} sensitive pairs filtered)."
    )
    print(f"Review file: {stage_dir / 'review_candidates.md'}")
    print(f"Style report: {stage_dir / 'style_report.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
