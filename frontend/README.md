# Lite-RAG 前端（JS + Python 网关）

前后端分离的前端实现：浏览器端为纯静态 HTML/CSS/JS（无构建步骤），通过 Python 网关（BFF）访问后端 API Server，不直接访问数据库或后端配置。

## 目录结构

```
frontend/
├── gateway/                 # Python 网关（BFF），FastAPI + httpx
│   ├── app.py               # 静态托管 + /api/* 代理
│   └── requirements.txt
└── web/                     # JS 前端（RAG Studio，原生 JS，无构建依赖）
    ├── index.html           # 应用外壳（侧栏导航 / 顶栏 / 页面容器）
    ├── css/
    │   ├── tokens.css       # 设计 tokens（明暗主题，色板来自 theme-generator rag-studio）
    │   ├── base.css         # Reset / 排版 / 焦点 / 工具类
    │   ├── components.css   # 外壳、按钮、表格、徽标、抽屉、弹窗、Toast、菜单等
    │   ├── pages.css        # Knowledge Bases / 通用页面样式
    │   ├── chat.css         # Chat Playground 三栏布局、来源引用、上下文面板
    │   ├── retrieval.css    # Retrieval Lab 样式（配置面板、结果表、引擎状态、Inspector、对比）
    │   ├── observability.css # Observability（Trace 列表/Detail、延迟图表、日志/错误）
    │   └── evaluation.css   # Evaluation（Datasets、Experiments、Comparison）
    └── js/
        ├── markdown.js      # 轻量 Markdown 渲染（先转义防 XSS）
        ├── api.js           # HTTP 客户端 + SSE 流式解析 + Retrieval / Eval 接口调用
        ├── mock-api.js      # 演示模式 Mock API（与真实 API 同名同结构，含检索/对话/评估模拟）
        ├── util.js          # 格式化、转义、localStorage 封装、线性图标
        ├── store.js         # 全局状态、事件总线与知识库领域操作
        ├── router.js        # Hash 路由（#/kb、#/retrieval、#/chat、#/traces/:id、#/evaluation）
        ├── ui.js            # Toast / Dialog / Confirm / 操作菜单 / Badge / 空态
        ├── kb.js            # Knowledge Bases 页面（三栏、标签页、上传、Inspector）
        ├── retrieval.js     # Retrieval Lab 页面（配置、检索运行、结果标签页、Inspector、对比）
        ├── chat.js          # Chat Playground（会话列表、流式对话、来源引用、上下文面板）
        ├── observability.js # Observability（本地 Trace、Trace Detail、延迟/Token、日志、错误分析）
        ├── evaluation.js    # Evaluation（本地数据集、实验指标、A/B 对比）
        └── app.js           # 启动、主题切换、外壳与路由分发
```

### 当前实现范围

