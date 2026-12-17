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
    │   ├── pages.css        # Knowledge Bases / Chat / 占位页样式
    │   └── retrieval.css    # Retrieval Lab 样式（配置面板、结果表、引擎状态、Inspector、对比）
    └── js/
        ├── markdown.js      # 轻量 Markdown 渲染（先转义防 XSS）
        ├── api.js           # HTTP 客户端 + SSE 流式解析 + Retrieval 接口调用
        ├── mock-api.js      # 演示模式 Mock API（与真实 API 同名同结构，含检索模拟）
        ├── util.js          # 格式化、转义、localStorage 封装、线性图标
        ├── store.js         # 全局状态、事件总线与知识库领域操作
        ├── router.js        # Hash 路由（#/kb、#/retrieval、#/chat、占位页等）
        ├── ui.js            # Toast / Dialog / Confirm / 操作菜单 / Badge / 空态
        ├── kb.js            # Knowledge Bases 页面（三栏、标签页、上传、Inspector）
        ├── retrieval.js     # Retrieval Lab 页面（配置、检索运行、结果标签页、Inspector、对比）
        ├── chat.js          # Chat Playground（基础对话模式）
        ├── placeholder.js   # Observability / Evaluation 占位页
        └── app.js           # 启动、主题切换、外壳与路由分发
```

### 当前实现范围

- **Knowledge Bases（已按设计基线重构）**：知识库 / 数据源侧栏、Documents 表格（搜索 / 类型与状态筛选 / 刷新）、上传对话框（拖拽与多选、逐文件结果与失败重试）、解析与切分 / Embedding & Indexing / Metadata 标签页、文档 Inspector、清空 / 删除二次确认。
- **Retrieval Lab（已按设计稿实现）**：左侧查询与策略配置（Auto / Vector / GraphRAG / NebulaGraph / Hybrid + 权重与 RRF k、Top-K、阈值、Rerank、高级配置）、右侧运行摘要 + 引擎执行状态表（可展开错误/Debug/nGQL）+ 结果标签页（最终结果 / 融合 RRF / 各路原始结果 / 对比矩阵）+ Chunk Inspector（分数轨迹、Embedding、Metadata、nGQL）+ 对比运行弹窗 + 按知识库隔离的本地运行历史（`localStorage`，最多 50 条）。
- **Retrieval 接口依赖**：前端调用 `GET /api/retrieval/config`、`POST /api/retrieval/run`（设计文档 §7.2）；网关与后端服务层接口尚未接入时，真实模式会展示明确的错误与重试/切换演示入口，演示模式由 `mock-api.js` 提供同名同结构的模拟数据（含 GraphRAG 超时降级模拟）。
- **Chat Playground（基础模式）**：保留原流式对话与按知识库隔离的本地会话；引用、上下文面板、Prompt 配置与检索策略待后续接入。
- **Observability / Evaluation**：占位页并列出依赖接口，不展示伪造数据。
- 后端尚未提供的 Chunk 查询、知识库详情、任务阶段状态、文件级删除 / 重新索引、GraphRAG 同步状态等，界面以"待接入"空态或禁用按钮标注（`mock-api.js` 仅在演示模式模拟上传失败以展示失败态）。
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
| `GET /api/kb/files?kb=xxx` | 知识库文件列表（含大小、文本块数等元数据） | `/knowledge_base/list_files` |
| `POST /api/chat/stream` | 流式对话（SSE 透传，支持 history/topk/score_threshold） | `/chat/knowledge_base_chat` |
| `POST /api/trace` | trace 上报（**默认关闭**） | `/trace/rag_pipeline` |
| `GET /api/retrieval/config` | **规划中（网关/后端待接入）**：Retrieval Lab 路线、默认值、模型与绑定配置 | 设计文档 §7.2 |
| `POST /api/retrieval/run` | **规划中（网关/后端待接入）**：结构化检索运行（候选/融合/重排/耗时/路由决策） | 设计文档 §7.2 |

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
