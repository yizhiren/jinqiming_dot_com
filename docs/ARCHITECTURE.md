# 系统与 Agent 架构设计

这是一个**配置驱动的通用个人数字分身主页框架**：代码与文档不含任何个人硬编码信息，所有个人身份、域名、外链、人格设定与聊天记忆全部收敛在独立目录 `instance/` 中，与公开代码仓库完全解耦。

---

## 一、网站架构

### 1. 分层架构框图

采用**网关反向代理 + 单容器应用运行时 + 配置数据分层**架构：对外通过标准 `80` / `443` 端口提供 HTTPS 与 SSE 流式访问，容器内同一个 Node.js 22 进程同时承载前端页面托管与对话 API，常态内存约 15~30 MiB。

```mermaid
flowchart TB
    subgraph L1["1. 接入层 · Client"]
        direction LR
        Browser["访客浏览器 (Desktop / Mobile)"]
    end

    subgraph L2["2. 网关层 · Reverse Proxy (公网 TCP 80 / 443)"]
        direction LR
        Port80["TCP 80 · HTTP 自动 301 重定向至 HTTPS"]
        Port443["TCP 443 · HTTPS / TLS 终结 · SSE 透传"]
        Port80 --> Port443
    end

    subgraph L3["3. 表现层 · Presentation"]
        direction LR
        SPA["React + Vite SPA (web/dist)"]
        HTML["HTML 壳层动态注入 (Title / Meta / Favicon)"]
    end

    subgraph L4["4. 应用服务层 · Node 22 单容器 (内网 127.0.0.1:8088)"]
        direction LR
        API["HTTP & SSE 接口 (/api/profile · /api/chat · /healthz)"]
        Guard["IP 限流 & 输入校验"]
        RAG["KnowledgeEngine (混合检索 · Prompt 组装)"]
        LLMClient["LLM Stream Client (SSE 流式转发)"]
    end

    subgraph L5["5. 配置、数据与外部模型层 · Config / Memory / Cloud LLM"]
        direction LR
        Instance["./instance/ (只读挂载 · 个人配置与私有记忆 · 优先覆盖)"]
        Templates["./templates/ (镜像内置 · 通用默认模板 · 缺省回退)"]
        Env[".env (运行密钥 · 模型与限流参数)"]
        CloudLLM["云端大模型 API (OpenAI Compatible · Chat & Embeddings)"]
    end

    L1 -->|"HTTP :80 / HTTPS :443"| L2
    L2 -->|"反向代理 -> 127.0.0.1:8088"| L3
    L3 -->|"静态资源 & API / SSE 请求"| L4
    L4 -->|"配置读取 · 记忆检索 · 云端推理"| L5
```

### 2. 框架与个人配置解耦边界

| 目录 / 文件 | 归属 | 职责 | 改动后生效方式 |
| :--- | :--- | :--- | :--- |
| `web/src/` | 通用框架（入 Git） | 极简极客 UI：身份外链侧栏、流式对话舞台、底部 Footer（访问计数+备案）、隐藏 `/admin` 数据看板 | `docker compose up -d --build` |
| `server/src/app.ts` | 通用框架（入 Git） | HTTP 入口、请求校验、SSE 流输出、HTML 元信息注入、`/api/admin/*` 后台接口 | `docker compose up -d --build` |
| `server/src/analytics.ts` | 通用框架（入 Git） | 访问 PV/UV（加盐哈希去重）、对话审计日志与限流计数持久化（`cache/analytics.json`） | `docker compose up -d --build` |
| `server/src/adminAuth.ts` | 通用框架（入 Git） | `ADMIN_TOKEN` 恒定时间 Bearer 校验（未配置默认关闭后台接口） | `docker compose up -d --build` |
| `server/src/guardrail.ts` | 通用框架（入 Git） | 系统提示词不可覆盖的职责边界与反越狱硬规则 | `docker compose up -d --build` |
| `server/src/rateLimit.ts` | 通用框架（入 Git） | 滑动窗口突发限流 + 单 IP 每日配额 + 全站每日总配额 | `docker compose up -d --build` |
| `server/src/config.ts` | 通用框架（入 Git） | 环境变量解析、`instance/` 优先于 `templates/` 的文件解析 | `docker compose up -d --build` |
| `server/src/rag.ts` | 通用框架（入 Git） | 内存倒排索引（BM25）、余弦混合检索、System Prompt 组装 | `docker compose up -d --build` |
| `server/src/embeddings.ts` | 通用框架（入 Git） | 增量调用 `text-embedding-v4` 补算向量并持久化缓存至 `cache/embeddings.json` | `docker compose up -d --build` |
| `server/src/siteFacts.ts` | 通用框架（入 Git） | 从 `.env` 配置的外部站点（`FACT_SITE_URLS`）异步抓取文章注入 `fact` 记忆 | `docker compose up -d --build` |
| `server/src/llm.ts` | 通用框架（入 Git） | OpenAI 兼容流式推理客户端、无 Key 时通用 Demo 降级 | `docker compose up -d --build` |
| `templates/` | 通用框架（入 Git） | 开箱即用的空白/示例模板，确保新克隆仓库零配置可启动 | `docker compose up -d --build` |
| `instance/` | 个人实例（`.gitignore`） | 站主的域名、姓名、外链、欢迎语、人格与私有记忆 | 同步后 `docker compose restart` |
| `cache/` | 运行缓存（`.gitignore`） | 外部站点按源缓存（`site-facts.json`）、增量向量缓存（`embeddings.json`）与统计日志（`analytics.json`） | 自动创建与增量维护 |
| `.env` | 运行密钥（`.gitignore`） | 大模型/Embedding 参数、API Key、限流阈值、`FACT_SITE_URLS`、后台口令 `ADMIN_TOKEN` | `docker compose up -d --force-recreate` |

