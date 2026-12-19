# 个人对话 LoRA 训练与双引擎接入指南

本指南面向希望为数字分身赋予**真实个人口语风格**的开发者，完整说明如何将本地合规准备的个人对话语料清洗为训练集、在本地（Apple Silicon）或云端（阿里云百炼）完成 LoRA 微调，并以**「工作走 RAG + 通用大模型，闲聊走个人 LoRA」**的双引擎模式接入本框架。

> [!IMPORTANT]
> **合规与隐私声明**
> - 本文档**不提供也不涉及**任何即时通讯软件聊天记录的导出、提取或解密方法。
> - 请仅使用你**合法拥有且已取得相关对话方知情同意**的个人对话语料；所有原始数据、待审中间文件、微调产物与 `instance/` 目录均已被 `.gitignore` 忽略，**严禁提交至公开 Git 仓库**。

---

## 一、推荐架构：按 UI 模式显式双引擎分流

单纯把几条聊天示例塞进 System Prompt（Few-shot RAG），很难压过通用大模型强大的 RLHF“热心客服腔”（如感叹号、分点列表、主动追问）；而让轻量级个人 LoRA 硬扛硬核技术/项目 RAG 问答，又容易丢失细节或被越狱。

因此本框架原生支持**按模式显式路由**，让两类模型各司其职，首字延迟全部保持在 1 秒以内：

```mermaid
flowchart LR
    UI["前端模式切换<br/>(各模式维护独立会话历史与开场卡片)"] -->|"work (backend: primary)"| RAG["混合 RAG 检索<br/>BM25 + Embedding + 强越界护栏"]
    RAG --> Primary["标准通用大模型<br/>(准确回答博客 / 项目 / 架构)"]
    UI -->|"friend / family / partner<br/>(backend: lora)"| LoRA["三合一个人闲聊 LoRA<br/>system: mode:&lt;id&gt; · 跳过 RAG · 关闭思考链"]
```

**为什么只训「1 个多模式 LoRA」，而不是为每个模式各训 1 个？**
1. **底层语感共享、防小样本过拟合**：不同关系的聊天共用你本人的底层说话习惯（句长分布、标点习惯、停顿节奏），`system: "mode:<id>"` 只需学习彼此间的亲疏微调，单模式哪怕只有 80–120 段对话也能稳健泛化。
2. **部署与保活成本最低**：云端只需维护 1 个按量部署实例、`.env` 里填 1 行 `LORA_MODEL=` 即可同时驱动多个闲聊模式。

---

## 二、语料准备与反坍塌清洗

### 1. 支持的输入结构
清洗脚本 [`scripts/wechat_sft_prep.py`](../scripts/wechat_sft_prep.py) 与 [`scripts/wechat_ingest.py`](../scripts/wechat_ingest.py) 均以你本地已经整理好的标准结构化对话数据作为输入（支持标准 SQLite 对话表 `contacts` / `chats` / `messages`，或转换为标准 CSV / JSON / TXT 对话记录）。

### 2. 抽取紧凑多轮会话窗口

```bash
python3 scripts/wechat_sft_prep.py extract \
  --input /path/to/your-local-dialogues.db \
  --out-dir ./instance/lora_dataset_chat \
  --default-mode work \
  --mode-spec "friend=联系人A" \
  --mode-spec "family=联系人B" \
  --mode-spec "partner=联系人C" \
  --exclude-chat "排除联系人1,排除联系人2" \
  --exclude-pattern "物业|快递|外卖|银行|客服" \
  --max-per-mode 300 \
  --shard-size 100
```

脚本会按以下确定性规则生成 **2–6 轮**（即 **1–3 个完整「对方说 → 我回」来回**，强制以 `user` 开头、`assistant` 结尾）的紧凑对话候选分片（写入 `instance/lora_dataset_chat/raw/`）：
- **仅看 1 对 1 私聊**：剔除群聊，避免多说话人串台；
- **连发气泡合并（25s）与会话切片（180s）**：25 秒内连发的多条碎气泡会先合并为同一轮发言，超过 180 秒或满 6 轮则封箱成一段；
- **为什么窗口上限设为 6 轮**：
  1. **防隐私“连坐”丢弃**：只要窗口内任意一轮命中人名、敏感词或缺图，整段窗口都会被过滤；控制在 2–6 轮能大幅提高干净片段的存活率；
  2. **风格学习信噪比最高**：日常聊天话题跳转快，2–6 轮已足够捕捉真实接话口吻与节奏，同时避免把长篇私人事件死背进权重、节省训练 Token；若连续聊超过 6 轮，脚本会在满 6 轮时封箱并从第 7 轮另起一段，后半段如缺前情会在下一步审阅中淘汰；
- **`--shard-size` 不会切开连贯对话**：脚本先将每段 2–6 轮的完整对话封装为不可拆分的 JSON 对象，挑出最多 `--max-per-mode` 段后再按 `--shard-size` 把外层数组拆成多个审核文件（如 300 段拆为 3 个各含 100 段的文件），仅用于方便人工分批或并行 AI 审阅，绝不会截断任何一段对话内部的轮次；
- **硬性隐私预过滤**：拦截手机号、身份证、银行卡、密码/验证码、贷款/转账、医疗诊疗、URL 与联系人姓名索引命中的文本。

