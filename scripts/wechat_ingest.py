#!/usr/bin/env python3
"""
Local WeChat Chat History -> Sanitized Knowledge Base Pipeline

Runs strictly locally on your computer. Never commit raw WeChat exports or instance/ to Git!
Supports:
  - CSV exports (MemoTrace / WeChatMsg / PyWxDump / chatlog)
  - JSON exports (list of {sender, is_sender, content, time})
  - TXT exports ("2026-01-01 12:00:00 YourName: message")

Example:
  python3 scripts/wechat_ingest.py \
    --input ~/Downloads/wechat_export.csv \
    --self-name "YourName" \
    --output-dir ./instance \
    --redact-words "sensitive_word_1,internal_code_name"

Optional semantic embeddings (uses OpenAI-compatible embeddings API):
  LLM_API_KEY=sk-... python3 scripts/wechat_ingest.py --input ... --self-name "YourName" --embed
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import re
import sys
import urllib.request
from collections import Counter
from datetime import datetime
from pathlib import Path
from typing import Any

# Common PII & secret patterns to scrub before saving to knowledge base
PII_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    # API keys / Bearer tokens
    (re.compile(r"\b(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b"), "[KEY]"),
    # Chinese 18-digit Resident ID
    (re.compile(r"\b[1-9]\d{5}(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b"), "[ID_CARD]"),
    # Bank card numbers (16-19 digits)
    (re.compile(r"\b\d{16,19}\b"), "[CARD]"),
    # Chinese mobile phone numbers
    (re.compile(r"(?<!\d)1[3-9]\d{9}(?!\d)"), "[PHONE]"),
    # Email addresses
    (re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"), "[EMAIL]"),
    # Verification codes
    (re.compile(r"(验证码|校验码|动态码|口令)[^\d]{0,6}\d{4,8}"), r"\1[CODE]"),
    # Passwords mentioned in chat
    (re.compile(r"(密码|passwd|password)\s*[:：是为]?\s*\S{4,32}", re.IGNORECASE), r"\1:[REDACTED]"),
    # URLs with query tokens
    (re.compile(r"https?://\S*(token|secret|key|auth|signature)=\S+", re.IGNORECASE), "[PRIVATE_URL]"),
]

NOISE_EXACT = {
    "嗯", "嗯嗯", "哦", "哦哦", "好", "好的", "好滴", "好哒", "收到", "ok", "OK",
    "行", "可以", "没问题", "谢谢", "哈哈", "哈哈哈", "哈哈哈哈", "666", "1",
    "[图片]", "[动画表情]", "[语音]", "[视频]", "[文件]", "[链接]", "[位置]", "[名片]",
}

XML_OR_SYSTEM_RE = re.compile(r"^\s*(<\?xml|<msg>|<sysmsg>|\[转账\]|\[红包\]|你撤回了一条消息|.+撤回了一条消息)")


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
    cleaned = text.strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    for pattern, repl in PII_PATTERNS:
        cleaned = pattern.sub(repl, cleaned)
    for word in extra_words:
        if word:
            cleaned = cleaned.replace(word, "[REDACTED]")
    return cleaned.strip()


def is_noise(text: str) -> bool:
    if not text or len(text) < 2:
        return True
    if text in NOISE_EXACT:
        return True
    if XML_OR_SYSTEM_RE.match(text):
        return True
    if re.fullmatch(r"(\[[^\]]{1,10}\]|\s)+", text):
        return True
    return False


def load_messages(input_path: Path, self_names: set[str]) -> list[dict[str, Any]]:
    ext = input_path.suffix.lower()
    rows: list[dict[str, Any]] = []

    if ext == ".csv":
        with input_path.open("r", encoding="utf-8-sig", newline="") as f:
            reader = csv.DictReader(f)
            for row in reader:
                content = (
                    row.get("StrContent")
                    or row.get("content")
                    or row.get("message")
                    or row.get("msg")
                    or row.get("text")
                    or ""
                )
                sender = (
                    row.get("NickName")
                    or row.get("Sender")
                    or row.get("sender")
                    or row.get("Talker")
                    or ""
                ).strip()
                is_sender_raw = row.get("IsSender") or row.get("is_sender") or row.get("isSelf")
                if is_sender_raw is not None and str(is_sender_raw).strip() != "":
                    is_self = str(is_sender_raw).strip().lower() in ("1", "true", "yes", "self")
                else:
                    is_self = sender in self_names
                ts = parse_timestamp(
                    row.get("CreateTime") or row.get("StrTime") or row.get("time") or row.get("timestamp")
                )
                rows.append({"is_self": is_self, "content": content, "ts": ts})

    elif ext == ".json":
        data = json.loads(input_path.read_text(encoding="utf-8"))
        items = data.get("messages", data) if isinstance(data, dict) else data
        for item in items:
            if not isinstance(item, dict):
                continue
            content = str(item.get("content") or item.get("StrContent") or item.get("text") or "")
            sender = str(item.get("sender") or item.get("NickName") or item.get("name") or "").strip()
            if "is_sender" in item or "IsSender" in item or "is_self" in item:
                flag = item.get("is_sender", item.get("IsSender", item.get("is_self")))
                is_self = str(flag).lower() in ("1", "true", "yes")
            else:
                is_self = sender in self_names
            ts = parse_timestamp(item.get("timestamp") or item.get("CreateTime") or item.get("time"))
            rows.append({"is_self": is_self, "content": content, "ts": ts})

    elif ext in (".txt", ".log"):
        line_re = re.compile(
            r"^(?:(\d{4}[-/]\d{2}[-/]\d{2}\s+\d{2}:\d{2}(?::\d{2})?)\s+)?([^:：]{1,32})[:：]\s*(.+)$"
        )
        for line in input_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            m = line_re.match(line.strip())
            if not m:
                continue
            ts = parse_timestamp(m.group(1))
            sender = m.group(2).strip()
            content = m.group(3).strip()
            rows.append({"is_self": sender in self_names, "content": content, "ts": ts})
    else:
        raise ValueError(f"Unsupported file format: {ext} (use .csv, .json, or .txt)")

    return rows


def merge_consecutive(messages: list[dict[str, Any]], gap_seconds: int = 90) -> list[dict[str, Any]]:
    merged: list[dict[str, Any]] = []
    for msg in messages:
        if (
            merged
            and merged[-1]["is_self"] == msg["is_self"]
            and (
                merged[-1]["ts"] is None
                or msg["ts"] is None
                or abs(msg["ts"] - merged[-1]["ts"]) <= gap_seconds
            )
            and len(merged[-1]["content"]) + len(msg["content"]) < 360
        ):
            merged[-1]["content"] = f"{merged[-1]['content']} {msg['content']}"
            merged[-1]["ts"] = msg["ts"] or merged[-1]["ts"]
        else:
            merged.append(dict(msg))
    return merged


def infer_topic(text: str) -> tuple[str, list[str]]:
    rules = [
        ("创意与内容", ["aigc", "视频", "分镜", "提示词", "设计", "创作", "摄影", "音乐", "电影"]),
        ("架构与工程", ["架构", "系统", "接口", "服务", "代码", "docker", "数据库", "状态机", "重构", "部署", "性能", "bug"]),
        ("AI与Agent", ["agent", "大模型", "llm", "deepseek", "qwen", "gpt", "claude", "rag", "prompt", "微调"]),
        ("兴趣与娱乐", ["动漫", "游戏", "漫画", "剧", "剧情", "世界观", "旅行", "运动", "读书"]),
        ("博客与开源", ["博客", "文章", "写作", "记录", "分享", "github", "开源"]),
    ]
    lower = text.lower()
    for topic, kws in rules:
        hits = [kw for kw in kws if kw in lower]
        if hits:
            return topic, hits[:5]
    return "日常聊天", ["日常"]


def build_records(turns: list[dict[str, Any]], max_records: int) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    records: list[dict[str, Any]] = []
    seen_hashes: set[str] = set()
    self_utterances: list[str] = []

    for i, turn in enumerate(turns):
        if not turn["is_self"]:
            continue
        reply = turn["content"]
        self_utterances.append(reply)

        if len(reply) < 8:
            continue

        prev = turns[i - 1] if i > 0 else None
        has_valid_pair = (
            prev is not None
            and not prev["is_self"]
            and len(prev["content"]) >= 4
            and (
                prev["ts"] is None
                or turn["ts"] is None
                or 0 <= (turn["ts"] - prev["ts"]) <= 600
            )
        )

        if has_valid_pair:
            key = hashlib.sha1(f"{prev['content']}=>{reply}".encode("utf-8")).hexdigest()[:12]
            if key in seen_hashes:
                continue
            seen_hashes.add(key)
            topic, tags = infer_topic(prev["content"] + " " + reply)
            records.append(
                {
                    "id": f"wx-style-{key}",
                    "type": "style",
                    "topic": topic,
                    "tags": tags,
                    "userPrompt": prev["content"][:220],
                    "assistantReply": reply[:320],
                }
            )
        elif len(reply) >= 36:
            key = hashlib.sha1(reply.encode("utf-8")).hexdigest()[:12]
            if key in seen_hashes:
                continue
            seen_hashes.add(key)
            topic, tags = infer_topic(reply)
            records.append(
                {
                    "id": f"wx-fact-{key}",
                    "type": "fact",
                    "topic": topic,
                    "tags": tags,
                    "content": reply[:420],
                }
            )

        if len(records) >= max_records:
            break

    # Compute simple linguistic fingerprint report
    avg_len = round(sum(len(u) for u in self_utterances) / max(len(self_utterances), 1), 1)
    bigram_counter: Counter[str] = Counter()
    for u in self_utterances:
        for seg in re.findall(r"[\u4e00-\u9fff]{2,4}", u):
            bigram_counter[seg] += 1

    report = {
        "totalSelfTurns": len(self_utterances),
        "exportedRecords": len(records),
        "avgReplyChars": avg_len,
        "exclamationRate": round(
            sum(1 for u in self_utterances if "!" in u or "！" in u) / max(len(self_utterances), 1),
            3,
        ),
        "questionRate": round(
            sum(1 for u in self_utterances if "?" in u or "？" in u) / max(len(self_utterances), 1),
            3,
        ),
        "topFrequentPhrases": [p for p, _ in bigram_counter.most_common(25)],
    }
    return records, report


def generate_embeddings(
    records: list[dict[str, Any]],
    api_key: str,
    base_url: str,
    model: str,
) -> dict[str, list[float]]:
    embeddings: dict[str, list[float]] = {}
    batch_size = 16
    url = f"{base_url.rstrip('/')}/embeddings"

    for start in range(0, len(records), batch_size):
        batch = records[start : start + batch_size]
        texts = [
            r.get("content") or f"{r.get('userPrompt', '')} {r.get('assistantReply', '')}"
            for r in batch
        ]
        payload = json.dumps({"model": model, "input": texts}).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=payload,
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {api_key}",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=30) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        for rec, item in zip(batch, body.get("data", [])):
            vec = item.get("embedding")
            if vec:
                embeddings[rec["id"]] = vec
        print(f"  embedded {min(start + batch_size, len(records))}/{len(records)} records...")
    return embeddings


def main() -> int:
    parser = argparse.ArgumentParser(description="Sanitize WeChat exports into instance/ RAG knowledge base.")
    parser.add_argument("--input", required=True, help="Path to exported WeChat CSV / JSON / TXT file")
    parser.add_argument("--self-name", required=True, help="Comma-separated self display names in export")
    parser.add_argument("--output-dir", default="./instance", help="Output directory (gitignored)")
    parser.add_argument("--redact-words", default="", help="Comma-separated custom sensitive words to mask")
    parser.add_argument("--max-records", type=int, default=1500, help="Max records to keep")
    parser.add_argument("--embed", action="store_true", help="Also generate DashScope vector embeddings")
    args = parser.parse_args()

    input_path = Path(args.input).expanduser().resolve()
    if not input_path.exists():
        print(f"Error: input file not found: {input_path}", file=sys.stderr)
        return 1

    self_names = {s.strip() for s in args.self_name.split(",") if s.strip()}
    extra_words = [w.strip() for w in args.redact_words.split(",") if w.strip()]

    print(f"[1/4] Reading {input_path} ...")
    raw_msgs = load_messages(input_path, self_names)
    print(f"      Loaded {len(raw_msgs)} raw messages.")

    print("[2/4] Scrubbing PII & filtering noise ...")
    cleaned: list[dict[str, Any]] = []
    for m in raw_msgs:
        text = sanitize_text(m["content"], extra_words)
        if not is_noise(text):
            cleaned.append({"is_self": m["is_self"], "content": text, "ts": m["ts"]})
    turns = merge_consecutive(cleaned)
    print(f"      Kept {len(turns)} clean conversational turns.")

    print("[3/4] Extracting memory facts & style examples ...")
    records, report = build_records(turns, args.max_records)

    out_dir = Path(args.output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    memories_path = out_dir / "memories.jsonl"
    with memories_path.open("w", encoding="utf-8") as f:
        for rec in records:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")

    report_path = out_dir / "style_report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"      Wrote {len(records)} records -> {memories_path}")
    print(f"      Wrote style fingerprint -> {report_path}")

    if args.embed:
        api_key = os.environ.get("EMBEDDING_API_KEY") or os.environ.get("LLM_API_KEY") or ""
        if not api_key:
            print("Error: --embed requires LLM_API_KEY or EMBEDDING_API_KEY env var.", file=sys.stderr)
            return 1
        base_url = os.environ.get(
            "EMBEDDING_BASE_URL", "https://dashscope.aliyuncs.com/compatible-mode/v1"
        )
        model = os.environ.get("EMBEDDING_MODEL", "text-embedding-v4")
        print(f"[4/4] Generating embeddings via {model} ...")
        embeddings = generate_embeddings(records, api_key, base_url, model)
        emb_path = out_dir / "embeddings.json"
        emb_path.write_text(json.dumps(embeddings), encoding="utf-8")
        print(f"      Wrote {len(embeddings)} vectors -> {emb_path}")
    else:
        print("[4/4] Skipped embeddings (pass --embed with LLM_API_KEY to enable vector RAG).")

    print("Done! Remember: NEVER commit instance/ to a public Git repository.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