### 3. 接口契约

- `GET /` / `GET /admin`：服务端注入 `profile.json` 元信息返回前端 SPA（`/admin` 为隐藏后台控制台路由）。
- `GET /healthz`：健康检查与运行遥测（`mode`、`model`、`profileSource`、`knowledgeSource`、`memoryCounts`）。
- `GET /api/profile`：记录一次访问统计（`?track=0` 跳过计数），下发 `profile.json`（含外链、Footer 备案配置）、运行时状态与公开访问计数 `stats`。
- `POST /api/chat`：请求体 `{ message, history, mode }`，按 `mode` 配置的 `backend` 分流至 **主模型 + RAG** 或 **个人 LoRA 端点**，返回 `text/event-stream`：
  - `event: meta` — 实际路由后端（`primary` / `lora`）、模型名、当前模式与检索耗时（不向公网暴露私有记忆预览）
  - `event: delta` — 模型增量文本分片
  - `event: done` / `event: error` — 结束或异常通知
- `GET /api/admin/overview` & `POST /api/admin/sync`：需 `Authorization: Bearer <ADMIN_TOKEN>`，返回访问 7 日趋势、最近访客提问日志、各知识源条数/更新时间与进程遥测，并支持触发立即同步外部知识源与向量刷新。

### 4. 正式端口与域名接入（80 / 443）

- **正式生产流量**：公网仅开放 `80` 与 `443` 端口——`80` 端口统一 301 重定向至 HTTPS，`443` 端口由反向代理（Caddy / Nginx）终结 TLS 并关闭响应缓冲（保证 SSE 实时输出），转发至本机容器 `127.0.0.1:8088`。
- **中文域名（IDN）**：DNS 解析与反代证书签发配置对应的 Punycode 域名，前端与提示词展示域名直接读取 `instance/profile.json` 的 `site.domain`。
- **开发/未备案联调**：可临时直连容器 `8088` 端口测试，上线接入网关后业务代码无需改动。

---

## 二、Agent（数字分身）与对话回复原理

核心目标是将“个人事实”与“个人说话风格”分离建模，并在本地内存完成毫秒级混合检索，再交由云端大模型流式生成回复。

### 1. 建索引链路（启动与增量向量化）

```mermaid
flowchart LR
    M1["instance/memories.jsonl (个人事实 + 语感)"] --> Merge["KnowledgeEngine 统一内存表"]
    M2["FACT_SITE_URLS 外部站点 -> cache/site-facts.json"] --> Merge
    Merge --> BM25["内存倒排索引 (中文 N-gram + 英文 BM25)"]
    Merge --> Diff["按内容哈希比对 cache/embeddings.json"]
    Diff -->|"仅缺失或变更条目"| EmbAPI["云端 Embedding API (text-embedding-v4)"]
    EmbAPI -->|"批量返回向量并落盘"| VecIdx["内存向量表 (绑定模型名指纹)"]
```

- **自动增量与模型指纹**：`cache/embeddings.json` 同时记录 `EMBEDDING_MODEL` 名称与每条记录的内容哈希——重启时已算过的条目零 API 调用直接复用；切换模型时自动失效重算，防止不同向量空间混算。

### 2. 对话回复全链路（一次提问如何生成回答）

