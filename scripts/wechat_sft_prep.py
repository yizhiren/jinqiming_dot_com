#!/usr/bin/env python3
"""
WeChat Multi-Turn SFT & Scheme-2 Style-Transfer Dataset Preparation Pipeline

Strictly local — never commit instance/lora_dataset/ or raw WeChat databases to Git!
Workflow:
  1) Extract compact 2-6 turn private-chat session windows per mode into sharded raw JSON files:
     python3 scripts/wechat_sft_prep.py extract --input /path/to/wechat.db --out-dir ./instance/lora_dataset ...
  2) Judge raw shards for privacy + coherence and synthesize Back-Translation ai_drafts into judged/<mode>_judged.json
     (keeping assistant replies 100% unedited!).
  3) Assemble standard train.jsonl, valid.jsonl (compatible with mlx-lm & Aliyun DashScope), and REVIEW_DATASET.md:
     python3 scripts/wechat_sft_prep.py assemble --dataset-dir ./instance/lora_dataset
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import wechat_ingest as wi  # noqa: E402

# Slightly relaxed from public-RAG list: keeps HR/interview workplace chats while blocking secrets/medical/loans
SFT_HARD_BLOCK_RE = re.compile(
    r"(转账|红包|打款|付款|收款|支付宝|微信支付|银行卡|月供|房贷|车贷|首付|还贷|凑齐|\d+万|借钱|欠款|报销|发票|账单|余额|"
    r"身份证|户口|社保|公积金|密码|验证码|银行账号|开户行|税号|"
    r"门牌|几楼|单元|收货地址|车牌|航班号|酒店房间|体检|病历|确诊|挂号|医保|吃药|药丸|药水|激素|磁共振|心脏|发烧|住院|医院|蛇医|核酸|手术|"
    r"离婚|分手|彩礼|嫁妆|pua|备胎|我妈|我爸|妈妈|爸爸|婆婆|丈母娘|外婆|外公|爷爷|奶奶|"
    r"机密|保密协议|堡垒机|内网密码|工资条|https?://|www\.|"
    r"\[KEY\]|\[ID_CARD\]|\[CARD\]|\[PHONE\]|\[EMAIL\]|\[PRIVATE_URL\]|\[REDACTED\])",
    re.IGNORECASE,
)


def _is_sft_safe_text(text: str, name_index: dict[str, list[str]]) -> bool:
    if SFT_HARD_BLOCK_RE.search(text):
        return False
    if wi.DEICTIC_FILLER_RE.search(text):
        return False
    return not wi.contains_blocked_name(text, name_index)


def _build_tight_turns(raw_msgs: list[dict[str, Any]], burst_gap: int = 25) -> list[dict[str, Any]]:
    cleaned: list[dict[str, Any]] = []
    for m in raw_msgs:
        text = wi.sanitize_text(m["content"], [])
        if not wi.is_noise(text):
            cleaned.append({"is_self": m["is_self"], "content": text, "ts": m["ts"]})
    merged: list[dict[str, Any]] = []
    for msg in cleaned:
        if (
            merged
            and merged[-1]["is_self"] == msg["is_self"]
            and merged[-1]["ts"] is not None
            and msg["ts"] is not None
            and 0 <= (msg["ts"] - merged[-1]["ts"]) <= burst_gap
            and len(merged[-1]["content"]) + len(msg["content"]) <= 160
        ):
            merged[-1]["content"] = f"{merged[-1]['content']} {msg['content']}"
            merged[-1]["ts"] = msg["ts"]
        else:
            merged.append(dict(msg))
    return merged


def _slice_session_windows(
    turns: list[dict[str, Any]],
    name_index: dict[str, list[str]],
    session_gap: int = 180,
) -> list[list[dict[str, str]]]:
    windows: list[list[dict[str, str]]] = []
    current: list[dict[str, Any]] = []

    def flush_window() -> None:
        nonlocal current
        # Trim leading self turns and trailing user turns so every window is user -> ... -> assistant
        while current and current[0]["is_self"]:
            current.pop(0)
        while current and not current[-1]["is_self"]:
            current.pop()
        if len(current) >= 2:
            window = current[:6]
            while window and not window[-1]["is_self"]:
                window.pop()
            if len(window) >= 2 and _validate_window(window, name_index):
                windows.append(
                    [{"role": "assistant" if t["is_self"] else "user", "content": t["content"]} for t in window]
                )
        current = []

    for turn in turns:
        if current and current[-1]["ts"] is not None and turn["ts"] is not None:
            gap = turn["ts"] - current[-1]["ts"]
            if gap < 0 or gap > session_gap or len(current) >= 6:
                flush_window()
        current.append(turn)
    flush_window()
    return windows


def _validate_window(window: list[dict[str, Any]], name_index: dict[str, list[str]]) -> bool:
    # Ensure strict alternating roles, valid lengths, and pre-filter safety
    for idx, turn in enumerate(window):
        if idx > 0 and turn["is_self"] == window[idx - 1]["is_self"]:
            return False
        text = turn["content"]
        if turn["is_self"]:
            if not (1 <= len(text) <= 130):
                return False
        else:
            if not (4 <= len(text) <= 130):
                return False
        if not _is_sft_safe_text(text, name_index):
            return False
    return True


def _score_session_window(turns: list[dict[str, str]]) -> float:
    score = 0.0
    if len(turns) >= 4:
        score += 2.5
    user_text = " ".join(t["content"] for t in turns if t["role"] == "user")
    last_reply = turns[-1]["content"]
    if wi.QUESTION_CUE_RE.search(user_text):
        score += 2.0
    if wi.OPINION_CUE_RE.search(last_reply):
        score += 1.5
    if 1 <= len(last_reply) <= 22:
        score += 1.0
    return score


def _select_stratified_sessions(
    scored: list[tuple[float, str, list[dict[str, str]]]],
    max_records: int,
    max_per_chat: int,
) -> list[list[dict[str, str]]]:
    scored.sort(key=lambda x: (-x[0], -len(x[2]), len(x[2][-1]["content"])))
    quotas = {
        "ultra_short": int(max_records * 0.30),
        "short": int(max_records * 0.45),
        "medium": max_records - int(max_records * 0.30) - int(max_records * 0.45),
    }
    per_chat: Counter[str] = Counter()
    per_last_reply: Counter[str] = Counter()
    buckets: Counter[str] = Counter()
    selected: list[list[dict[str, str]]] = []
    overflow: list[tuple[float, str, list[dict[str, str]]]] = []
    max_same_short = max(5, max_records // 30)

    for item in scored:
        _sc, chat_id, turns = item
        last = turns[-1]["content"]
        bucket = wi._length_bucket(last)
        if per_chat[chat_id] >= max_per_chat:
            continue
        if len(last) <= 6 and per_last_reply[last] >= max_same_short:
            continue
        if buckets[bucket] < quotas[bucket]:
            per_chat[chat_id] += 1
            per_last_reply[last] += 1
            buckets[bucket] += 1
            selected.append(turns)
            if len(selected) >= max_records:
                return selected
        else:
            overflow.append(item)

    for _sc, chat_id, turns in overflow:
        if len(selected) >= max_records:
            break
        last = turns[-1]["content"]
        if per_chat[chat_id] >= max_per_chat:
            continue
        if len(last) <= 6 and per_last_reply[last] >= max_same_short:
            continue
        per_chat[chat_id] += 1
        per_last_reply[last] += 1
        selected.append(turns)
    return selected


def extract_raw_candidates(
    db_path: Path,
    out_dir: Path,
    mode_specs: dict[str, list[str]],
    default_mode: str,
    exclude_names: set[str],
    exclude_pattern: str,
    max_per_mode: int = 320,
    max_per_chat: int = 12,
    shard_size: int = 80,
) -> dict[str, int]:
    chats_msgs, chat_names, contact_names = wi.load_sqlite_chats_with_names(db_path, only_private=True)
    pat = re.compile(exclude_pattern) if exclude_pattern else None
    extra_excluded = set(exclude_names)
    if pat:
        for cid, cname in chat_names.items():
            if pat.search(cname):
                extra_excluded.add(cname)

    grouped = wi.partition_chats_by_mode(
        chats_msgs, chat_names, mode_specs=mode_specs, default_mode=default_mode, exclude_names=extra_excluded
    )
    name_index = wi.build_name_index(contact_names)
    raw_dir = out_dir / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    counts: dict[str, int] = {}

    for mode_id, mode_chats in grouped.items():
        scored: list[tuple[float, str, list[dict[str, str]]]] = []
        seen_keys: set[str] = set()
        for chat_id, raw_msgs in mode_chats.items():
            turns = _build_tight_turns(raw_msgs)
            for win in _slice_session_windows(turns, name_index):
                sig = hashlib.sha1(json.dumps(win, ensure_ascii=False).encode("utf-8")).hexdigest()[:12]
                if sig in seen_keys:
                    continue
                seen_keys.add(sig)
                scored.append((_score_session_window(win), chat_id, win))

        eff_per_chat = max_per_mode if len(mode_chats) <= 2 else max_per_chat
        chosen = _select_stratified_sessions(scored, max_per_mode, eff_per_chat)
        items = [
            {"id": f"sft-{mode_id}-{idx:04d}", "mode": mode_id, "turns": win}
            for idx, win in enumerate(chosen, start=1)
        ]
        (raw_dir / f"{mode_id}_candidates.json").write_text(
            json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        for s_idx in range(0, len(items), shard_size):
            shard_num = s_idx // shard_size + 1
            (raw_dir / f"{mode_id}_shard_{shard_num}.json").write_text(
                json.dumps(items[s_idx : s_idx + shard_size], ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        counts[mode_id] = len(items)
    return counts


def _build_training_samples_for_session(
    mode_id: str, turns: list[dict[str, str]], ai_draft: str
) -> list[dict[str, Any]]:
    samples: list[dict[str, Any]] = [
        {"messages": [{"role": "system", "content": f"mode:{mode_id}"}, *turns]}
    ]
    if ai_draft.strip():
        prior = turns[:-2]
        last_user = turns[-2]["content"]
        last_assistant = turns[-1]["content"]
        rewrite_user = f"{last_user}\n\n<draft>\n{ai_draft.strip()}\n</draft>"
        samples.append(
            {
                "messages": [
                    {"role": "system", "content": f"mode:{mode_id}|rewrite"},
                    *prior,
                    {"role": "user", "content": rewrite_user},
                    {"role": "assistant", "content": last_assistant},
                ]
            }
        )
    return samples


def _load_kept_entries(
    dataset_dir: Path,
) -> tuple[list[dict[str, Any]], Counter[str], Counter[str]]:
    raw_dir = dataset_dir / "raw"
    judged_dir = dataset_dir / "judged"

    raw_by_id: dict[str, dict[str, Any]] = {}
    for raw_file in sorted(raw_dir.glob("*_candidates.json")):
        for item in json.loads(raw_file.read_text(encoding="utf-8")):
            raw_by_id[item["id"]] = item

    kept_entries: list[dict[str, Any]] = []
    drop_reasons: Counter[str] = Counter()
    kept_by_mode: Counter[str] = Counter()

    for judged_file in sorted(judged_dir.glob("*_judged*.json")):
        for j in json.loads(judged_file.read_text(encoding="utf-8")):
            item = raw_by_id.get(j["id"])
            if not item:
                continue
            if j.get("keep"):
                kept_entries.append({**item, "ai_draft": str(j.get("ai_draft", "")).strip()})
                kept_by_mode[item["mode"]] += 1
            else:
                drop_reasons[str(j.get("reason", "filtered"))] += 1
    return kept_entries, kept_by_mode, drop_reasons


def _split_and_write_jsonl(
    out_dir: Path, samples: list[dict[str, Any]], valid_ratio: float, seed: int
) -> tuple[int, int]:
    out_dir.mkdir(parents=True, exist_ok=True)
    rng = random.Random(seed)
    shuffled = list(samples)
    rng.shuffle(shuffled)
    valid_count = int(len(shuffled) * valid_ratio) if valid_ratio > 0 else 0
    valid_samples = shuffled[:valid_count]
    train_samples = shuffled[valid_count:]
    _write_jsonl(out_dir / "train.jsonl", train_samples)
    _write_jsonl(out_dir / "valid.jsonl", valid_samples)
    return len(train_samples), len(valid_samples)


def _format_scheme1_system(mode_id: str, facts: list[str]) -> str:
    clean_facts = [f.strip() for f in facts if f and f.strip()]
    if not clean_facts:
        return f"mode:{mode_id}"
    bullets = "\n".join(f"- {f}" for f in clean_facts)
    return f"mode:{mode_id}\n\n[已知事实]\n{bullets}"


def assemble_dataset(dataset_dir: Path, valid_ratio: float = 0.1, seed: int = 42) -> dict[str, Any]:
    judged_dir = dataset_dir / "judged"
    kept_entries, kept_by_mode, drop_reasons = _load_kept_entries(dataset_dir)

    # Optional technical anchor style-transfer pairs (prevents catastrophic forgetting on work facts)
    tech_anchors_file = judged_dir / "tech_anchors.json"
    tech_anchors: list[dict[str, Any]] = []
    tech_samples: list[dict[str, Any]] = []
    if tech_anchors_file.exists():
        tech_anchors = json.loads(tech_anchors_file.read_text(encoding="utf-8"))
        for anchor in tech_anchors:
            turns = [
                {"role": "user", "content": anchor["user"]},
                {"role": "assistant", "content": anchor["assistant"]},
            ]
            tech_samples.extend(_build_training_samples_for_session("work", turns, anchor.get("ai_draft", "")))

    all_samples: list[dict[str, Any]] = []
    for entry in kept_entries:
        all_samples.extend(_build_training_samples_for_session(entry["mode"], entry["turns"], entry["ai_draft"]))
    all_samples.extend(tech_samples)

    train_count, valid_count = _split_and_write_jsonl(dataset_dir, all_samples, valid_ratio, seed)
    _write_review_doc(
        dataset_dir / "REVIEW_DATASET.md",
        kept_entries,
        kept_by_mode,
        drop_reasons,
        tech_anchors,
        len(tech_samples),
        train_count,
        valid_count,
    )

    return {
        "keptSessions": len(kept_entries),
        "droppedSessions": sum(drop_reasons.values()),
        "keptByMode": dict(kept_by_mode),
        "techSamples": len(tech_samples),
        "trainSamples": train_count,
        "validSamples": valid_count,
    }


def assemble_scheme1_dataset(
    dataset_dir: Path,
    out_dir: Path,
    valid_ratio: float = 0.1,
    seed: int = 42,
    distractor_count: int = 8,
) -> dict[str, Any]:
    judged_dir = dataset_dir / "judged"
    kept_entries, kept_by_mode, drop_reasons = _load_kept_entries(dataset_dir)

    anchors_file = judged_dir / "rag_anchors_scheme1.json"
    rag_anchors: list[dict[str, Any]] = (
        json.loads(anchors_file.read_text(encoding="utf-8")) if anchors_file.exists() else []
    )

    all_samples: list[dict[str, Any]] = [
        {"messages": [{"role": "system", "content": f"mode:{entry['mode']}"}, *entry["turns"]]}
        for entry in kept_entries
    ]

    # Add grounded RAG fact-QA + refusal samples matching production single-pass format
    fact_pool: list[str] = []
    for anchor in rag_anchors:
        facts = [str(f) for f in anchor.get("facts", []) if str(f).strip()]
        fact_pool.extend(facts)
        sys_prompt = _format_scheme1_system(str(anchor.get("mode", "work")), facts)
        all_samples.append(
            {
                "messages": [
                    {"role": "system", "content": sys_prompt},
                    {"role": "user", "content": anchor["user"]},
                    {"role": "assistant", "content": anchor["assistant"]},
                ]
            }
        )

    # RAFT robustness: pair a few casual chats with an irrelevant fact so LoRA ignores stray RAG hits
    added_distractors = 0
    if distractor_count > 0 and fact_pool and kept_entries:
        rng = random.Random(seed + 7)
        picks = rng.sample(kept_entries, min(distractor_count, len(kept_entries)))
        for entry in picks:
            stray_fact = rng.choice(fact_pool)
            sys_prompt = _format_scheme1_system(entry["mode"], [stray_fact])
            all_samples.append({"messages": [{"role": "system", "content": sys_prompt}, *entry["turns"]]})
            added_distractors += 1

    train_count, valid_count = _split_and_write_jsonl(out_dir, all_samples, valid_ratio, seed)
    return {
        "keptSessions": len(kept_entries),
        "droppedSessions": sum(drop_reasons.values()),
        "keptByMode": dict(kept_by_mode),
        "ragAnchors": len(rag_anchors),
        "raftDistractors": added_distractors,
        "trainSamples": train_count,
        "validSamples": valid_count,
    }


def _write_jsonl(path: Path, rows: list[dict[str, Any]]) -> None:
    with path.open("w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")


def _append_drop_reason_table(lines: list[str], drop_reasons: Counter[str]) -> None:
    if not drop_reasons:
        return
    lines.extend(["## 淘汰原因统计", "", "| 淘汰原因 | 拦截段数 |", "| :--- | ---: |"])
    for reason, count in drop_reasons.most_common():
        lines.append(f"| `{reason}` | {count} |")
    lines.append("")


def _append_tech_anchors_section(lines: list[str], tech_anchors: list[dict[str, Any]]) -> None:
    if not tech_anchors:
        return
    lines.extend([f"## 技术/作品风格改写锚点（{len(tech_anchors)} 条）", ""])
    for idx, anchor in enumerate(tech_anchors, start=1):
        lines.append(f"### 锚点 {idx}")
        lines.append(f"- **提问**：{anchor['user']}")
        if anchor.get("ai_draft"):
            lines.append(f"- *AI 反向草稿（Stage 1 模拟输入）*：{anchor['ai_draft']}")
        lines.append(f"- **风格目标回复**：{anchor['assistant']}")
        lines.append("")


def _write_review_doc(
    path: Path,
    kept_entries: list[dict[str, Any]],
    kept_by_mode: Counter[str],
    drop_reasons: Counter[str],
    tech_anchors: list[dict[str, Any]],
    tech_sample_count: int,
    train_count: int,
    valid_count: int,
) -> None:
    lines = [
        "# Scheme-2 个人 LoRA 清洗结果审核报告",
        "",
        f"- **通过精审的真实微信多轮对话**：`{len(kept_entries)}` 段（按模式分布：`{dict(kept_by_mode)}`）",
        f"- **已拦截淘汰的候选段数**：`{sum(drop_reasons.values())}` 段",
        f"- **技术/作品防失智改写锚点**：`{len(tech_anchors)}` 组（产出 `{tech_sample_count}` 条训练样本）",
        f"- **最终产出训练样本**：`train.jsonl` (`{train_count}` 条) + `valid.jsonl` (`{valid_count}` 条)",
        "- **原话保真保证**：所有微信 `assistant` 回复均按 ID 关联回原始导出文本，**未经任何 AI 改写**。",
        "",
    ]
    _append_drop_reason_table(lines, drop_reasons)

    by_mode: dict[str, list[dict[str, Any]]] = {}
    for entry in kept_entries:
        by_mode.setdefault(entry["mode"], []).append(entry)

    for mode_id, entries in by_mode.items():
        lines.extend([f"## 模式：`{mode_id}`（{len(entries)} 段）", ""])
        for idx, entry in enumerate(entries, start=1):
            lines.append(f"### {idx}. `{entry['id']}`")
            for t in entry["turns"]:
                speaker = "对方" if t["role"] == "user" else "本人原话"
                lines.append(f"- **{speaker}**：{t['content']}")
            if entry["ai_draft"]:
                lines.append(f"- *AI 反向草稿（Stage 1 模拟输入）*：{entry['ai_draft']}")
            lines.append("")

    _append_tech_anchors_section(lines, tech_anchors)
    path.write_text("\n".join(lines), encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Prepare multi-turn WeChat SFT & Scheme-2 LoRA datasets.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    ex = sub.add_parser("extract", help="Extract sharded raw candidate windows from wechat.db")
    ex.add_argument("--input", required=True)
    ex.add_argument("--out-dir", default="./instance/lora_dataset")
    ex.add_argument("--mode-spec", action="append", default=[])
    ex.add_argument("--default-mode", default="work")
    ex.add_argument("--exclude-chat", default="")
    ex.add_argument("--exclude-pattern", default="")
    ex.add_argument("--max-per-mode", type=int, default=320)
    ex.add_argument("--max-per-chat", type=int, default=12)
    ex.add_argument("--shard-size", type=int, default=80)

    asm = sub.add_parser("assemble", help="Assemble judged shards into Scheme-2 train.jsonl, valid.jsonl, and REVIEW_DATASET.md")
    asm.add_argument("--dataset-dir", default="./instance/lora_dataset")
    asm.add_argument("--valid-ratio", type=float, default=0.1)

    asm1 = sub.add_parser("assemble-scheme1", help="Assemble single-pass Scheme-1 dataset (RAG facts + direct multi-turn WeChat)")
    asm1.add_argument("--dataset-dir", default="./instance/lora_dataset")
    asm1.add_argument("--out-dir", default="./instance/lora_dataset_scheme1")
    asm1.add_argument("--valid-ratio", type=float, default=0.1)
    asm1.add_argument("--distractor-count", type=int, default=8)

    args = parser.parse_args()
    if args.cmd == "extract":
        counts = extract_raw_candidates(
            db_path=Path(args.input).expanduser().resolve(),
            out_dir=Path(args.out_dir).expanduser().resolve(),
            mode_specs=wi._parse_mode_specs(args.mode_spec),
            default_mode=args.default_mode,
            exclude_names={n.strip() for n in args.exclude_chat.split(",") if n.strip()},
            exclude_pattern=args.exclude_pattern,
            max_per_mode=args.max_per_mode,
            max_per_chat=args.max_per_chat,
            shard_size=args.shard_size,
        )
        print("EXTRACTED_RAW_CANDIDATES:", json.dumps(counts, ensure_ascii=False))
        return 0

    if args.cmd == "assemble-scheme1":
        summary = assemble_scheme1_dataset(
            dataset_dir=Path(args.dataset_dir).expanduser().resolve(),
            out_dir=Path(args.out_dir).expanduser().resolve(),
            valid_ratio=args.valid_ratio,
            distractor_count=args.distractor_count,
        )
        print("ASSEMBLED_SCHEME1:", json.dumps(summary, ensure_ascii=False))
        return 0

    summary = assemble_dataset(Path(args.dataset_dir).expanduser().resolve(), valid_ratio=args.valid_ratio)
    print("ASSEMBLED_DATASET:", json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