### 3. 四条实测避坑原则（决定“像不像”的关键）

在将候选分片审核并组装为 OpenAI ChatML 格式（`train.jsonl` / `valid.jsonl`）前，务必遵守以下经盲测验证的规律：

1. **严禁 AI 改写本人原话**：所有 `assistant` 字段必须 100% 保留原始本人回复，不可做润色或扩写，否则模型会重新染上 AI 味。
2. **严格压制纯单字敷衍词（建议 ≤ 5%）**：如果训练集中 `嗯` / `哦` / `恩` / `好` 等 1–2 字回复占比超过 20%–30%，小模型会走捷径坍塌成“逢问必回嗯”。建议每个模式仅保留 5 条左右最有语境感的点睛短回复，**95% 以上选用 5–45 字有真实信息量与态度的对话**。
3. **人工/大模型语义复审 + 二次正则扫描**：正则无法穷举所有上下文隐私，建议对每条候选逐条判定 `keep: true/false`（淘汰第三方真名/外号、财务医疗、具体住址行程、依赖缺失图片/链接的断片以及激烈冲突），组装后再做一次全量正则复检。
4. **切分规模满足云端 `batch_size` 要求**：一般 3 个闲聊模式合计 **350–800 段**高纯度对话即可出明显效果；若计划上传阿里云百炼等平台微调 27B 级别模型，注意**验证集条数不得小于最小 `batch_size`（例如 64 条）**。

最终生成的标准 JSONL 每行格式如下：

```json
{"messages": [{"role": "system", "content": "mode:partner"}, {"role": "user", "content": "晚上吃啥好呢，完全没主意"}, {"role": "assistant", "content": "随便吃点吧 我也没啥胃口"}]}
```

---

## 三、路径 A：本机 Apple Silicon 零成本盲测（`mlx-lm`）

在正式花钱上云前，建议先在 Apple Silicon Mac（16GB 内存即可跑 7B 4-bit QLoRA）花 10 分钟盲测数据集是否干净、是否出现复读或“嗯坍塌”。

### 1. 创建独立虚拟环境（放在 `.gitignore` 的 `instance/` 内）

```bash
uv venv --python 3.12 instance/.venv-mlx
uv pip install --python instance/.venv-mlx/bin/python mlx-lm huggingface_hub
```

### 2. 准备训练配置 `instance/lora_dataset_chat/lora_config.yaml`

```yaml
model: mlx-community/Qwen2.5-7B-Instruct-4bit   # 或本地下载目录
train: true
data: instance/lora_dataset_chat                # 包含 train.jsonl 与 valid.jsonl
adapter_path: instance/lora_dataset_chat/adapters
fine_tune_type: lora
optimizer: adamw
num_layers: 16
batch_size: 1
grad_accumulation_steps: 4
iters: 740                # 约 2 epochs（按训练集行数调整）
val_batches: -1
steps_per_eval: 120
save_every: 120
max_seq_length: 512
grad_checkpoint: true
mask_prompt: true         # 关键：仅对 assistant 回复计算 loss
lora_parameters:
  rank: 8
  dropout: 0.08
  scale: 16.0
lr_schedule:
  name: cosine_decay
  warmup: 15
  warmup_init: 1e-6
  arguments: [5e-5, 185, 5e-6]
```

启动训练并挑选验证集 `val_loss` 最低（或约 1.2–1.3 epoch 风格最自然且无复读）的 checkpoint：

```bash
instance/.venv-mlx/bin/mlx_lm.lora -c instance/lora_dataset_chat/lora_config.yaml
```

### 3. 本地启动 OpenAI 兼容接口联调网页

```bash
instance/.venv-mlx/bin/mlx_lm.server \
  --model /path/to/Qwen2.5-7B-Instruct-4bit \
  --adapter-path instance/lora_dataset_chat/adapters \
  --host 127.0.0.1 --port 8089 --temp 0.65 --top-p 0.9 --max-tokens 180
```

> [!TIP]
> 联调 `mlx_lm.server` 时，`.env` 中的 `LORA_MODEL` 请填 **`default_model`**（否则传入相对路径会导致 `mlx_lm.server` 重新加载未挂载 LoRA 的原始基模）。

---

## 四、路径 B：云端微调与零闲置费部署（阿里云百炼示例）

对于无 GPU 的轻量云服务器（如 2C2G），推荐在阿里云百炼（DashScope）完成托管 LoRA 微调，并使用 **Token 按量部署（`plan: "lora"`，不使用不计费）**，完全规避按小时计费的独享 GPU 成本。

