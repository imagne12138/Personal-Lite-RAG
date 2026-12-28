# Lite-RAG

本地文档知识库 RAG 问答与 **RAG Studio** 工作台：核心检索与索引在 `RAG/`（import 为 `rag`），HTTP 服务在 `server/`，浏览器通过 `frontend/gateway` 访问静态前端并代理 `/api/`*。旧 Streamlit 入口已下线。

更细的架构与开发约定见 [CLAUDE.md](CLAUDE.md)；网关与前端接口对照见 [frontend/README.md](frontend/README.md)。

---

## 运行前准备

| 项              | 说明                                                                                    |
| -------------- | ------------------------------------------------------------------------------------- |
| **工作目录**       | 所有后端/网关命令在**仓库根目录**执行。`settings` 读取 `conf/config.yaml`（相对 cwd），日志默认 `./logs/app.log`。 |
| **Python 环境**  | 推荐 Conda 环境 `llm-rag`（Python 3.10），依赖：`pip install -r requirements.txt`。              |
| **向量库 Milvus** | 后端正常运行需要 Milvus 可达（默认 `127.0.0.1:19530`，见 `conf/config.yaml` 的 `vector_store`）。       |
| **模型加载**       | 启动后端时会 **import 即加载** embedding、reranker（约数十秒），请预留首次启动时间。                             |
| **配置**         | 修改 `conf/config.yaml` 后需**重启后端**；密钥仅存于配置文件，勿提交、勿在前端展示。                                |

可选外部能力（不配也能跑通向量 RAG，对应路线会失败或跳过）：

| 服务 | 配置段 | 典型用途 |
|---|---|---|
| **GraphRAG HTTP 服务** | `graphrag.base_url`（示例 `http://127.0.0.1:8001`） | Hybrid / GraphRAG 检索、上传后同步 |
| **NebulaGraph** | `knowledge_graph` | 图谱检索路线 |
| **Langfuse** | `langfuse` | `POST /trace/rag_pipeline` 全链路追踪（网关默认关闭） |
| **MinerU API** | `mineru` | PDF 解析（`mineru.enabled: true` 时） |