```mermaid
sequenceDiagram
    participant U as 访客浏览器
    participant S as Express + RateLimit + KnowledgeEngine (本机)
    participant E as 云端 Embedding API (text-embedding-v4)
    participant L as 云端 LLM API (OpenAI Compatible)

    U->>S: POST /api/chat { message, history(最近10条) }
    Note over S: 1. 突发限流 + 单IP/全站每日硬配额 & 长度裁剪(<=500字)
    S->>E: 2. 将当前提问 message 编码为 query 向量
    E-->>S: 返回浮点数向量 (失败时自动退化为纯 BM25)
    Note over S: 3. 本机内存双路融合打分 (<1ms)<br/>总分 = 0.68 × 余弦相似度 + 0.32 × BM25<br/>取 Top-4 fact + Top-3 style
    Note over S: 4. 组装消息并强制追加职责红线 (保留原提问)<br/>[system(人设+记忆+绝对职责边界), ...history, user(原提问)]
    S-->>U: SSE event: meta (下发路由后端、模式与检索耗时)
    S->>L: 5. 流式调用 /chat/completions (max_tokens<=2048)
    loop 逐片流式返回
        L-->>S: delta 文本增量
        S-->>U: SSE event: delta (打字机实时渲染)
    end
    S-->>U: SSE event: done
```

**四条核心设计不变量**：
- **防越狱与防刷 Token 治本设计**：开源框架不依赖易被绕过的正则黑名单；费用上限由服务端硬边界兜底（突发限流 + 单 IP 每日 60 次 + 全站每日 500 次 + 输入 ≤ 500 字 + 输出 ≤ 2048 Token），对话职责由强制注入每轮 System Prompt 的不可覆盖边界规则做语义把控。
- **职责分工**：语义向量空间由云端 Embedding 模型决定（解决“零拷贝”与“进程间共享内存”等换词语义召回）；余弦相似度计算、BM25 融合打分与排序全在本机内存完成。
- **原提问不改写**：RAG 捞出的 `fact` 与 `style` 仅注入 `system` 提示词；访客原句作为 `user` 消息原样送入大模型。
- **多轮上下文与每轮重算**：前端携带当前会话最近 10 条历史维持多轮语境；`system` 提示词每轮以最新提问重算 RAG，避免旧话题残留与 Token 膨胀。

### 3. 实例数据模型（`instance/`）

服务启动时按文件逐个解析：若 `instance/<file>` 存在则独占加载实例数据（不会混入 `templates/` 的示例内容），不存在时自动回退到对应模板文件。

| 文件 | 作用 |
| :--- | :--- |
| `instance/profile.json` | 站点域名/标题、身份标签、外链、聊天欢迎语、破冰问题 |
| `instance/persona.json` | 人格摘要、说话原则、口头禅与 System Prompt 模板 |
| `instance/memories.jsonl` | 记忆库：`type: "fact"`（事实与观点）+ `type: "style"`（真实问答语感样本） |
| `cache/embeddings.json` | 自动生成的增量向量缓存（按 `EMBEDDING_MODEL` 与内容哈希维护，缺省时退化为纯 BM25） |

### 4. 离线个人风格 LoRA 生产边界（隐私隔离）

日常语感推荐通过**个人闲聊 LoRA**承载，而非将私密聊天记录直接塞进公网 RAG；所有语料清洗与审核均在本地完成（详见 [`docs/LORA_GUIDE.md`](LORA_GUIDE.md)）：

```
本地合规整理的个人对话语料（仅本地电脑，不进 Git）
  └─> scripts/wechat_sft_prep.py extract
        ├─ 仅提取 1 对 1 私聊 · 25s 连发合并 · 2-6 轮紧凑窗口
        ├─ 硬性 PII / 敏感词 / 联系人姓名索引预过滤
        └─ 按 --shard-size 分片输出待审候选（不截断单段对话）
  └─> 人工 / AI 隐私与连贯性复审（压制单字敷衍词 <= 5%）
  └─> 本机 mlx-lm 盲测 / 云端百炼 LoRA 按 Token 计费部署 -> 仅将 deployed_model ID 写入 .env
```

### 5. 演进扩展点

- **多模式双引擎分流（RAG + 个人 LoRA）**：在 `instance/persona.json` 中为闲聊模式声明 `"backend": "lora"` 并在 `.env` 配置 `LORA_MODEL`（支持本机 `mlx-lm` 或阿里云百炼 `plan: "lora"` 按量部署，默认关闭思考链 `LORA_ENABLE_THINKING=false`），即可在不改动代码的情况下让知识问答走标准大模型 + RAG、日常闲聊直连个人风格 LoRA；详见 [`docs/LORA_GUIDE.md`](LORA_GUIDE.md)。
- **外部站点事实自动同步**：在 `.env` 中配置 `FACT_SITE_URLS`（支持逗号分隔多个博客、应用站点及 GitHub 主页 URL），服务启动后后台自动拉取公开仓库列表或按 `/facts.json -> /llms.txt -> /search.json -> RSS/Atom -> HTML` 级联提取公开知识作为 `fact` 记忆，按源独立持久化缓存并按 `FACT_SITE_REFRESH_HOURS` 定时刷新。
- **工具调用扩展**：当前为无副作用的记忆对话 Agent；如需扩展实时查询能力，可在 `server/src/llm.ts` 接入 OpenAI `tools` 循环，并在 SSE 协议中新增 `tool` 事件。
