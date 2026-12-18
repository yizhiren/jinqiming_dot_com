# 微信聊天记录脱敏与数字分身记忆导入指南

本框架将所有个人配置与私有记忆收敛在 **`instance/`** 目录中（已在 `.gitignore` 中严格忽略），**严禁将原始微信导出文件或 `instance/` 提交到公开 Git 仓库**。

所有清洗、脱敏、切分与向量化操作都在本地电脑完成，最后仅把脱敏后的 `instance/` 同步到服务器即可。

---

## 整体流程

```
微信本地备份 -> 导出 CSV/JSON/TXT -> 本地脱敏脚本 scripts/wechat_ingest.py
  -> 人工抽检 instance/memories.jsonl
  -> (可选) --embed 生成向量索引 instance/embeddings.json
  -> 同步到服务器 <deploy-dir>/instance/
  -> docker compose restart 生效
```

## 第一步：本地导出微信记录

使用开源离线工具（如 `chatlog`、`Weport`、`Moect`、`wechat-exporter` 等）导出精选会话为 **CSV / JSON / TXT**，建议优先选择聊技术、创作、日常观点的会话，排除财务、工作机密与家庭隐私会话。

## 第二步：运行本地脱敏与提取脚本

```bash
python3 scripts/wechat_ingest.py \
  --input ~/Downloads/wechat_chat.csv \
  --self-name "你的微信昵称" \
  --output-dir ./instance \
  --redact-words "敏感词A,不想公开的人名"
```

脚本会自动完成：
1. **PII 敏感信息自动打码**：手机号、身份证号、银行卡号、邮箱、API Key、验证码、密码字段、带 token 的链接。
2. **低价值噪声过滤**：过滤表情、图片占位符、撤回提示、“嗯/好的/收到”等低信息量消息。
3. **连续气泡合并**：将 90 秒内连发的多条消息合并为自然的一轮回复。
4. **双路记忆提取**：输出 `type: "style"`（问答对语感样本）与 `type: "fact"`（长段观点/经历），以及语感统计报告 `instance/style_report.json`。

## 第三步：（可选）生成语义向量索引

配置支持 OpenAI 兼容 Embeddings 的 API Key 后，加上 `--embed` 即可生成 `instance/embeddings.json`，开启「向量语义 + 中文 BM25」混合检索：

```bash
LLM_API_KEY="你的API_KEY" python3 scripts/wechat_ingest.py \
  --input ~/Downloads/wechat_chat.csv \
  --self-name "你的微信昵称" \
  --output-dir ./instance \
  --embed
```

## 第四步：人工抽检 & 同步到服务器

1. 抽检 `instance/memories.jsonl`，确认没有任何不希望公开的隐私内容。
2. 将 `instance/` 上传到服务器并重启容器（绕过 Git 仓库）：

```bash
COPYFILE_DISABLE=1 tar -czf - -C ./instance . | ssh <your-server> 'mkdir -p <deploy-dir>/instance && tar -xzf - -C <deploy-dir>/instance && cd <deploy-dir> && docker compose restart'
```

重启后，健康检查 `/healthz` 中的 `knowledgeSource` 会自动变为 `instance`。