Milvus / NebulaGraph / GraphRAG 的 Docker 与配置对齐见下文 **[外部依赖](#外部依赖-milvus--nebulagraph--graphrag)**。

`Evaluation/` 下为离线对比脚本，**不**作为常驻服务启动。

---

## 服务与端口一览

| 角色 | 进程 / 入口 | 默认地址 | 是否必选 |
|---|---|---|---|
| 向量库 | Milvus（自行部署） | `127.0.0.1:19530` | 真实 RAG **必选** |
| **RAG API Server** | `python server/main.py` | `http://127.0.0.1:7861`（`0.0.0.0:7861` 监听） | 真实模式 **必选** |
| **前端网关 BFF** | `python frontend/gateway/app.py` | `http://127.0.0.1:9003` | 真实模式 **推荐**（静态页 + `/api`） |
| 浏览器 UI | 经网关或静态 HTTP | 见下方三种模式 | — |
| GraphRAG | 独立 HTTP 服务 | 见 `graphrag.base_url` | 可选 |
| NebulaGraph | 独立图库 | 见 `knowledge_graph.ip:port` | 可选 |

API 文档（后端）：<http://127.0.0.1:7861/docs>  
健康检查（网关）：<http://127.0.0.1:9003/api/health>

---

## 外部依赖：Milvus / NebulaGraph / GraphRAG

以下服务**不在 Lite-RAG 仓库内启动**

**推荐启动顺序**：Milvus → Nebula（图库 + 可选 Studio）→ GraphRAG API（`8001`）→ Lite-RAG 后端与网关。地址、账号、space、知识库名须与 `conf/config.yaml` 一致；改配置后**重启后端**。

### Milvus（向量库，真实 RAG 必选）

gRPC 端口 `19530`。课程习惯在 **WSL** 里用已准备好的 Milvus Standalone `docker-compose.yml` 目录启动：

```bash
# WSL；首次需按官方文档下载 compose 到当前目录
# https://milvus.io/docs/v2.4.x/install_standalone-docker.md
sudo docker compose up -d
```

Windows 主机上跑 Lite-RAG 时，`conf/config.yaml` → `vector_store.host` 一般为 `127.0.0.1`（WSL2 会把容器端口转发到 Windows）。若在 WSL 内跑后端，同样优先 `127.0.0.1`，连不上再查 Docker / WSL 网关 IP。

| 配置项 | 本仓库常见值 | 说明 |
|---|---|---|
| `host` | `127.0.0.1` | 与上面访问方式一致 |
| `port` | `19530` | Milvus gRPC |
| `user` / `password` | `root` / `Milvus` | 与官方 standalone 默认一致 |

---

### NebulaGraph（医药知识图谱，可选）

**「医药知识图谱」** 在两个目录分别 `docker compose up -d`（图库 + 可视化 Studio）。本机常用路径：

| 目录                                                                  | 作用                                        |
| ------------------------------------------------------------------- | ----------------------------------------- |
| `E:\DL_Codes_study\nebula-docker-compose`                           | Nebula 集群（Graph `9669`）                   |
| `E:\DL_Codes_study\nebula-docker-compose\nebula-graph-studio-3.8.0` | NebulaGraph Studio（管理 space / 执行 nGQL，可选） |

**PowerShell（Docker Desktop）**：

```powershell
cd E:\DL_Codes_study\nebula-docker-compose
docker compose up -d

cd E:\DL_Codes_study\nebula-docker-compose\nebula-graph-studio-3.8.0
docker compose up -d
```

**WSL**：

```bash
cd /mnt/e/DL_Codes_study/nebula-docker-compose && sudo docker compose up -d
cd /mnt/e/DL_Codes_study/nebula-docker-compose/nebula-graph-studio-3.8.0 && sudo docker compose up -d
```

Lite-RAG 默认 space 为 `MedicaKG`（`knowledge_graph.kwargs.space`，**全局**，不按知识库隔离）。`conf/config.yaml` 里 `knowledge_graph.ip` 若为 `172.26.25.129`，表示环境中 **Windows 访问 WSL 内 Docker** 的地址；请改成你机器上能 `9669` 连通的 IP（很多环境也可改为 `127.0.0.1`）。账号默认 `root` / `nebula`。

停止：在对应 compose 目录执行 `docker compose down`。

---

### GraphRAG（nano-graphrag FastAPI，可选）

Lite-RAG 只作 **HTTP 客户端**（`graphrag.base_url`，默认 `http://127.0.0.1:8001`）。服务端在 **nano-graphrag-main**：

`E:\DL_Codes_study\NLP_LLM_codes_and_projects\lesson-21-llm_kg&GraphRAG\5-graph增强检索\graphrag\nano-graphrag-main`

（另有副本：`E:\DL_Codes_study\graph-rag\graphrag\nano-graphrag-main`。）

**启动**（`llm-rag` 环境；先在该目录安装/依赖 `nano-graphrag`，见该目录 `readme.md`）：

```bash
conda activate llm-rag
cd "/mnt/e/DL_Codes_study/NLP_LLM_codes_and_projects/lesson-21-llm_kg&GraphRAG/5-graph增强检索/graphrag/nano-graphrag-main"

# 课程：可先跑一遍做初始化/冒烟（脚本内会监听 8001）
python graphrag_api.py

# 或前台常驻 API（与 Lite-RAG 配置 port 一致）
uvicorn graphrag_api:app --host 0.0.0.0 --port 8001
```

**自检**：`GET http://127.0.0.1:8001/health`，或课程 `llm-rag-application/test_fastapi.py` 对 `POST /invoke` 发请求。

Lite-RAG 侧契约（与课程 `llm-rag-application` 相同）：

- 检索：`POST {base_url}/invoke`（`query`、`knowledge_base`、`top_k`）
- 同步：`POST {base_url}/insert` 等

与 `conf/config.yaml` → `graphrag` 对齐：`enabled: true`、`default_knowledge_base: "rag"`（须与 GraphRAG 工作目录 `graphrag_data/{knowledge_base}` 一致）、`auto_sync` 控制上传后是否推送。

---

### 外部服务探活（Lite-RAG 侧）

后端与网关已启动时，可用 Retrieval 配置接口探测 Milvus / GraphRAG / Nebula（短超时，不打满业务请求）：

```text
GET http://127.0.0.1:9003/api/retrieval/config?probe=1
```

或在后端直接：`GET http://127.0.0.1:7861/retrieval/config?probe=1`。返回里各路 `healthy` 表示**当前探活结果**；未加 `probe=1` 时仅为配置是否启用。

---

## 启动方式

### 模式 A：演示模式（无需后端）

无需 Milvus、无需 API，使用内置 Mock 数据。

1. **方式 1**：浏览器直接打开 `frontend/web/index.html`（`file://` 自动进入演示模式）。
2. **方式 2**：本地静态服务 + `?demo=1`：

```powershell
# 仓库根目录
python -m http.server 8765 --bind 127.0.0.1 --directory frontend/web
```

浏览器访问：<http://127.0.0.1:8765/index.html?demo=1>

---

### 模式 B：完整真实模式（推荐日常使用）

**启动顺序**：Milvus（及可选 GraphRAG / Nebula）→ 后端 API → 网关 → 浏览器。

**1. 激活环境（仓库根目录）**

```powershell
conda activate llm-rag
```

**2. 首次或升级后初始化库表**

会创建/更新：`local_knowledge_base/info.db` 元数据表，以及服务层独立库 `logs/retrieval_lab.db`、`logs/chat_traces.db`、`logs/evaluation.db` 等。

```powershell
python server/main.py --create_tables
```

**3. 启动 RAG API Server**

```powershell
python server/main.py
```

可选参数：

- `--host` / `--port`：默认来自 `conf/config.yaml` 的 `server.api_server_host` / `api_server_port`（默认 `7861`）。
- `--ssl_keyfile` / `--ssl_certfile`：HTTPS。
- 仅建表不常驻：`python server/main.py --create_tables` 后 Ctrl+C，再正常启动。

**4. 启动前端网关**（另开终端，仍在仓库根目录）

```powershell
pip install -r frontend/gateway/requirements.txt
python frontend/gateway/app.py
```

浏览器打开：<http://127.0.0.1:9003>（入口 `index.html` 由网关托管）。

网关命令行参数：

- `--host` / `--port`（也可用环境变量，见下表）。

**5. 可选：开启 Langfuse Trace 代理**

默认关闭（避免每次对话额外重跑整条流水线）。需要时在**启动网关前**设置：

```powershell
$env:RAG_ENABLE_TRACE = "true"
python frontend/gateway/app.py
```

浏览器仍只访问网关；`POST /api/trace` 才会转发到后端 `POST /trace/rag_pipeline`。

---

### 模式 C：仅静态前端 + 自配后端地址

不走网关时，需自行解决跨域；一般仍用模式 B。若仅做 UI 开发且后端地址不同，可改 `frontend/web` 内联配置或使用网关环境变量 `RAG_API_BASE_URL` 指向后端。

---

## 环境变量（网关）

在启动 `frontend/gateway/app.py` 前设置（PowerShell 示例）：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `RAG_API_BASE_URL` | `http://127.0.0.1:7861` | 后端 API 地址 |
| `RAG_GATEWAY_HOST` | `127.0.0.1` | 网关监听地址 |
| `RAG_GATEWAY_PORT` | `9003` | 网关监听端口 |
| `RAG_VECTOR_STORE_TYPE` | `milvus` | 新建知识库时使用的向量库类型（透传创建逻辑） |
| `RAG_ENABLE_TRACE` | `false` | 是否代理 `/api/trace` |

后端端口、Milvus、LLM、图谱等**主要读** `conf/config.yaml`，`server` / `graphrag` 等段当前不支持用环境变量覆盖（见 `CLAUDE.md`）。

服务层调试可选（测试用）：

| 变量 | 说明 |
|---|---|
| `RETRIEVAL_LAB_DB_PATH` | 覆盖 Retrieval Lab Run 库路径 |
| `EVALUATION_DB_PATH` | 覆盖评估实验 / 数据集库路径 |

---

## 一键对照：常用命令

```powershell
# 仓库根目录；真实模式典型流程
conda activate llm-rag

# 终端 1：后端
python server/main.py --create_tables   # 首次
python server/main.py                   # API http://127.0.0.1:7861/docs

# 终端 2：网关
pip install -r frontend/gateway/requirements.txt
python frontend/gateway/app.py          # Web http://127.0.0.1:9003

# 演示模式（无后端）
python -m http.server 8765 --bind 127.0.0.1 --directory frontend/web
# 打开 http://127.0.0.1:8765/index.html?demo=1
```

---

## 本地数据与日志

| 路径 | 内容 |
|---|---|
| `local_knowledge_base/info.db` | 知识库 / 文件 / 切块元数据 |
| `local_knowledge_base/content/` | 上传文档落盘 |
| `logs/app.log` | 应用日志 |
| `logs/retrieval_lab.db` | Retrieval Lab Run |
| `logs/chat_traces.db` | Chat Trace |
| `logs/evaluation.db` | 评估实验与服务端数据集 |

上述目录已在 `.gitignore` 中，本地常有真实数据，请注意备份与勿误提交。

---

## 简单自检

```powershell
# Python / JS 语法
python -m py_compile server/*.py frontend/gateway/app.py
node --check frontend/web/js/*.js
```

- 后端：访问 <http://127.0.0.1:7861/docs>，能打开即进程正常（Milvus 未连时部分接口仍会报错）。
- 网关：<http://127.0.0.1:9003/api/health> 中 `backend_ok` 为 true 表示能连上 API Server。
- 演示模式：打开 `?demo=1`，界面应带 **DEMO** 标识。

---

## 大小写说明（Linux / 大小写敏感盘）

代码中统一 `import rag.*`，仓库目录名为 `RAG/`。在大小写敏感环境需保证 Python 能找到 `rag` 包（例如将 `RAG` 以合适方式加入 `PYTHONPATH`），**不要**未经同意重命名 `RAG/` 目录。

---

## 相关文档

- [CLAUDE.md](CLAUDE.md) — 架构、协议、检查与 Playwright 验收说明  
- [frontend/README.md](frontend/README.md) — RAG Studio 页面说明与 `/api/*` 对照表  
- [docs/](docs/) — 各模块 API 补齐计划（Retrieval / Chat / Observability / Evaluation 等）