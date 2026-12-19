# Personal Digital Twin Home

简洁极客风格的**开源个人主页与数字分身框架**：以「与本人对话」作为主页核心，融合个人记忆与真实聊天语感，并聚合个人外链与极客命令面板。

**代码与个人数据彻底解耦**：仓库内零个人信息硬编码，默认内置 `templates/` 开箱即用；部署你自己的站点只需填写被 `.gitignore` 忽略的 `instance/` 目录与 `.env`。

---

## 核心特性

- **极简极客界面**：暗黑/浅色双主题、点阵网格画布、顶栏可配置「开源仓库」直达按钮、`⌘K` 快捷命令面板、斜杠命令（`/blog`、`/github`、`/clear`）、SSE 流式打字机、**多模式独立对话历史与专属开场文案/卡片**，以及可配置备案号与实时访问计数的底部 Footer。
- **双引擎按模式路由（RAG + 个人 LoRA）**：支持在 `instance/persona.json` 中为不同对话模式独立指定后端——例如 `工作` 模式走 **混合 RAG + 通用大模型**（精准回答博客/项目/GitHub），`朋友 / 亲人 / 情侣` 模式跳过 RAG 直连**个人风格 LoRA**（兼容本机 `mlx-lm` 与阿里云百炼按量部署，自动关闭思考链 `enable_thinking: false`）；未配置 `LORA_MODEL` 时优雅回退主模型。
- **隐藏后台数据控制台（`/admin`）**：在 `.env` 配置 `ADMIN_TOKEN` 后解锁 `/admin`，查看 PV/UV/对话 7 日趋势、最近访客提问与记忆命中日志、外部知识源同步状态（支持一键手动刷新）及进程遥测，统计数据持久化在 `cache/analytics.json`。
- **双路混合 RAG + 增量向量缓存**：支持中文 BM25 + 云端语义向量（默认阿里云百炼 `text-embedding-v4`）按 `0.68 语义 + 0.32 词法` 融合检索；向量按内容哈希与模型名指纹自动持久化至 `cache/embeddings.json`，重启零重复消耗。
- **外部站点、应用与 GitHub 仓库自动同步**：在 `.env` 配置 `FACT_SITE_URLS`（支持逗号分隔多个博客、独立应用站点或 GitHub 个人主页 URL），后台自动按 `GitHub Repos API / /facts.json → /llms.txt → /search.json → RSS/Atom → HTML` 抓取公开知识并按来源独立缓存。
- **隐私优先的本地语感清洗与 LoRA 管线**：本地离线脚本 [`scripts/wechat_ingest.py`](scripts/wechat_ingest.py) 与 [`scripts/wechat_sft_prep.py`](scripts/wechat_sft_prep.py) 自动完成 PII 打码、多轮会话切片与 ChatML 组装，私密数据永不入公开 Git 仓库。
- **单容器轻量运行**：React + Vite + Express + TypeScript 单镜像运行，常态内存约 15~30 MiB，2C2G 轻量服务器轻松承载。

---

## 3 分钟上手向导

### 方式一：交互式一键初始化（推荐）

```bash
npm install
npm run init:instance
```

向导会依次询问你的域名、姓名、简介、博客/GitHub/作品外链、自动同步站点与模型 API Key（留空可直接体验 Demo 模式），自动生成 `instance/` 下的 3 个配置文件与 `.env`（均已被 `.gitignore` 忽略）。

### 方式二：手动复制模板

```bash
cp .env.example .env
mkdir -p instance
cp templates/profile.example.json instance/profile.json
cp templates/persona.example.json instance/persona.json
cp templates/memories.example.jsonl instance/memories.jsonl
```

### 各配置文件说明

| 文件 | 维护方式 | 用途 |
| :--- | :--- | :--- |
| `instance/profile.json` | 向导生成 / 手动编辑 | 站点域名、标题、开源跳转按钮（`openSourceUrl`）、姓名与图标缩写、身份标签、简介、外链、聊天欢迎语、破冰问题、底部 Footer 版权与备案号 |
| `instance/persona.json` | 向导生成 / 手动编辑 | 人格摘要 `identitySummary`、多模式定义（含 `backend: "primary" \| "lora"` 及各模式专属欢迎文案/开场卡片）、说话原则与 System Prompt 模板 |
| `instance/memories.jsonl` | 手写 / 本地脚本生成 | 每行一条 JSON：`type: "fact"`（个人经历与观点）+ `type: "style"`（真实问答语感样板） |
| `.env` (`FACT_SITE_URLS` / `LORA_MODEL` / `ADMIN_TOKEN`) | 可选配置 | 外部站点/GitHub 自动抓取、个人 LoRA 推理端点及隐藏 `/admin` 数据后台口令 |
| `cache/` | 全自动 | 自动维护向量缓存（`embeddings.json`）、按源同步缓存（`site-facts.json`）与访问对话统计（`analytics.json`） |

---

## 启动与部署

### 本地开发

```bash
npm run dev:server   # 终端 1：启动后端 API (http://localhost:8088)
npm run dev:web      # 终端 2：启动前端 Vite (http://localhost:5173)
```

### Docker 单容器部署

```bash
docker compose up -d --build
```

- 默认监听 `8088` 端口（健康检查：`GET /healthz`），正式上线前在容器前挂载 Caddy / Nginx 接管 `80` / `443` 端口即可。
- 修改 `instance/` 下文件后执行 `docker compose restart` 立即生效；修改 `.env` 后执行 `docker compose up -d --force-recreate`。

---

## 开发与质量验证

```bash
npm run typecheck    # 前后端 TypeScript 类型检查
npm test             # 运行单元测试 (Vitest)
npm run coverage     # 运行覆盖率报告 (V8 + LCOV)
npm run build        # 生产构建
```

---

## 文档与协议

- **网站架构与对话回复原理**：[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- **个人对话 LoRA 训练与双引擎接入指南**：[`docs/LORA_GUIDE.md`](docs/LORA_GUIDE.md)
- **本地对话语料脱敏与 RAG 导入（可选）**：[`docs/WECHAT_PIPELINE.md`](docs/WECHAT_PIPELINE.md)
- **开源协议**：[MIT License](LICENSE)