- **Knowledge Bases（已按设计基线重构）**：知识库 / 数据源侧栏、Documents 表格（搜索 / 类型与状态筛选 / 刷新）、上传对话框（拖拽与多选、逐文件结果与失败重试）、解析与切分 / Embedding & Indexing / Metadata 标签页、文档 Inspector、清空 / 删除二次确认。
- **Retrieval Lab（已按设计稿实现）**：左侧查询与策略配置（Auto / Vector / BM25 / GraphRAG / NebulaGraph / Hybrid + 权重与 RRF k、Top-K、阈值、Rerank、高级配置）、右侧运行摘要 + 引擎执行状态表（可展开错误/Debug/nGQL）+ 结果标签页（最终结果 / 融合 RRF / 各路原始结果 / 对比矩阵）+ Chunk Inspector（分数轨迹、Embedding、Metadata、nGQL）+ 对比运行弹窗 + 按知识库隔离的运行历史（真实模式服务端 `logs/retrieval_lab.db`，列表只返回摘要；演示模式仍用 `localStorage`，最多 50 条）。BM25、GraphRAG、NebulaGraph 为可选路线：可单独选用，或在 Hybrid 中勾选；Auto 默认仅 Vector。BM25 分数单独成列，不与 Vector IP 比较。
- **Retrieval 接口**：前端调用 `GET /api/retrieval/config`、`POST /api/retrieval/run`。网关转发到后端 `GET /retrieval/config` 与 `POST /retrieval/run`。融合按请求 `weights` 与 `rrf_k` 计算，缺省等权、`k=60`；权重为 0 的路线不参与融合。各路并行执行。GraphRAG / Nebula 区分 `failed` / `timeout` / `empty`。`debug=true` 时返回 Nebula 的 nGQL 与 schema 摘要。`fused` / `final` 含 `source_route`、`route_ranks`（四路键，未命中为 `null`）；`created_at` 为 `YYYY-MM-DD HH:MM:SS`。`router_decision.reason` 描述实际并行与跳过路线（非 RRF 融合文案）。`GET /api/retrieval/config?probe=1` 探测 Milvus / GraphRAG / Nebula 可达性；默认 `healthy` 仅反映配置启用。`POST /api/retrieval/run` 可选 `probe_routes: true` 在运行前跳过探活失败路线。配置接口返回 `sample_queries` 示例问句。BM25 语料来自当前知识库文本块。演示模式仍由 `mock-api.js` 提供同结构模拟数据。
- **Chat Playground**：三栏（会话列表 / 对话 / 上下文面板）；按知识库隔离的本地多会话（`localStorage`）；SSE 流式回答；检索复用 Retrieval Lab 分路管线与该知识库已保存的策略 / Top-K / 阈值 / Rerank / Hybrid 权重，单路失败独立降级；`return_docs=true` 来源（`similarity_score` / `rerank_score` / `chunk_id` / `rank`）；`GET /api/chat/config` 只读 Prompt；Trace 标签发送时 `return_debug=true` 展示同次请求的 `debug` 快照；不自动调用 `/api/trace`。
- **Observability**：Request Traces、Trace Detail（检索 Run + Chat Trace 分源展示）、Latency & Token、Retrieval Logs、Error Analysis。真实模式 `GET /api/traces` 合并 Retrieval / Chat（含 `retention`）；详情 `GET /api/traces/{trace_id}`；Latency / Logs / Errors 可调用 `GET /api/traces/metrics|logs|errors`。Chat 默认落库并在 SSE 末帧返回 `trace_id`；DeepSeek 流式 `include_usage` 时写入 `token_usage`；演示模式内置示例 Run。
- **Evaluation**：Datasets 仍为浏览器 `localStorage` 管理（JSONL / JSON / CSV 导入）；Experiments / Comparison 调用 `GET /api/eval/runs`（`data` 为实验数组，含指标、`details`、配置快照）。真实模式可 `GET /api/eval/config`、`POST /api/eval/runs` 在本地数据集上跑评估（`retrieval_only` 走 Retrieval Lab 分路；`rag_full` 走 Chat 链 + Judge）；结果落库 `logs/evaluation.db`。演示模式内置两条 DEMO 实验并标 DEMO；服务不可用时显示「评估服务未接入」，不伪造指标。
- 知识库详情、文件元数据、Chunk 分页、单文件删除、重新索引、GraphRAG 同步状态、任务记录与处理日志已接入。上传仍是同步请求；解析、切分、向量化没有单独计时。侧栏 GraphRAG 显示配置状态，不是实时探活（`mock-api.js` 在演示模式模拟上传失败与重新索引失败）。
- 主题默认跟随系统，顶栏可手动切换并写入 `localStorage`（`ragStudio.theme`）；演示模式常驻 `DEMO` 徽标。

## 快速体验

### 1. 演示模式（无需任何服务）

直接用浏览器打开 `frontend/web/index.html`（`file://` 自动进入演示模式），或访问 `http://127.0.0.1:9003/?demo=1`。使用内置模拟数据体验完整交互。

### 2. 真实模式

```shell
# 1) 启动原有后端 API Server（与之前一致）
python server/main.py --create_tables

# 2) 启动前端网关（网关依赖仅 fastapi / uvicorn / httpx）
pip install -r frontend/gateway/requirements.txt
python frontend/gateway/app.py
```

浏览器打开 <http://127.0.0.1:9003>。旧版 Streamlit 入口已下线（`server/web_app.py` 已删除）。

## 网关接口

前端只调用 `/api/*`，由网关转发到后端（默认 `http://127.0.0.1:7861`）：

