# Lite-RAG

本地文档知识库 RAG 问答系统，带 **RAG Studio** 工作台。支持文档入库、多路检索、流式对话、链路观测与评估。

浏览器只访问前端网关；网关再代理后端 API。密钥放在仓库根目录下的 `.env`。

## 功能概览

- **知识库**：创建 / 清空 / 删除知识库，上传文档，解析切分，写入向量索引，查看 Chunk 与元数据。
- **多路检索**：Vector（Milvus）、BM25、GraphRAG、NebulaGraph。可单路运行，也可 Hybrid + RRF 融合后再 Rerank。
- **对话**：基于当前知识库做检索增强生成，SSE 流式返回答案和引用片段。
- **观测与评估**：查看请求 Trace、分阶段延迟、Token 用量、检索日志与错误；可在本地数据集上跑评估实验。

可选路线未启动时，对应检索会失败或跳过，不影响其余已启用路线。

## 页面演示

### Knowledge Bases

管理知识库与文档：上传、解析切分、Embedding / Indexing 状态、Chunk 预览。

![Knowledge Bases](imgs/Knowledge%20Base.png)

### Retrieval Lab

配置检索策略并查看各路召回、融合与重排结果。分数按来源分列展示，演示用embedding模型使用bge-large-zh, reranker模型使用bge-reranker-large。

![Retrieval Lab](imgs/Retrieval%20Lab.png)

### Chat Playground

按知识库隔离会话，流式问答，右侧可查看来源、上下文和当次 Trace。演示用llm使用deepseek-flash。

![Chat Playground](imgs/Chat%20Playground.png)

### Observability

汇总 Retrieval / Chat 请求的延迟、分阶段耗时、Token、日志与错误。

![Observability](imgs/Observability.png)

### Evaluation

管理工作台内的评估数据集与实验。可只评估检索，也可跑完整 RAG 并由 Judge 打分。

## 环境与依赖

| 项 | 说明 |
|---|---|
| Python | 建议 3.10 |
| 后端依赖 | `pip install -r requirements.txt` |
| 网关依赖 | `pip install -r frontend/gateway/requirements.txt` |
| 向量库 | Milvus，真实问答必选 |
| LLM | OpenAI 兼容接口，需可用 API Key |
| Embedding / Reranker | 本地模型或可加载的模型路径，在配置中指定 |
| GraphRAG | 可选，独立 HTTP 服务 |
| NebulaGraph | 可选，图检索 |
| Langfuse | 可选，全链路追踪 |
| MinerU | 可选，PDF / Word 解析 |

首次启动后端会加载 Embedding 与 Reranker，可能需要数十秒。

## 配置

1. 复制 `.env.example` 为 `.env`，填入密钥。
2. 编辑 `conf/config.yaml`：Milvus 地址、LLM `base_url` / `model_name`、Embedding 与 Reranker 模型位置。
3. 修改配置或 `.env` 后重启后端。

`.env` 中常用项：

| 变量 | 用途 |
|---|---|
| `APP_LLM_API_KEY` | 大模型 API Key |
| `APP_VECTOR_STORE_PASSWORD` | Milvus 密码 |
| `APP_KNOWLEDGE_GRAPH_PASSWORD` | NebulaGraph 密码（可选） |
| `APP_LANGFUSE_LANGFUSE_SECRET_KEY` / `APP_LANGFUSE_LANGFUSE_PUBLIC_KEY` | Langfuse（可选） |
| `APP_MINERU_TOKEN` | MinerU（可选） |

`conf/config.yaml` 中不要填写真实密钥。Embedding / Reranker 的 `model_name_or_path` 改成你本机的模型路径或模型名。

所有后端和网关命令都在**仓库根目录**执行。

## 外部服务

这些服务不随本仓库启动，需要事先就绪，并与 `conf/config.yaml` 中的地址、端口、账号一致。

**Milvus（必选）**  
默认 `127.0.0.1:19530`。可用官方 Standalone Docker Compose 启动。

**GraphRAG（可选）**  
独立 HTTP 服务，默认 `http://127.0.0.1:8001`。需提供检索与文档写入接口，且知识库名与配置中的默认库名一致。

**NebulaGraph（可选）**  
图数据库，默认端口 `9669`。当前为全局 space，不按知识库隔离。

**Langfuse / MinerU（可选）**  
分别用于追踪和文档解析。未配置时对应能力关闭或回退到本地解析。

建议启动顺序：Milvus → 可选 GraphRAG / NebulaGraph → 后端 → 网关。

## 启动

### 演示模式（无需后端）

直接打开 `frontend/web/index.html`，或：

```bash
python -m http.server 8765 --bind 127.0.0.1 --directory frontend/web
```

访问 `http://127.0.0.1:8765/index.html?demo=1`。界面使用内置模拟数据，并显示 DEMO 标识。

### 真实模式

先确保 Milvus 可连，并已配置 `.env` 与模型路径。

```bash
# 终端 1：后端（首次加上 --create_tables）
python server/main.py --create_tables

# 终端 2：网关
pip install -r frontend/gateway/requirements.txt
python frontend/gateway/app.py
```

- 工作台：http://127.0.0.1:9003
- 后端 API 文档：http://127.0.0.1:7861/docs
- 网关健康检查：http://127.0.0.1:9003/api/health

网关可用环境变量调整后端地址和端口，例如 `RAG_API_BASE_URL`、`RAG_GATEWAY_HOST`、`RAG_GATEWAY_PORT`。`RAG_ENABLE_TRACE=true` 才会开放 Trace 代理；该接口会重跑检索和生成，默认关闭。

## 本地数据

运行后会在本地生成知识库文件、SQLite 元数据和日志。这些目录已被忽略，不要提交。
