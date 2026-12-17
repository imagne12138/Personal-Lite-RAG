/* 演示模式 Mock API：不依赖后端即可体验完整界面与交互（直接打开 index.html 或 ?demo=1） */
(function (global) {
  "use strict";

  var DEMO_KB = "university_student_innovation";

  function createMockApi() {
    var store = {
      // 与后端 DB 一致：按创建顺序存放，前端展示时倒序（新知识库在前）
      kbs: [
        {
          name: "new",
          files: []
        },
        {
          name: "kaggle",
          files: [
            { file_name: "Discussions on Kaggle.txt", file_ext: ".txt", file_size: 18432, docs_count: 3, create_time: "2026-01-30 09:10:00" },
            { file_name: "自然语言处理实战-配套资源说明.txt", file_ext: ".txt", file_size: 9216, docs_count: 2, create_time: "2026-01-30 09:12:00" }
          ]
        },
        {
          name: "university_student_innovation",
          files: [
            { file_name: "大学生创新创业三年行动计划.pdf", file_ext: ".pdf", file_size: 271472, docs_count: 14, create_time: "2026-02-13 14:33:56" },
            { file_name: "RAG的五种切分策略.pdf", file_ext: ".pdf", file_size: 2632906, docs_count: 8, create_time: "2026-02-13 14:35:00" },
            { file_name: "book.pdf", file_ext: ".pdf", file_size: 299285, docs_count: 11, create_time: "2026-03-22 10:35:53" }
          ]
        }
      ]
    };

    function abortError() {
      var err = new Error("已停止生成");
      err.name = "AbortError";
      return err;
    }

    function delay(ms, signal) {
      return new Promise(function (resolve, reject) {
        if (signal && signal.aborted) {
          reject(abortError());
          return;
        }
        var timer = setTimeout(function () {
          cleanup();
          resolve();
        }, ms);
        function onAbort() {
          clearTimeout(timer);
          cleanup();
          reject(abortError());
        }
        function cleanup() {
          if (signal) signal.removeEventListener("abort", onAbort);
        }
        if (signal) signal.addEventListener("abort", onAbort);
      });
    }

    function findKb(name) {
      for (var i = 0; i < store.kbs.length; i += 1) {
        if (store.kbs[i].name === name) return store.kbs[i];
      }
      return null;
    }

    var ANSWERS = [
      {
        pattern: /切分|chunk|分割/i,
        text: [
          "根据知识库中的《RAG的五种切分策略.pdf》，常见的文本切分策略包括：",
          "",
          "1. **固定长度切分**：按字符或 token 数量切分，实现简单，但容易切断语义。",
          "2. **递归字符切分**：按段落、句子、词语逐级回退切分，尽量保持语义完整。",
          "3. **语义切分**：根据嵌入向量的相似度变化寻找切分点。",
          "4. **文档结构切分**：利用标题、章节等结构信息进行切分。",
          "5. **父子 / 多向量切分**：用小块做检索、大块做生成，或为每个块生成摘要用于召回。",
          "",
          "> 实践建议：中文场景下常用 `ChineseRecursiveTextSplitter`，并配合适当的 `chunk_overlap`。",
          "",
          "```python",
          "splitter = ChineseRecursiveTextSplitter(",
          "    chunk_size=500,",
          "    chunk_overlap=50,",
          ")",
          "```",
          "",
          "> 提示：这是演示模式下的模拟回答，接入真实后端后将基于检索结果生成。"
        ].join("\n")
      },
      {
        pattern: /创新创业|三年行动|行动计划/i,
        text: [
          "根据知识库中的《大学生创新创业三年行动计划.pdf》，其主要内容可以概括为：",
          "",
          "### 总体目标",
          "通过三年时间完善大学生创新创业教育体系，提升学生的创新精神、创业意识和实践能力。",
          "",
          "### 重点任务",
          "- **课程建设**：将创新创业教育融入人才培养全过程",
          "- **平台建设**：建设实践基地与孵化平台，提供项目孵化支持",
          "- **师资建设**：加强专兼结合的创新创业导师队伍",
          "- **成果转化**：鼓励优秀项目参加各类创新创业竞赛并推动落地",
          "",
          "### 保障措施",
          "明确责任分工、加大经费投入、健全考核评价机制。",
          "",
          "> 提示：这是演示模式下的模拟回答，接入真实后端后将基于检索结果生成。"
        ].join("\n")
      },
      {
        pattern: /graphrag|知识图谱|图谱/i,
        text: [
          "关于 **GraphRAG**：",
          "",
          "- GraphRAG 在传统向量检索的基础上引入**知识图谱**，抽取实体与关系并构建图结构。",
          "- 检索时既能做局部实体检索，也能做全局社区摘要，适合回答跨文档、总结类问题。",
          "- 与普通 RAG 的区别：普通 RAG 依赖相似度召回文本块，GraphRAG 多了图结构上的关联与聚合能力。",
          "",
          "本项目在向量检索之外接入了图检索器（NebulaGraph / GraphRAG 重排器），最终由重排序器统一融合结果。",
          "",
          "> 提示：这是演示模式下的模拟回答，接入真实后端后将基于检索结果生成。"
        ].join("\n")
      }
    ];

    function pickAnswer(query, kbName) {
      for (var i = 0; i < ANSWERS.length; i += 1) {
        if (ANSWERS[i].pattern.test(query)) return ANSWERS[i].text;
      }
      var kb = findKb(kbName);
      var fileCount = kb ? kb.files.length : 0;
      return [
        "关于你的问题：**" + query + "**",
        "",
        "以下是演示模式下的模拟回答：",
        "",
        "- 当前知识库 `" + kbName + "` 中共有 " + fileCount + " 个文档。",
        "- 真实模式下，系统会先从知识库检索相关片段，再交给大模型生成回答。",
        "- 本回答不包含真实检索内容，仅用于展示界面与流式输出效果。",
        "",
        "> 提示：启动 gateway 并连接后端 api server 后即可获得真实回答。"
      ].join("\n");
    }

    /* ====================== Retrieval Lab 模拟数据与算法 ====================== */
    var RETRIEVAL_ROUTES = ["vector", "graphrag", "nebula"];
    var RETRIEVAL_LABELS = { vector: "Vector", graphrag: "GraphRAG", nebula: "NebulaGraph" };
    var VECTOR_POOL = [
      { id: "v-01", file: "attention.pdf", page: 12, ip: 0.94, rerank: 4.21, content: "Bahdanau Attention 首先计算 Query 与每个 Encoder Hidden State 的匹配分数，再通过 Softmax 归一化为注意力权重，最后对 Value 加权求和得到上下文向量。" },
      { id: "v-02", file: "attention.pdf", page: 13, ip: 0.91, rerank: 3.87, content: "注意力分数 e_ij = a(s_{i-1}, h_j) 由一个前馈神经网络学习得到，其中 a(·) 是加性注意力打分函数，这是 Bahdanau 注意力区别于 Luong 乘性注意力的关键。" },
      { id: "v-03", file: "attention.pdf", page: 13, ip: 0.87, rerank: 2.94, content: "Attention Score 经 Softmax 转换为权重 α_ij = exp(e_ij) / Σ_k exp(e_ik)，权重越大表示解码第 i 步时对第 j 个编码器状态的关注越强。" },
      { id: "v-04", file: "attention.pdf", page: 14, ip: 0.82, rerank: 1.42, content: "解码器在每一步根据上一隐藏状态与上下文向量计算新的隐藏状态，并预测当前输出词的概率分布。" },
      { id: "v-05", file: "深度学习讲义.pdf", page: 8, ip: 0.79, rerank: 0.86, content: "Bahdanau Attention 解决了固定长度上下文向量在长句子上信息瓶颈的问题，使模型能够动态对齐源语言与目标语言。" },
      { id: "v-06", file: "深度学习讲义.pdf", page: 9, ip: 0.73, rerank: 0.11, content: "训练时注意力权重可以用直观的对齐矩阵可视化，用于分析源语言词与目标语言词之间的对应关系。" },
      { id: "v-07", file: "attention.pdf", page: 15, ip: 0.69, rerank: -0.68, content: "Transformer 中的 Scaled Dot-Product Attention 可以看作 Bahdanau 注意力的并行化形式，使用 Q、K、V 三个矩阵计算。" },
      { id: "v-08", file: "深度学习讲义.pdf", page: 6, ip: 0.64, rerank: -1.12, content: "Encoder 通常使用双向 RNN，每个位置的隐藏状态同时包含前向与后向上下文信息。" },
      { id: "v-09", file: "深度学习讲义.pdf", page: 11, ip: 0.58, rerank: -1.55, content: "Beam Search 在解码阶段维护多个候选序列，并通过长度惩罚缓解生成结果过短的问题。" },
      { id: "v-10", file: "深度学习讲义.pdf", page: 3, ip: 0.51, rerank: -2.05, content: "词嵌入层将离散词 ID 映射为稠密向量，并通过查找表方式实现高效索引。" }
    ];
    var GRAPH_DOC = {
      id: "g-01",
      rerank: 1.75,
      content: "GraphRAG 全局上下文（rag）：Attention 机制由 Query、Key、Value 三元组定义；Bahdanau Attention 属于加性注意力，与 Luong Attention、Scaled Dot-Product Attention 构成实体关系。相关实体：Encoder、Decoder、Softmax、Context Vector。"
    };
    var NEBULA_DOC = {
      id: "n-01",
      rerank: 2.31,
      content: "图数据库查询结果（space MedicaKG）：(Bahdanau Attention)-[IS_A]->(Additive Attention)；(Scaled Dot-Product Attention)-[VARIANT_OF]->(Attention Mechanism)；(Encoder)-[OUTPUTS]->(Hidden State)。",
      ngql: "MATCH (a:Algorithm)-[r]-(b:Algorithm)\nWHERE a.name CONTAINS \"Attention\"\nRETURN a.name, type(r), b.name\nLIMIT 10",
      schema: "TAG: Algorithm(name, description)\nTAG: Concept(name)\nEDGE: IS_A, VARIANT_OF, RELATED_TO, OUTPUTS",
      rows: [["Bahdanau Attention", "IS_A", "Additive Attention"], ["Scaled Dot-Product Attention", "VARIANT_OF", "Attention Mechanism"], ["Encoder", "OUTPUTS", "Hidden State"]]
    };
    var RERANK_SCORES = { "g-01": GRAPH_DOC.rerank, "n-01": NEBULA_DOC.rerank };
    VECTOR_POOL.forEach(function (c) { RERANK_SCORES[c.id] = c.rerank; });
    var NEBULA_DEBUG = { generated_ngql: NEBULA_DOC.ngql, schema_excerpt: NEBULA_DOC.schema, rows: NEBULA_DOC.rows };
    var retrievalRunSeq = 0;

    function round5(value) {
      return Math.round(value * 100000) / 100000;
    }

    function retrievalVectorCandidates(threshold, topK) {
      var th = Number(threshold) || 0;
      var limit = Math.max(1, Math.min(50, Number(topK) || 10));
      return VECTOR_POOL.filter(function (c) { return c.ip >= th; }).slice(0, limit).map(function (c, idx) {
        return {
          candidate_id: "c-vec-" + (idx + 1),
          chunk_id: c.id,
          content: c.content,
          metadata: { filename: c.file, page: c.page, id: c.id },
          score: c.ip,
          score_type: "ip_similarity",
          rank: idx + 1,
          source_route: "vector"
        };
      });
    }

    function retrievalGraphCandidates() {
      return [{
        candidate_id: "c-graph-1",
        chunk_id: GRAPH_DOC.id,
        content: GRAPH_DOC.content,
        metadata: { source: "graphrag:rag" },
        score: null,
        score_type: "none",
        rank: 1,
        source_route: "graphrag"
      }];
    }

    function retrievalNebulaCandidates(includeDebug) {
      var candidate = {
        candidate_id: "c-neb-1",
        chunk_id: NEBULA_DOC.id,
        content: NEBULA_DOC.content,
        metadata: { space: "MedicaKG", source: "nebula" },
        score: null,
        score_type: "none",
        rank: 1,
        source_route: "nebula"
      };
      if (includeDebug) candidate.ngql = NEBULA_DOC.ngql;
      return [candidate];
    }

    function retrievalRouteVector(status, latency, candidates, kb, error) {
      return { status: status, latency_ms: latency, error: error || null, binding: { scope: "knowledge_base", name: kb }, file_filter: null, candidates: candidates || [] };
    }
    function retrievalRouteGraphrag(status, latency, candidates, error) {
      return { status: status, latency_ms: latency, error: error || null, binding: { scope: "global", name: "rag" }, candidates: candidates || [] };
    }
    function retrievalRouteNebula(status, latency, candidates, error, debug) {
      return { status: status, latency_ms: latency, error: error || null, binding: { scope: "global", space: "MedicaKG" }, debug: debug || null, candidates: candidates || [] };
    }

    function retrievalFuse(routes, config) {
      var k = Math.max(1, Number(config.rrf_k) || 60);
      var contributing = RETRIEVAL_ROUTES.filter(function (rt) {
        var r = routes[rt];
        var w = config.weights && config.weights[rt] != null ? Number(config.weights[rt]) : 1;
        return r && r.status === "ok" && (r.candidates || []).length > 0 && w > 0;
      });
      if (!contributing.length) return { fused: [], singleRoute: false, contributing: [] };
      if (contributing.length < 2) {
        var singleRoute = contributing[0];
        var singleFused = routes[singleRoute].candidates.map(function (c, idx) {
          return {
            chunk_id: c.chunk_id, candidate_id: c.candidate_id, content: c.content, metadata: c.metadata,
            rrf_score: null, rrf_rank: idx + 1, contributions: []
          };
        });
        return { fused: singleFused, singleRoute: true, contributing: contributing };
      }
      var map = new Map();
      var order = 0;
      contributing.forEach(function (rt) {
        var weight = Number(config.weights && config.weights[rt] != null ? config.weights[rt] : 1);
        routes[rt].candidates.forEach(function (c, idx) {
          var cid = c.chunk_id || c.candidate_id;
          var rank = idx + 1;
          var score = weight / (k + rank);
          if (!map.has(cid)) {
            map.set(cid, {
              chunk_id: c.chunk_id, candidate_id: c.candidate_id, content: c.content, metadata: c.metadata,
              rrf_score: 0, contributions: [], _order: order++, _route: rt
            });
          }
          var item = map.get(cid);
          item.contributions.push({ route: rt, rank: rank, weight: weight, score: round5(score) });
          item.rrf_score += score;
        });
      });
      var fused = Array.from(map.values()).sort(function (a, b) {
        return (b.rrf_score - a.rrf_score) || (a._order - b._order);
      });
      fused.forEach(function (item, idx) {
        delete item._order;
        delete item._route;
        item.rrf_rank = idx + 1;
        item.rrf_score = round5(item.rrf_score);
      });
      return { fused: fused, singleRoute: false, contributing: contributing };
    }

    function retrievalFinalize(routes, config, fusion) {
      var fused = fusion.fused;
      if (!fused.length) return { reranked: [], final: [] };
      var reranked = [];
      var finalItems = [];
      function rankMapFor(cid) {
        var out = {};
        RETRIEVAL_ROUTES.forEach(function (rt) {
          out[rt] = null;
          var r = routes[rt];
          if (r && r.status === "ok") {
            for (var i = 0; i < (r.candidates || []).length; i += 1) {
              var c = r.candidates[i];
              if ((c.chunk_id || c.candidate_id) === cid) {
                out[rt] = i + 1;
                break;
              }
            }
          }
        });
        return out;
      }
      function makeFinal(item, rank, rerankScore, rerankRank) {
        return {
          rank: rank,
          chunk_id: item.chunk_id,
          candidate_id: item.candidate_id,
          content: item.content,
          metadata: item.metadata,
          route_ranks: rankMapFor(item.chunk_id || item.candidate_id),
          rrf_rank: fusion.singleRoute ? null : item.rrf_rank,
          rrf_score: fusion.singleRoute ? null : item.rrf_score,
          rerank_rank: rerankRank,
          rerank_score: rerankScore
        };
      }
      if (config.rerank) {
        var ranked = fused.map(function (item, idx) {
          return {
            item: item,
            corpus_rank: idx + 1,
            rerank_score: RERANK_SCORES[item.chunk_id] != null ? RERANK_SCORES[item.chunk_id] : -1.25
          };
        }).sort(function (a, b) { return b.rerank_score - a.rerank_score; });
        var topN = Math.max(1, Math.min(Number(config.rerank_top_n) || 5, ranked.length));
        ranked.slice(0, topN).forEach(function (entry, idx) {
          reranked.push({
            chunk_id: entry.item.chunk_id,
            rerank_score: Number(entry.rerank_score.toFixed(2)),
            rerank_score_type: "cross_encoder_logit",
            rerank_rank: idx + 1,
            corpus_rank: entry.corpus_rank
          });
          finalItems.push(makeFinal(entry.item, idx + 1, Number(entry.rerank_score.toFixed(2)), idx + 1));
        });
      } else {
        var limit = Math.max(1, Math.min(fused.length, Number(config.top_k) || fused.length));
        finalItems = fused.slice(0, limit).map(function (item, idx) {
          return makeFinal(item, idx + 1, null, null);
        });
      }
      return { reranked: reranked, final: finalItems };
    }

    function retrievalSumTimings(timings) {
      var total = 0;
      Object.keys(timings).forEach(function (key) {
        if (key !== "total" && typeof timings[key] === "number") total += timings[key];
      });
      timings.total = total;
      return timings;
    }

    return {
      async getRetrievalConfig() {
        await delay(120);
        return {
          routes: [
            { id: "vector", name: "Vector", scope: "knowledge_base", score_type: "ip_similarity", score_label: "Vector IP", healthy: true, description: "Embedding / Vector · Milvus 向量检索 · HNSW + IP · 按知识库隔离" },
            { id: "graphrag", name: "GraphRAG", scope: "global", binding: { scope: "global", name: "rag" }, score_type: "none", healthy: true, description: "全局图谱上下文 · 1 个 Document · 无分数" },
            { id: "nebula", name: "NebulaGraph", scope: "global", binding: { scope: "global", space: "MedicaKG" }, score_type: "none", healthy: true, description: "全局 space MedicaKG · LLM 生成 nGQL · 无分数" }
          ],
          defaults: {
            strategy: "auto", top_k: 10, score_threshold: 0, rerank: true, rerank_top_n: 5,
            rrf_k: 60, weights: { vector: 1, graphrag: 1, nebula: 1 },
            multi_query: true, route_query_by_file: false, debug: true
          },
          models: {
            embedding: { name: "bge-large-zh", dimensions: 1024 },
            rerank: { name: "bge-reranker-large" }
          },
          splitter: { chunk_size: 500, chunk_overlap: 50, smaller_chunk_size: 0, summary: 0 },
          graphrag: { enabled: true, base_url: "mock://graphrag", default_knowledge_base: "rag", auto_sync: true },
          nebula: { space: "MedicaKG", healthy: true },
          sample_queries: [
            "Bahdanau Attention 如何计算？",
            "Attention 机制有哪些类型，Bahdanau 与 Luong 注意力有何区别？",
            "Attention 权重如何归一化？"
          ]
        };
      },

      async runRetrieval(params) {
        params = params || {};
        var query = String(params.query || "").trim();
        if (!query) throw new Error("query 不能为空");
        var kb = String(params.kb || params.knowledge_base_name || "").trim();
        if (!kb) throw new Error("knowledge_base_name 不能为空");
        var strategy = String(params.strategy || "auto");
        var allowedStrategies = ["auto", "vector", "graphrag", "nebula", "hybrid"];
        if (allowedStrategies.indexOf(strategy) === -1) throw new Error("不支持的检索策略：" + strategy);

        var topK = Number(params.top_k != null ? params.top_k : 10);
        if (!isFinite(topK) || Math.floor(topK) !== topK || topK < 1 || topK > 50) throw new Error("topk 需为 1–50 的整数");
        var threshold = Number(params.score_threshold != null ? params.score_threshold : 0);
        if (!isFinite(threshold) || threshold < 0 || threshold > 1) throw new Error("score_threshold 需在 0–1 之间");
        var rerank = params.rerank !== false;
        var rerankTopN = Number(params.rerank_top_n != null ? params.rerank_top_n : 5);
        if (rerank && (!isFinite(rerankTopN) || Math.floor(rerankTopN) !== rerankTopN || rerankTopN < 1)) {
          throw new Error("rerank_top_n 需为 ≥1 的整数");
        }
        var rrfK = Number(params.rrf_k != null ? params.rrf_k : 60);
        if (!isFinite(rrfK) || Math.floor(rrfK) !== rrfK || rrfK < 1) throw new Error("rrf_k 需为 ≥1 的整数");
        var multiQuery = params.multi_query !== false;
        var routeQueryByFile = !!params.route_query_by_file;
        var debug = params.debug !== false;

        var weights = { vector: 1, graphrag: 1, nebula: 1 };
        if (strategy === "hybrid") {
          var weightsIn = params.weights || {};
          RETRIEVAL_ROUTES.forEach(function (rt) {
            if (weightsIn[rt] != null) weights[rt] = Number(weightsIn[rt]);
            if (!isFinite(weights[rt]) || weights[rt] < 0) throw new Error("weights 需为 ≥0 的数字");
          });
        }

        var selected;
        if (strategy === "hybrid") {
          var routesIn = Array.isArray(params.routes) ? params.routes : RETRIEVAL_ROUTES;
          selected = RETRIEVAL_ROUTES.filter(function (rt) { return routesIn.indexOf(rt) !== -1; });
          if (!selected.length) throw new Error("Hybrid 至少需要启用一条检索路线");
          if (!selected.some(function (rt) { return weights[rt] > 0; })) {
            throw new Error("Hybrid 权重不可全部为 0（至少一条参与融合的路线权重 > 0）");
          }
        } else if (strategy === "auto") {
          selected = RETRIEVAL_ROUTES.slice();
        } else {
          selected = [strategy];
        }

        var disabledRoute = function (rt) {
          if (rt === "vector") return retrievalRouteVector("disabled", 0, [], kb);
          if (rt === "graphrag") return retrievalRouteGraphrag("disabled", 0, []);
          return retrievalRouteNebula("disabled", 0, []);
        };
        var routes = {
          vector: disabledRoute("vector"),
          graphrag: disabledRoute("graphrag"),
          nebula: disabledRoute("nebula")
        };
        var timings = {
          pre_retrieval: multiQuery ? 240 : 0,
          embedding: 12,
          vector: 0, graphrag: 0, nebula: 0,
          rrf: 0, rerank: rerank ? 210 : 0
        };
        var graphTimeout = "timeout after 60s：GraphRAG 服务未在超时内响应";
        var routerReason = "";
        var routerMode = strategy === "auto" ? "auto" : "manual";

        if (strategy === "auto") {
          var autoVector = retrievalVectorCandidates(threshold, topK);
          routes.vector = retrievalRouteVector(autoVector.length ? "ok" : "empty", 180, autoVector, kb);
          routes.graphrag = retrievalRouteGraphrag("timeout", 400, [], graphTimeout);
          routes.nebula = retrievalRouteNebula("ok", 310, retrievalNebulaCandidates(debug), null, debug ? NEBULA_DEBUG : null);
          timings.vector = 180;
          timings.graphrag = 400;
          timings.nebula = 310;
          routerReason = "混合型问题：计算细节 + 机制关系，启用三路并行召回";
        } else if (strategy === "hybrid") {
          if (selected.indexOf("vector") !== -1) {
            var hybridVector = retrievalVectorCandidates(threshold, topK);
            routes.vector = retrievalRouteVector(hybridVector.length ? "ok" : "empty", 180, hybridVector, kb);
            timings.vector = 180;
          }
          if (selected.indexOf("graphrag") !== -1) {
            routes.graphrag = retrievalRouteGraphrag("ok", 230, retrievalGraphCandidates());
            timings.graphrag = 230;
          }
          if (selected.indexOf("nebula") !== -1) {
            routes.nebula = retrievalRouteNebula("ok", 310, retrievalNebulaCandidates(debug), null, debug ? NEBULA_DEBUG : null);
            timings.nebula = 310;
          }
          var weightText = selected.map(function (rt) { return RETRIEVAL_LABELS[rt] + " " + Number(weights[rt]).toFixed(1); }).join(" / ");
          routerReason = "手动 Hybrid：" + selected.map(function (rt) { return RETRIEVAL_LABELS[rt]; }).join(" + ") +
            " · 权重 " + weightText + " · RRF k=" + rrfK;
        } else if (strategy === "vector") {
          var vectorCands = retrievalVectorCandidates(threshold, topK);
          routes.vector = retrievalRouteVector(vectorCands.length ? "ok" : "empty", 180, vectorCands, kb);
          timings.vector = 180;
          routerReason = "手动策略：仅向量检索" + (routeQueryByFile ? " · 按文件名路由开启" : "");
        } else if (strategy === "graphrag") {
          routes.graphrag = retrievalRouteGraphrag("ok", 230, retrievalGraphCandidates());
          timings.graphrag = 230;
          routerReason = "手动策略：仅 GraphRAG 检索 · 全局图谱上下文（无分数）";
        } else if (strategy === "nebula") {
          routes.nebula = retrievalRouteNebula("ok", 220, retrievalNebulaCandidates(debug), null, debug ? NEBULA_DEBUG : null);
          timings.nebula = 220;
          routerReason = "手动策略：仅 NebulaGraph 检索 · 全局 space MedicaKG（无分数）";
        }

        var skipped = strategy === "auto" ? [] : RETRIEVAL_ROUTES.filter(function (rt) {
          return selected.indexOf(rt) === -1;
        }).map(function (rt) {
          return { route: rt, reason: strategy === "hybrid" ? "未勾选" : "未启用" };
        });

        var config = {
          routes: selected,
          weights: weights,
          rrf_k: rrfK,
          top_k: topK,
          score_threshold: threshold,
          rerank: rerank,
          rerank_top_n: rerankTopN,
          multi_query: multiQuery,
          route_query_by_file: routeQueryByFile,
          debug: debug
        };
        var fusion = retrievalFuse(routes, config);
        var fin = retrievalFinalize(routes, config, fusion);
        if (!fusion.fused.length) timings.rrf = 0;
        else if (!fusion.singleRoute) timings.rrf = 2;
        if (!config.rerank || !fusion.fused.length) timings.rerank = 0;
        retrievalSumTimings(timings);

        await delay(720);
        retrievalRunSeq += 1;
        var now = new Date();
        function p2(n) { return String(n).padStart(2, "0"); }
        var runId = "r-" + now.getFullYear() + p2(now.getMonth() + 1) + p2(now.getDate()) + "-" +
          p2(now.getHours()) + p2(now.getMinutes()) + p2(now.getSeconds()) + "-" + p2(retrievalRunSeq % 100);

        return {
          run_id: runId,
          kb: kb,
          query: query,
          strategy: strategy,
          config: config,
          router_decision: {
            mode: routerMode,
            selected: selected,
            skipped: skipped,
            reason: routerReason,
            overridden: false
          },
          timings_ms: timings,
          expanded_queries: multiQuery ? [query, query + " 原理与计算步骤", "注意力机制 打分 softmax 加权求和"] : [],
          routes: routes,
          fused: fusion.fused,
          reranked: fin.reranked,
          final: fin.final,
          single_route_mode: fusion.singleRoute,
          contributing_routes: fusion.contributing
        };
      },

      async health() {
        return {
          backend_ok: true,
          backend_url: "mock://demo",
          trace_enabled: false,
          files_source: "mock"
        };
      },

      async listKbs() {
        await delay(120);
        // 与后端 DB 查询顺序一致（按创建顺序返回，前端自行倒序展示）
        return store.kbs.map(function (kb) { return kb.name; });
      },

      async createKb(name) {
        await delay(260);
        if (!name) throw new Error("知识库名称不能为空");
        if (findKb(name)) throw new Error("已存在同名知识库 " + name);
        store.kbs.push({ name: name, files: [] });
      },

      async clearKb(name) {
        await delay(320);
        var kb = findKb(name);
        if (!kb) throw new Error("未找到知识库 " + name);
        kb.files = [];
      },

      async deleteKb(name) {
        await delay(320);
        var index = -1;
        for (var i = 0; i < store.kbs.length; i += 1) {
          if (store.kbs[i].name === name) {
            index = i;
            break;
          }
        }
        if (index === -1) throw new Error("未找到知识库 " + name);
        store.kbs.splice(index, 1);
      },

      async uploadFiles(kbName, files) {
        var kb = findKb(kbName);
        if (!kb) throw new Error("未找到知识库 " + kbName);
        await delay(900);
        var failed = {};
        var succeeded = [];
        for (var i = 0; i < files.length; i += 1) {
          var file = files[i];
          // 演示模式：文件名包含 fail / corrupt / 损坏 / 失败 时模拟处理失败，便于验证失败态与重试
          if (/fail|corrupt|损坏|失败/i.test(file.name || "")) {
            failed[file.name] = "演示模式模拟的处理失败：文档解析或切分过程中断";
            continue;
          }
          var match = /\.([^.]+)$/.exec(file.name || "");
          var ext = match ? "." + match[1].toLowerCase() : "";
          var record = {
            file_name: file.name,
            file_ext: ext,
            file_size: file.size || 0,
            docs_count: Math.max(1, Math.min(20, Math.round((file.size || 1024) / 15000))),
            create_time: new Date().toISOString().slice(0, 19).replace("T", " ")
          };
          var existing = null;
          for (var j = 0; j < kb.files.length; j += 1) {
            if (kb.files[j].file_name === file.name) {
              existing = j;
              break;
            }
          }
          if (existing !== null) {
            kb.files[existing] = record;
          } else {
            kb.files.push(record);
          }
          succeeded.push(file.name);
        }
        return { failed_files: failed, succeeded_files: succeeded };
      },

      async listFiles(kbName) {
        await delay(140);
        if (!findKb(kbName)) throw new Error("未找到知识库 " + kbName);
        return findKb(kbName).files.map(function (item) {
          return Object.assign({}, item);
        });
      },

      async trace() {
        return { code: 200, msg: "trace disabled in demo", data: null };
      },

      async *chatStream(params) {
        var query = params.query || "";
        var kbName = params.knowledge_base_name || params.kb || DEMO_KB;
        var signal = params.signal;

        if (!findKb(kbName)) throw new Error("未找到知识库 " + kbName);

        await delay(380, signal);
        var answer = pickAnswer(query, kbName);
        var cursor = 0;

        while (cursor < answer.length) {
          cursor = Math.min(answer.length, cursor + 3);
          yield answer.slice(0, cursor);
          await delay(16, signal);
        }
      }
    };
  }

  global.RagMockApi = { create: createMockApi };
})(typeof window !== "undefined" ? window : globalThis);