| 网关接口 | 说明 | 后端对应接口 |
|---|---|---|
| `GET /api/health` | 网关与后端连通状态 | `GET /openapi.json` |
| `POST /api/kb/list` | 知识库列表 | `/knowledge_base/list_knowledge_bases` |
| `POST /api/kb/create` | 创建知识库 | `/knowledge_base/create_knowledge_base` |
| `POST /api/kb/clear` | 清空知识库 | `/knowledge_base/clear_knowledge_base` |
| `POST /api/kb/delete` | 删除知识库 | `/knowledge_base/delete_knowledge_base` |
| `POST /api/kb/upload` | 上传并向量化（multipart 原样透传） | `/knowledge_base/upload_docs` |
| `GET /api/kb/files?kb=xxx` | 知识库文件列表（大小、块数、loader、splitter、版本、文件名 MD5） | `/knowledge_base/list_files` |
| `GET /api/kb/detail?kb=xxx` | 知识库详情（向量库类型、嵌入模型、创建时间等） | `/knowledge_base/get_knowledge_base_detail` |
| `GET /api/kb/chunks?kb=&file=&offset=&limit=` | 分页查询文本块（原文在向量库，按文件名 MD5 过滤） | `/knowledge_base/list_chunks` |
| `POST /api/kb/delete_file` | 删除单个文件（向量、数据库记录、本地文件） | `/knowledge_base/delete_file` |
| `POST /api/kb/reindex` | 重新切分并写入向量库 | `/knowledge_base/reindex_file` |
| `GET /api/kb/sync?kb=xxx` | 逐文件 GraphRAG 同步状态（含全局默认库） | `/knowledge_base/get_graphrag_sync` |
| `POST /api/kb/sync_graph` | 重试 GraphRAG 同步并写回状态 | `/knowledge_base/sync_graph` |
| `GET /api/kb/tasks?kb=xxx` | 知识库最近一次任务 | `/knowledge_base/list_kb_tasks` |
| `GET /api/kb/logs?kb=&file=&limit=` | 处理日志与该文件最近一次阶段记录 | `/knowledge_base/list_kb_logs` |
| `GET /api/parser/config` | 当前解析器状态（不含 MinerU token） | `GET /parser/config` |
| `POST /api/parser/mineru` | 开关 MinerU 解析 PDF / Word | `/parser/mineru` |
| `POST /api/chat/stream` | 流式对话（SSE：Retrieval Lab 同名字段 `strategy` / `top_k` / `score_threshold` / `rerank` / `routes` / `weights` 等，以及 `return_docs` / `return_debug` / `persist_trace`；末帧可含 `trace_id`） | `/chat/knowledge_base_chat` |
| `GET /api/traces?kb=&source=&strategy=&status=&q=&range=&limit=` | Observability 统一 Trace 列表（Retrieval + Chat，含 `retention`） | `GET /traces` |
| `GET /api/traces/metrics?kb=&range=&…` | 延迟 / Token 聚合指标 | `GET /traces/metrics` |
| `GET /api/traces/logs?kb=&range=&route=&status=` | 检索路线日志 | `GET /traces/logs` |
| `GET /api/traces/errors?kb=&range=&…` | 错误与零召回聚合 | `GET /traces/errors` |
| `GET /api/traces/{trace_id}` | Trace 详情回放 | `GET /traces/{trace_id}` |
| `GET /api/chat/config` | Chat 只读配置（脱敏 `rag_template`、模型标签、`sample_queries`） | `GET /chat/config` |
| `POST /api/trace` | trace 上报（**默认关闭**） | `/trace/rag_pipeline` |
| `GET /api/retrieval/config` | 检索实验配置（路线含可选 BM25、默认参数、模型与图谱绑定） | `GET /retrieval/config` |
| `POST /api/retrieval/run` | 一次分路检索（各路状态、候选、加权 RRF、重排；`strategy=bm25` 或 Hybrid 含 `bm25`）；成功默认落库 | `POST /retrieval/run` |
| `GET /api/retrieval/runs?kb=&limit=` | Run 摘要（`kb` 空或 `all` 为跨库，含 `timings_ms` / 各路状态，无 Chunk 正文；跨库 `limit` 1–200，单库 1–100） | `GET /retrieval/runs` |
| `GET /api/retrieval/runs/{run_id}` | 回放完整 Run JSON | `GET /retrieval/runs/{run_id}` |
| `GET /api/eval/config` | 评估默认参数、管线与 Judge 可用性（脱敏） | `GET /eval/config` |
| `GET /api/eval/runs?kb=&dataset_id=&limit=&include_details=` | 评估实验列表（`data` 为数组；默认含 `details`） | `GET /eval/runs` |
| `GET /api/eval/runs/{run_id}` | 单次实验回放 | `GET /eval/runs/{run_id}` |
| `POST /api/eval/runs` | 在请求体 `dataset.items` 上运行评估并落库（同步返回完整实验） | `POST /eval/runs` |
| `DELETE /api/eval/runs/{run_id}` | 删除评估实验记录 | `DELETE /eval/runs/{run_id}` |
| `GET /api/eval/datasets?kb=` | 评估数据集列表摘要 | `GET /eval/datasets` |
| `POST /api/eval/datasets` | 创建数据集 | `POST /eval/datasets` |
| `GET /api/eval/datasets/{id}` | 数据集详情（含 items） | `GET /eval/datasets/{id}` |
| `PUT /api/eval/datasets/{id}` | 更新元数据 | `PUT /eval/datasets/{id}` |
| `DELETE /api/eval/datasets/{id}` | 删除数据集 | `DELETE /eval/datasets/{id}` |
| `POST /api/eval/datasets/{id}/items` | 追加条目 | `POST /eval/datasets/{id}/items` |
| `PUT /api/eval/datasets/{id}/items` | 全量替换条目 | `PUT /eval/datasets/{id}/items` |
| `POST /api/eval/datasets/items/from-trace` | 从 Trace 导入一条评估样本 | `POST /eval/datasets/items/from-trace` |

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `RAG_API_BASE_URL` | `http://127.0.0.1:7861` | 后端 API Server 地址 |
| `RAG_VECTOR_STORE_TYPE` | `milvus` | 新建知识库使用的向量库类型 |
| `RAG_ENABLE_TRACE` | `false` | 是否开启 trace 代理（开启后每次问答会额外重跑一次流水线） |
| `RAG_GATEWAY_HOST` | `127.0.0.1` | 网关监听地址 |
| `RAG_GATEWAY_PORT` | `9003` | 网关监听端口 |

## 说明

- 前端只通过 HTTP API 访问后端，不直接访问数据库或读取后端配置。
- **trace**：默认关闭，避免每次对话重复执行检索与生成。需要调试时设置 `RAG_ENABLE_TRACE=true` 后重启网关。
- 网关的 `/api/kb/upload` 直接透传浏览器提交的 multipart 请求体，因此网关侧不需要安装 `python-multipart`。