> [!WARNING]
> **选型避坑（最重要）**
> 提交训练前，务必先查阅百炼官方 [Token 按量部署支持模型文档](https://help.aliyun.com/zh/model-studio/model-deployment-token)，选择明确在当前地域支持 **`plan: "lora"` 按 Token 计费** 的基础模型（例如北京地域的 `qwen3.5-27b`、`qwen3-14b`、`qwen3-8b`）。未进白名单的新模型训练后只能选择按小时计费的模型单元（MU），不适合个人主页低频场景。

### 1. 上传训练集与验证集

```bash
# 上传 train.jsonl 与 valid.jsonl（注意验证集条数 >= batch_size）
curl -sS -X POST "https://dashscope.aliyuncs.com/api/v1/files" \
  -H "Authorization: Bearer $LLM_API_KEY" \
  -F "files=@instance/lora_dataset_chat/train.jsonl"

curl -sS -X POST "https://dashscope.aliyuncs.com/api/v1/files" \
  -H "Authorization: Bearer $LLM_API_KEY" \
  -F "files=@instance/lora_dataset_chat/valid.jsonl"
```

### 2. 提交 LoRA 高效微调（`efficient_sft`）

以约 350 条训练数据、`qwen3.5-27b`（最小 `batch_size=64`）为例，设置 `n_epochs=6` 保证约 30+ 次有效梯度更新（总消耗约 12 万 Token）：

```bash
curl -sS -X POST "https://dashscope.aliyuncs.com/api/v1/fine-tunes" \
  -H "Authorization: Bearer $LLM_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwen3.5-27b",
    "training_type": "efficient_sft",
    "training_file_ids": ["<TRAIN_FILE_ID>"],
    "validation_file_ids": ["<VALID_FILE_ID>"],
    "hyper_parameters": {
      "n_epochs": 6,
      "batch_size": 64,
      "learning_rate": "1.5e-4",
      "lora_rank": 16,
      "lora_alpha": 32,
      "lora_dropout": 0.1,
      "max_length": 1024,
      "eval_steps": 6
    }
  }'
```

轮询 `GET /api/v1/fine-tunes/<job_id>` 直至 `status` 变为 `SUCCEEDED`，记录返回的 `finetuned_output`。

### 3. 创建按 Token 计费的共享 LoRA 部署（`plan: "lora"`）

```bash
curl -sS -X POST "https://dashscope.aliyuncs.com/api/v1/deployments" \
  -H "Authorization: Bearer $LLM_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model_name": "<FINETUNED_OUTPUT_MODEL_ID>",
    "plan": "lora",
    "capacity": 1,
    "name": "personal-chat-lora"
  }'
```

接口会返回一个独立的推理模型 ID（`output.deployed_model`），等待 `GET /api/v1/deployments/<deployed_model>` 状态变为 `RUNNING` 即可调用。

> [!NOTE]
> 按 Token 用量计费的部署实例在**连续 30 天完全无调用**时会被平台自动释放；平时偶尔访问即可保持活跃。

---

## 五、将 LoRA 接入本主页框架

### 1. 在 `instance/persona.json` 中声明每个模式的路由与专属开场文案

将需要知识问答的模式设为 `"backend": "primary"`，闲聊模式设为 `"backend": "lora"`，并为每个闲聊模式配置独立的 `chat` 欢迎语与 `starterPrompts`（防止访客在闲聊模式下点击技术问题卡片）：

```json
{
  "defaultMode": "work",
  "modes": [
    {
      "id": "work",
      "label": "工作",
      "backend": "primary"
    },
    {
      "id": "friend",
      "label": "朋友",
      "backend": "lora",
      "chat": {
        "welcomeHeading": "有事直说，没事闲聊。",
        "welcomeIntro": "当前是朋友闲聊模式，直接像平时发消息一样随便聊就行。",
        "inputPlaceholder": "随便聊点什么…"
      },
      "starterPrompts": [
        { "label": "周末约咖啡", "prompt": "周末有空出来喝咖啡吗" }
      ]
    }
  ]
}
```

### 2. 在 `.env` 中填入云端或本地 LoRA 端点

```dotenv
# 填写部署后拿到的 deployed_model ID；留空时所有模式自动安全回退到主模型 + RAG
LORA_PROVIDER_NAME=Personal LoRA
LORA_MODEL=<YOUR_DEPLOYED_MODEL_ID>

# 同属阿里云百炼时以下两项留空，自动复用 LLM_BASE_URL 与 LLM_API_KEY；
# 若连接本机 mlx_lm.server，则填 http://127.0.0.1:8089/v1 与 local（LORA_MODEL=default_model）
LORA_BASE_URL=
LORA_API_KEY=

# 推理调优：防复读 + 关闭 Qwen3 / Qwen3.5 思考链以保障毫秒级首字响应
LORA_TEMPERATURE=0.65
LORA_MAX_TOKENS=180
LORA_REPETITION_PENALTY=1.12
LORA_ENABLE_THINKING=false
```

### 3. 重启生效

```bash
docker compose up -d --force-recreate
```

生效后，前端切换不同模式会自动维护**各自独立的对话历史**，并在服务端按 `backend` 自动分流至对应模型。
