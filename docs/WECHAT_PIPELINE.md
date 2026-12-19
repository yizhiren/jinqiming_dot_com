# 个人对话语料本地脱敏与 RAG 语感导入指南

> [!IMPORTANT]
> **合规与隐私声明**
> - 本文档仅说明如何对**合规准备的个人对话数据**执行本地脱敏、人工审核与导入，**不涉及任何即时通讯软件聊天记录的导出或解密方法**。
> - 本框架将所有个人配置与私有记忆收敛在 **`instance/`** 目录中（已在 `.gitignore` 中严格忽略），**严禁将原始对话文件、`instance/wechat_staging/` 或 `instance/` 提交到公开 Git 仓库**。
> - 若你希望通过微调获得更自然的个人口语风格（推荐方案），请直接阅读 [**个人对话 LoRA 训练与双引擎接入指南**](LORA_GUIDE.md)。

所有清洗、脱敏、审核与合并操作都在本地电脑完成，最终仅将人工审核通过后的 `instance/` 同步到服务器。

---

## 整体流程（先审核、再安全合并）

```
本地整理好的标准对话数据 (SQLite / CSV / JSON / TXT)
  -> scripts/wechat_ingest.py (--only-private --stage-dir ./instance/wechat_staging)
  -> 本地生成审核清单 instance/wechat_staging/review_candidates.md + 语感报告 style_report.json
  -> 人工审阅并删除不想公开的条目
  -> scripts/wechat_ingest.py (--merge-staging ./instance/wechat_staging --output-dir ./instance)
  -> 保留手写核心记忆并安全追加 wx-style-* 样本
  -> 同步 instance/ 到服务器 -> docker compose restart（服务端自动按 text-embedding-v4 增量补算向量）
```

## 第一步：本地脱敏提取到待审区（支持多模式分流）

支持直读标准结构的 SQLite 对话库（含 `contacts`/`chats`/`messages` 表）以及 CSV/JSON/TXT；可通过重复 `--mode-spec` 将指定联系人精准分流到独立模式（如工作 / 朋友 / 亲人 / 情侣），其余私聊自动归入 `--default-mode`：

```bash
python3 scripts/wechat_ingest.py \
  --input /path/to/export/wechat.db \
  --only-private \
  --default-mode work \
  --mode-spec "friend=联系人A" \
  --mode-spec "family=联系人B" \
  --mode-spec "partner=联系人C" \
  --stage-dir ./instance/wechat_staging \
  --max-records 80 \
  --max-per-chat 6 \
  --export-sft
```

脚本会自动执行五层保护与质量筛选：
1. **仅看 1 对 1 私聊（`--only-private`）**：按 `chat` 独立分组排序，排除所有群聊，防止跨会话串台。
2. **PII 与敏感隐私过滤**：过滤手机号、身份证号、银行卡、密码/验证码、财务/工资/地址/医疗/家庭私事与机密词。
3. **联系人真名自动屏蔽**：从 `contacts` 表建立 2-gram 索引，自动剔除提及他人真实备注名或昵称的问答对。
4. **连续气泡合并与质量打分**：合并 90 秒内连发消息，剔除寒暄/临时事务类碎片，按提问质量、观点表达与跨会话多样性（`--max-per-chat`）精选高信噪比样板。
5. **同时产出三份本地待审文件**：
   - `instance/wechat_staging/review_candidates.md`：人工审核清单
   - `instance/wechat_staging/style_report.json`：全量本人回复的纯统计语言指纹（可直接参考优化 `instance/persona.json`）
   - `instance/wechat_staging/sft_candidates.jsonl`（加上 `--export-sft`）：标准 OpenAI ChatML 格式，供后续需要云端 LoRA/SFT 微调时直接复用

## 第二步：人工审核与安全合并

1. 在编辑器打开 `instance/wechat_staging/review_candidates.md`，**删除任何你不希望在公网出现的条目**后保存。
2. 执行安全合并命令（保留 `instance/memories.jsonl` 里所有手写非 `wx-*` 核心事实，仅替换为审核通过的微信语感样本）：

```bash
python3 scripts/wechat_ingest.py \
  --merge-staging ./instance/wechat_staging \
  --output-dir ./instance
```

## 第三步：同步到服务器并自动补算向量

将 `instance/` 上传到服务器并重启容器（绕过 Git 仓库）；容器启动后会自动按 `EMBEDDING_MODEL` 为新增记忆增量计算向量并复用已有缓存：

```bash
COPYFILE_DISABLE=1 tar -czf - instance/profile.json instance/persona.json instance/memories.jsonl | \
  ssh <your-server> 'tar -xzf - -C <deploy-dir> && cd <deploy-dir> && docker compose restart'
```
