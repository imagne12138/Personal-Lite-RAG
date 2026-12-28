/* RAG Studio · Observability（Request Traces / Trace Detail / Latency & Token / Retrieval Logs / Error Analysis）
   真实模式：GET /api/traces 合并 Retrieval Run + Chat Trace；详情 GET /api/traces/{id}。
   演示模式：localStorage 或内置示例 Run。服务端失败时降级本地 ragStudio.runs.<kb>。
   Token 用量仅在 LLM 返回 usage 时展示，不估算。 */
(function (global) {
  "use strict";

  var RS = global.RagStudio = global.RagStudio || {};
  var util = RS.util;
  var store = RS.store;
  var ui = RS.ui;
  var router = RS.router;

  var esc = util.escapeHtml;
  var icon = util.icon;
  var pad2 = util.pad2;

  var ROUTE_ORDER = ["vector", "bm25", "graphrag", "nebula"];
  var ROUTE_LABELS = { vector: "Vector", bm25: "BM25", graphrag: "GraphRAG", nebula: "NebulaGraph" };
  var STRATEGY_LABELS = { auto: "Auto", vector: "Vector", bm25: "BM25", graphrag: "GraphRAG", nebula: "NebulaGraph", hybrid: "Hybrid", chat: "Chat" };
  var STAGE_LABELS = [
    ["pre_retrieval", "Preprocessing / Query Expansion"],
    ["embedding", "Query Embedding"],
    ["vector", "Vector Retrieval"],
    ["bm25", "BM25 Retrieval"],
    ["graphrag", "GraphRAG Retrieval"],
    ["nebula", "NebulaGraph Retrieval"],
    ["rrf", "RRF Fusion"],
    ["rerank", "Reranker"],
    ["retrieval", "Retrieval Chain (Chat)"],
    ["generate", "LLM Generation (Chat)"],
    ["total", "总耗时"]
  ];
  var TRACE_TABS = [
    ["traces", "Request Traces"],
    ["latency", "Latency & Token"],
    ["logs", "Retrieval Logs"],
    ["errors", "Error Analysis"]
  ];

  var pageEl = null;
  var O = {
    route: null,
    tab: "traces",
    traceId: "",
    selectedSpanId: "root",
    collapsed: {},
    runs: [],
    localRuns: [],
    demoRuns: [],
    usingDemo: false,
    runsFromServer: false,
    localFallback: false,
    runsLoadError: "",
    trace: null,
    traceRun: null,
    filters: { kb: "all", strategy: "all", status: "all", range: "all", q: "" },
    logFilters: { kb: "all", route: "all", status: "all" },
    models: null,
    modelsLoaded: false,
    metrics: null,
    serverLogs: null,
    serverErrors: null,
    retention: null
  };

  function obsEmbedMeta() {
    var m = O.models && O.models.embedding;
    return {
      model: (m && m.name) ? m.name : "—",
      dimensions: m && m.dimensions != null ? m.dimensions : null
    };
  }

  function obsRerankModel() {
    var m = O.models && O.models.rerank;
    return (m && m.name) ? m.name : "—";
  }

  function obsLlmModel() {
    var m = O.models && O.models.llm;
    return (m && m.name) ? m.name : "—";
  }

  function traceListParams() {
    var f = O.filters;
    return {
      kb: f.kb === "all" ? "" : f.kb,
      strategy: f.strategy,
      status: f.status,
      q: f.q,
      range: f.range,
      limit: 200
    };
  }

  function traceMetricsParams() {
    var p = traceListParams();
    return { kb: p.kb, range: p.range, strategy: p.strategy, status: p.status, q: p.q, limit: 200 };
  }

  async function loadObsModels() {
    if (O.modelsLoaded) return;
    O.modelsLoaded = true;
    if (store.state.demo) {
      O.models = {
        llm: { name: "deepseek-chat" },
        embedding: { name: "bge-large-zh", dimensions: 1024 },
        rerank: { name: "bge-reranker-large" }
      };
      return;
    }
    var api = store.state.api;
    if (!api || typeof api.getChatConfig !== "function") return;
    try {
      var chatCfg = await api.getChatConfig();
      var retCfg = (typeof api.getRetrievalConfig === "function") ? await api.getRetrievalConfig() : null;
      var cm = (chatCfg && chatCfg.models) || {};
      var rm = (retCfg && retCfg.models) || {};
      O.models = {
        llm: cm.llm || { name: "deepseek-chat" },
        embedding: rm.embedding || cm.embedding || { name: "—", dimensions: null },
        rerank: rm.rerank || cm.rerank || { name: "—" }
      };
    } catch (_) {
      O.models = null;
    }
  }

  /* ========================================================================
     工具
     ======================================================================== */
  function fmtMs(ms) {
    if (ms == null || isNaN(Number(ms))) return "—";
    ms = Number(ms);
    return ms >= 1000 ? (ms / 1000).toFixed(2) + "s" : Math.round(ms) + "ms";
  }
  function fmtNum(v, d) {
    return v == null || isNaN(Number(v)) ? "—" : Number(v).toFixed(d);
  }
  function fmtRRF(v) { return v == null ? "—" : Number(v).toFixed(4); }
  function fmtRerank(v) { return v == null ? "—" : (Number(v) >= 0 ? "+" : "") + Number(v).toFixed(2); }
  function fmtPct(v) {
    return v == null || isNaN(Number(v)) ? "—" : (Number(v) * 100).toFixed(1) + "%";
  }
  function fmtTokenUsage(usage) {
    if (!usage || typeof usage !== "object") return "—";
    if (usage.total_tokens != null && isFinite(Number(usage.total_tokens))) return String(usage.total_tokens);
    var prompt = usage.prompt_tokens != null ? Number(usage.prompt_tokens) : null;
    var completion = usage.completion_tokens != null ? Number(usage.completion_tokens) : null;
    if (prompt != null && completion != null) return String(prompt + completion);
    return "—";
  }
  function runKey(run) {
    return (run && (run.trace_id || run.run_id)) || "";
  }
  function isChatTraceRun(run) {
    return !!(run && (run.source === "chat" || run.strategy === "chat"));
  }
  function normalizeListItem(item) {
    if (!item || typeof item !== "object") return item;
    if (!item.run_id && item.trace_id) item.run_id = item.trace_id;
    if (!item.trace_id && item.run_id) item.trace_id = item.run_id;
    return item;
  }
  function truncate(s, n) {
    s = String(s == null ? "" : s);
    return s.length > n ? s.slice(0, n) + "…" : s;
  }
  function formatCreatedAt(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " +
      pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
  }
  function parseTime(str) {
    if (!str) return null;
    var d = new Date(String(str).replace(" ", "T"));
    return isNaN(d.getTime()) ? null : d;
  }
  function shortTime(str) {
    if (!str) return "—";
    var parts = String(str).split(" ");
    if (parts.length > 1) return parts[0].slice(5) + " " + parts[1].slice(0, 8);
    return String(str);
  }
  function shortClock(str) {
    if (!str) return "";
    var parts = String(str).split(" ");
    if (parts.length > 1) return parts[1].slice(0, 5);
    return shortTime(str);
  }
  function routeLabel(rt) { return ROUTE_LABELS[rt] || rt; }
  function strategyLabel(s) { return STRATEGY_LABELS[s] || s; }
  function routeDot(rt) { return '<span class="rdot ' + esc(rt) + '"></span>'; }
  function totalOf(run) {
    if (run.total_ms != null && isFinite(Number(run.total_ms))) {
      var t0 = run.timings_ms || {};
      if (t0.total == null || !isFinite(Number(t0.total)) || Number(t0.total) === 0) {
        return Number(run.total_ms);
      }
    }
    var t = run.timings_ms || {};
    if (t.total != null && isFinite(Number(t.total))) return Number(t.total);
    var sum = 0;
    ["pre_retrieval", "query_expansion", "embedding", "vector", "bm25", "graphrag", "nebula", "rrf", "rerank"].forEach(function (k) {
      var v = Number(t[k]);
      if (isFinite(v)) sum += v;
    });
    return sum;
  }
  function routeStatus(run, rt) {
    var r = run.routes && run.routes[rt];
    return r ? r.status || "disabled" : "disabled";
  }
  function routeCandidateCount(routeEntry) {
    if (!routeEntry || typeof routeEntry !== "object") return 0;
    if (routeEntry.candidate_count != null && isFinite(Number(routeEntry.candidate_count))) {
      return Number(routeEntry.candidate_count);
    }
    return Array.isArray(routeEntry.candidates) ? routeEntry.candidates.length : 0;
  }
  function failedRoutes(run) {
    return ROUTE_ORDER.filter(function (rt) {
      var st = routeStatus(run, rt);
      return st === "failed" || st === "timeout";
    });
  }
  function hasFullFinal(run) {
    return !!(run && Array.isArray(run.final) && run.final.length);
  }

  function isSummaryRun(run) {
    if (!run || typeof run !== "object" || !runKey(run)) return false;
    if (isChatTraceRun(run)) {
      return !run.debug && !run.result;
    }
    if (hasFullFinal(run)) return false;
    if (run.config && run.routes) {
      var sample = run.routes.vector || run.routes.bm25;
      if (sample && Array.isArray(sample.candidates)) return false;
    }
    return run.final_count != null || run.status || (run.routes && run.routes.vector && run.routes.vector.candidate_count != null);
  }

  function runStatusInfo(run) {
    if (isChatTraceRun(run) && run.status) {
      var chatMap = {
        completed: { key: "ok", label: "正常", cls: "ok" },
        failed: { key: "failed", label: "失败", cls: "err" },
        empty: { key: "empty", label: "零命中", cls: "muted" }
      };
      if (chatMap[run.status]) return chatMap[run.status];
    }
    if (run && run.status && !hasFullFinal(run)) {
      var serverMap = {
        completed: { key: "ok", label: "正常", cls: "ok" },
        partial: { key: "degraded", label: "降级", cls: "warn" },
        empty: { key: "empty", label: "零命中", cls: "muted" },
        degraded: { key: "failed", label: "失败", cls: "err" }
      };
      if (serverMap[run.status]) return serverMap[run.status];
    }
    var failures = failedRoutes(run);
    var finalLen = hasFullFinal(run) ? run.final.length : Number(run.final_count || 0);
    if (failures.length) {
      return finalLen
        ? { key: "degraded", label: "降级", cls: "warn" }
        : { key: "failed", label: "失败", cls: "err" };
    }
    if (!finalLen) return { key: "empty", label: "零命中", cls: "muted" };
    return { key: "ok", label: "正常", cls: "ok" };
  }

  /* ========================================================================
     数据收集
     ======================================================================== */
  function collectLocalRuns() {
    var map = {};
    try {
      for (var i = 0; i < global.localStorage.length; i += 1) {
        var key = global.localStorage.key(i);
        if (!key || key.indexOf("ragStudio.runs.") !== 0) continue;
        var kbKey = key.slice("ragStudio.runs.".length);
        var list = util.storage.get(key, []);
        if (!Array.isArray(list)) continue;
        list.forEach(function (run) {
          if (!run || typeof run !== "object" || !run.run_id) return;
          var copy = run;
          if (!copy.kb) copy.kb = kbKey;
          if (!map[copy.run_id]) map[copy.run_id] = copy;
        });
      }
    } catch (_) { /* localStorage 不可用时忽略 */ }
    return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) {
      return String(b.created_at || "").localeCompare(String(a.created_at || ""));
    });
  }

  function makeCandidate(id, content, meta, score) {
    return { chunk_id: id, candidate_id: "c-" + id, content: content, metadata: meta, score: score, score_type: score == null ? "none" : "ip_similarity" };
  }

  /* 演示模式无本地记录时的内置示例 Run（与 Retrieval Lab Run 契约一致） */
  function buildDemoRuns() {
    var now = Date.now();
    var t1 = formatCreatedAt(new Date(now - 12 * 60000));
    var t2 = formatCreatedAt(new Date(now - 48 * 60000));
    var t3 = formatCreatedAt(new Date(now - 150 * 60000));

    var vecContent = [
      ["v-01", "Bahdanau Attention 首先计算 Query 与每个 Encoder Hidden State 的匹配分数，再通过 Softmax 归一化为注意力权重，最后对 Value 加权求和得到上下文向量。", "attention.pdf", 12, 0.94, 4.21],
      ["v-02", "注意力分数 e_ij = a(s_{i-1}, h_j) 由一个前馈神经网络学习得到，其中 a(·) 是加性注意力打分函数。", "attention.pdf", 13, 0.91, 3.87],
      ["v-03", "Attention Score 经 Softmax 转换为权重 α_ij = exp(e_ij) / Σ_k exp(e_ik)。", "attention.pdf", 13, 0.87, 2.94],
      ["v-04", "解码器在每一步根据上一隐藏状态与上下文向量计算新的隐藏状态。", "attention.pdf", 14, 0.82, 1.42]
    ];
    function vecCands(limit) {
      return vecContent.slice(0, limit == null ? vecContent.length : limit).map(function (c, idx) {
        return {
          candidate_id: "c-vec-" + (idx + 1), chunk_id: c[0], content: c[1],
          metadata: { filename: c[2], page: c[3], id: c[0] }, score: c[4], score_type: "ip_similarity",
          rank: idx + 1, source_route: "vector"
        };
      });
    }
    var graphDoc = {
      candidate_id: "c-graph-1", chunk_id: "g-01",
      content: "GraphRAG 全局上下文（rag）：Bahdanau Attention 属于加性注意力，与 Luong Attention、Scaled Dot-Product Attention 构成实体关系。",
      metadata: { source: "graphrag:rag" }, score: null, score_type: "none", rank: 1, source_route: "graphrag"
    };
    var nebulaDoc = {
      candidate_id: "c-neb-1", chunk_id: "n-01",
      content: "图数据库查询结果（space MedicaKG）：(Bahdanau Attention)-[IS_A]->(Additive Attention)；(Encoder)-[OUTPUTS]->(Hidden State)。",
      metadata: { space: "MedicaKG", source: "nebula" }, score: null, score_type: "none", rank: 1, source_route: "nebula",
      ngql: "MATCH (a:Algorithm)-[r]-(b:Algorithm)\nWHERE a.name CONTAINS \"Attention\"\nRETURN a.name, type(r), b.name\nLIMIT 10"
    };
    function routeVector(status, latency, candidates) {
      return { status: status, latency_ms: latency, error: null, binding: { scope: "knowledge_base", name: "rag" }, file_filter: null, candidates: candidates || [] };
    }
    function routeGraph(status, latency, candidates, error) {
      return { status: status, latency_ms: latency, error: error || null, binding: { scope: "global", name: "rag" }, candidates: candidates || [] };
    }
    function routeNebula(status, latency, candidates, error, debug) {
      return { status: status, latency_ms: latency, error: error || null, binding: { scope: "global", space: "MedicaKG" }, debug: debug || null, candidates: candidates || [] };
    }
    function finalItem(rank, cand, route, rr, rrfRank, rrfScore, rerankRank, rerankScore) {
      return {
        rank: rank, chunk_id: cand.chunk_id, candidate_id: cand.candidate_id, content: cand.content, metadata: cand.metadata,
        source_route: route, route_ranks: { vector: rr.vector, graphrag: rr.graphrag, nebula: rr.nebula },
        rrf_rank: rrfRank, rrf_score: rrfScore, rerank_rank: rerankRank, rerank_score: rerankScore
      };
    }

    // 1) Auto 三路并行，GraphRAG 超时降级
    var v1 = vecCands(4);
    var n1 = [nebulaDoc];
    var fused1 = v1.map(function (c, i) {
      return { chunk_id: c.chunk_id, candidate_id: c.candidate_id, content: c.content, metadata: c.metadata, source_route: "vector", rrf_score: Number((1 / (60 + i + 1)).toFixed(5)), rrf_rank: i + 1, contributions: [{ route: "vector", rank: i + 1, weight: 1, score: Number((1 / (60 + i + 1)).toFixed(5)) }] };
    }).concat([{ chunk_id: "n-01", candidate_id: "c-neb-1", content: nebulaDoc.content, metadata: nebulaDoc.metadata, source_route: "nebula", rrf_score: Number((1 / 61).toFixed(5)), rrf_rank: 5, contributions: [{ route: "nebula", rank: 1, weight: 1, score: Number((1 / 61).toFixed(5)) }] }]);
    fused1.sort(function (a, b) { return b.rrf_score - a.rrf_score; }).forEach(function (f, i) { f.rrf_rank = i + 1; });
    var final1 = [
      finalItem(1, v1[0], "vector", { vector: 1, graphrag: null, nebula: null }, 1, Number((1 / 61).toFixed(5)), 1, 4.21),
      finalItem(2, v1[1], "vector", { vector: 2, graphrag: null, nebula: null }, 2, Number((1 / 62).toFixed(5)), 2, 3.87),
      finalItem(3, v1[2], "vector", { vector: 3, graphrag: null, nebula: null }, 3, Number((1 / 63).toFixed(5)), 3, 2.94),
      finalItem(4, nebulaDoc, "nebula", { vector: null, graphrag: null, nebula: 1 }, 5, Number((1 / 61).toFixed(5)), 4, 2.31)
    ];
    var run1 = {
      run_id: "r-demo-20261217-0001", kb: "rag", query: "Bahdanau Attention 如何计算？", strategy: "auto",
      created_at: t1,
      config: { routes: ["vector", "graphrag", "nebula"], weights: { vector: 1, graphrag: 1, nebula: 1 }, rrf_k: 60, top_k: 10, score_threshold: 0, rerank: true, rerank_top_n: 5, multi_query: true, route_query_by_file: false, debug: true },
      router_decision: { mode: "auto", selected: ["vector", "graphrag", "nebula"], skipped: [], reason: "混合型问题：计算细节 + 机制关系，启用三路并行召回", overridden: false },
      timings_ms: { pre_retrieval: 240, embedding: 12, vector: 180, graphrag: 400, nebula: 310, rrf: 2, rerank: 210, total: 1354 },
      expanded_queries: ["Bahdanau Attention 如何计算？", "Bahdanau Attention 如何计算？ 原理与计算步骤", "注意力机制 打分 softmax 加权求和"],
      routes: {
        vector: routeVector("ok", 180, v1),
        graphrag: routeGraph("timeout", 400, [], "timeout after 60s：GraphRAG 服务未在超时内响应"),
        nebula: routeNebula("ok", 310, n1, null, { generated_ngql: nebulaDoc.ngql, schema_excerpt: "TAG: Algorithm(name)\nEDGE: IS_A, OUTPUTS", rows: [["Bahdanau Attention", "IS_A", "Additive Attention"]] })
      },
      fused: fused1, reranked: [], final: final1, single_route_mode: false, contributing_routes: ["vector", "nebula"]
    };
    run1.reranked = final1.map(function (f) { return { chunk_id: f.chunk_id, rerank_score: f.rerank_score, rerank_score_type: "cross_encoder_logit", rerank_rank: f.rerank_rank, corpus_rank: f.rrf_rank || f.rank }; });

    // 2) Hybrid 三路全部成功
    var v2 = vecCands(4);
    var g2 = [graphDoc];
    var n2 = [Object.assign({}, nebulaDoc)];
    var fused2 = v2.map(function (c, i) {
      var sc = Number((1 / (60 + i + 1)).toFixed(5));
      return { chunk_id: c.chunk_id, candidate_id: c.candidate_id, content: c.content, metadata: c.metadata, source_route: "vector", rrf_score: sc, rrf_rank: i + 1, contributions: [{ route: "vector", rank: i + 1, weight: 1, score: sc }] };
    }).concat([
      { chunk_id: "g-01", candidate_id: "c-graph-1", content: graphDoc.content, metadata: graphDoc.metadata, source_route: "graphrag", rrf_score: Number((1 / 61).toFixed(5)), rrf_rank: 5, contributions: [{ route: "graphrag", rank: 1, weight: 1, score: Number((1 / 61).toFixed(5)) }] },
      { chunk_id: "n-01", candidate_id: "c-neb-1", content: nebulaDoc.content, metadata: nebulaDoc.metadata, source_route: "nebula", rrf_score: Number((1 / 61).toFixed(5)), rrf_rank: 6, contributions: [{ route: "nebula", rank: 1, weight: 1, score: Number((1 / 61).toFixed(5)) }] }
    ]);
    fused2.sort(function (a, b) { return b.rrf_score - a.rrf_score; }).forEach(function (f, i) { f.rrf_rank = i + 1; });
    var final2 = [
      finalItem(1, v2[0], "vector", { vector: 1, graphrag: null, nebula: null }, 1, fused2[0].rrf_score, 1, 4.21),
      finalItem(2, v2[1], "vector", { vector: 2, graphrag: null, nebula: null }, 2, fused2[1].rrf_score, 2, 3.87),
      finalItem(3, v2[2], "vector", { vector: 3, graphrag: null, nebula: null }, 3, fused2[2].rrf_score, 3, 2.94),
      finalItem(4, nebulaDoc, "nebula", { vector: null, graphrag: null, nebula: 1 }, 5, fused2[4].rrf_score, 4, 2.31),
      finalItem(5, graphDoc, "graphrag", { vector: null, graphrag: 1, nebula: null }, 6, fused2[5].rrf_score, 5, 1.75)
    ];
    var run2 = {
      run_id: "r-demo-20261217-0002", kb: "rag", query: "Attention 机制有哪些类型，Bahdanau 与 Luong 注意力有何区别？", strategy: "hybrid",
      created_at: t2,
      config: { routes: ["vector", "graphrag", "nebula"], weights: { vector: 1, graphrag: 1, nebula: 1 }, rrf_k: 60, top_k: 10, score_threshold: 0, rerank: true, rerank_top_n: 5, multi_query: true, route_query_by_file: false, debug: true },
      router_decision: { mode: "manual", selected: ["vector", "graphrag", "nebula"], skipped: [], reason: "手动 Hybrid：Vector + GraphRAG + NebulaGraph · 权重 1.0 / 1.0 / 1.0 · RRF k=60", overridden: false },
      timings_ms: { pre_retrieval: 240, embedding: 12, vector: 180, graphrag: 230, nebula: 310, rrf: 2, rerank: 210, total: 1184 },
      expanded_queries: ["Attention 机制有哪些类型，Bahdanau 与 Luong 注意力有何区别？"],
      routes: {
        vector: routeVector("ok", 180, v2),
        graphrag: routeGraph("ok", 230, g2),
        nebula: routeNebula("ok", 310, n2, null, { generated_ngql: nebulaDoc.ngql, schema_excerpt: "TAG: Algorithm(name)\nEDGE: IS_A, OUTPUTS", rows: [["Bahdanau Attention", "IS_A", "Additive Attention"]] })
      },
      fused: fused2,
      reranked: final2.map(function (f) { return { chunk_id: f.chunk_id, rerank_score: f.rerank_score, rerank_score_type: "cross_encoder_logit", rerank_rank: f.rerank_rank, corpus_rank: f.rrf_rank || f.rank }; }),
      final: final2, single_route_mode: false, contributing_routes: ["vector", "graphrag", "nebula"]
    };

    // 3) Vector 单路零命中
    var run3 = {
      run_id: "r-demo-20261217-0003", kb: "university_student_innovation", query: "量子计算在金融风控中的应用有哪些？", strategy: "vector",
      created_at: t3,
      config: { routes: ["vector"], weights: { vector: 1, graphrag: 1, nebula: 1 }, rrf_k: 60, top_k: 10, score_threshold: 0.85, rerank: true, rerank_top_n: 5, multi_query: false, route_query_by_file: true, debug: true },
      router_decision: { mode: "manual", selected: ["vector"], skipped: [{ route: "graphrag", reason: "未启用" }, { route: "nebula", reason: "未启用" }], reason: "手动策略：仅向量检索", overridden: false },
      timings_ms: { pre_retrieval: 0, embedding: 12, vector: 180, graphrag: 0, nebula: 0, rrf: 0, rerank: 0, total: 192 },
      expanded_queries: [],
      routes: {
        vector: routeVector("empty", 180, []),
        graphrag: routeGraph("disabled", 0, []),
        nebula: routeNebula("disabled", 0, [])
      },
      fused: [], reranked: [], final: [], single_route_mode: true, contributing_routes: []
    };
    return [run1, run2, run3];
  }

  function upsertRun(run) {
    if (!run) return;
    normalizeListItem(run);
    var key = runKey(run);
    if (!key) return;
    var replaced = false;
    for (var i = 0; i < O.runs.length; i += 1) {
      if (runKey(O.runs[i]) === key) {
        O.runs[i] = run;
        replaced = true;
        break;
      }
    }
    if (!replaced) {
      O.runs.unshift(run);
      O.runs.sort(function (a, b) {
        return String(b.created_at || "").localeCompare(String(a.created_at || ""));
      });
    }
  }

  async function fetchFullTrace(traceId) {
    var id = String(traceId || "").trim();
    if (!id || !store.state.api) return null;
    var api = store.state.api;
    try {
      var raw = null;
      if (typeof api.getTrace === "function") {
        raw = await api.getTrace(id);
      } else if (typeof api.getRetrievalRun === "function") {
        raw = await api.getRetrievalRun(id);
      }
      if (raw && runKey(raw)) {
        upsertRun(raw);
        return raw;
      }
    } catch (_) { /* 调用方处理 */ }
    return null;
  }

  async function refreshRuns() {
    O.localRuns = collectLocalRuns();
    O.demoRuns = store.state.demo ? buildDemoRuns() : [];
    O.runsFromServer = false;
    O.localFallback = false;
    O.runsLoadError = "";

    if (store.state.demo) {
      if (!O.localRuns.length) {
        O.runs = O.demoRuns.slice();
        O.usingDemo = true;
      } else {
        O.runs = O.localRuns.slice();
        O.usingDemo = false;
      }
      return;
    }

    O.usingDemo = false;
    var api = store.state.api;
    if (!api || (typeof api.listTraces !== "function" && typeof api.listRetrievalRuns !== "function")) {
      O.runs = O.localRuns.slice();
      O.localFallback = true;
      return;
    }

    try {
      var data;
      if (typeof api.listTraces === "function") {
        data = await api.listTraces(traceListParams());
      } else {
        data = await api.listRetrievalRuns({ kb: "", limit: 200 });
      }
      var items = data && Array.isArray(data.items) ? data.items : [];
      var map = {};
      items.forEach(function (item) {
        item = normalizeListItem(item);
        var key = runKey(item);
        if (key) map[key] = item;
      });
      O.localRuns.forEach(function (item) {
        item = normalizeListItem(item);
        var key = runKey(item);
        if (key && !map[key]) map[key] = item;
      });
      O.runs = Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) {
        return String(b.created_at || "").localeCompare(String(a.created_at || ""));
      });
      O.runsFromServer = true;
      O.retention = (data && data.retention) ? data.retention : O.retention;
    } catch (err) {
      O.runsLoadError = (err && err.message) ? String(err.message) : "读取服务端 Trace 失败";
      O.runs = O.localRuns.slice();
      O.localFallback = true;
    }
  }

  function findRun(id) {
    if (!id) return null;
    for (var i = 0; i < O.runs.length; i += 1) {
      if (runKey(O.runs[i]) === id) return O.runs[i];
    }
    if (store.state.demo) {
      for (var j = 0; j < O.demoRuns.length; j += 1) {
        if (runKey(O.demoRuns[j]) === id) return O.demoRuns[j];
      }
    }
    return null;
  }

  function runKbs() {
    var seen = {};
    var list = [];
    O.runs.forEach(function (r) {
      if (r.kb && !seen[r.kb]) { seen[r.kb] = true; list.push(r.kb); }
    });
    (store.state.kbs || []).forEach(function (k) {
      if (!seen[k]) { seen[k] = true; list.push(k); }
    });
    return list;
  }

  /* ========================================================================
     Trace 构建
     ======================================================================== */
  function statusOfRoute(st) {
    if (st === "ok") return { status: "ok", label: "ok" };
    if (st === "empty") return { status: "muted", label: "empty" };
    if (st === "failed") return { status: "err", label: "failed" };
    if (st === "timeout") return { status: "err", label: "timeout" };
    if (st === "skipped") return { status: "warn", label: "skipped" };
    return { status: "muted", label: st || "disabled" };
  }

  function buildChatTrace(run) {
    var dbg = run.debug || {};
    var timings = run.timings_ms || dbg.timings_ms || {};
    var retrievalMs = Number(timings.retrieval) || 0;
    var generateMs = Number(timings.generate) || 0;
    var totalMs = Number(timings.total) || retrievalMs + generateMs;
    var spans = {};
    var order = [];
    function add(span) {
      spans[span.id] = span;
      return span;
    }
    function makeSpan(id, parentId, name, type, status, statusLabel, startMs, durationMs, input, output, metadata, error, children) {
      return add({
        id: id, parent_id: parentId || null, name: name, type: type,
        status: status, status_label: statusLabel || status,
        start_ms: startMs || 0, duration_ms: durationMs || 0,
        input: input === undefined ? null : input,
        output: output === undefined ? null : output,
        metadata: metadata === undefined ? null : metadata,
        error: error || null,
        children: children || []
      });
    }
    var genErr = run.generate_error || null;
    var rootStatus = genErr
      ? { status: "err", label: "failed" }
      : (!String(run.result || "").trim() ? { status: "warn", label: "empty" } : { status: "ok", label: "ok" });
    var cursor = 0;
    var ret = dbg.retrieval || {};
    makeSpan(
      "retrieval", "root", "Retrieval Chain", "retrieval", "ok", "ok", cursor, retrievalMs,
      { kb: run.kb, query: run.query, topk: run.topk, score_threshold: run.score_threshold },
      {
        doc_count: ret.doc_count != null ? ret.doc_count : (run.docs || []).length,
        expanded_queries: ret.expanded_queries || [],
        route_notes: ret.route_notes || ""
      },
      { note: "Chat 使用 RetrievalChain 全链，不拆 Retrieval Lab 四路矩阵。" },
      null
    );
    cursor += retrievalMs;
    var prompt = dbg.prompt || {};
    var hasPrompt = !!prompt.augmented_user_content;
    makeSpan(
      "prompt", "root", "Prompt Assembly", "prompt",
      hasPrompt ? "ok" : "muted", hasPrompt ? "ok" : "not_captured", cursor, 0,
      { rag_template_id: prompt.rag_template_id || "rag", message_count: prompt.message_count },
      hasPrompt ? { augmented_user_content: prompt.augmented_user_content } : null,
      { note: hasPrompt ? "来自 GenerateChain.augment" : "debug 未采集" },
      null
    );
    makeSpan(
      "generation", "root", "LLM Generation", "generation",
      genErr ? "err" : "ok", genErr ? "failed" : "ok", cursor, generateMs,
      { stream: dbg.generate && dbg.generate.stream },
      {
        result_preview: truncate(run.result || "", 500),
        usage: dbg.generate && dbg.generate.usage != null ? dbg.generate.usage : null
      },
      { model: obsLlmModel(), note: "Token 来自 DeepSeek/OpenAI 兼容接口 usage；未返回时为 null，不估算" },
      genErr
    );
    var root = makeSpan(
      "root", null, "Chat Request", "request", rootStatus.status, rootStatus.label, 0, totalMs,
      { kb: run.kb, query: run.query, strategy: "chat", topk: run.topk, score_threshold: run.score_threshold },
      { doc_count: (run.docs || []).length, result_length: String(run.result || "").length },
      { trace_id: runKey(run), source: "chat", created_at: run.created_at },
      null,
      ["retrieval", "prompt", "generation"]
    );
    root.id = "root";
    spans.root = root;
    Object.keys(spans).forEach(function (sid) {
      var s = spans[sid];
      s.children = (s.children || []).map(function (child) {
        return typeof child === "string" ? spans[child] : (child && child.id ? spans[child.id] || child : child);
      }).filter(Boolean);
    });
    var flat = [];
    function walk(node, depth, parent) {
      node._depth = depth;
      node._parentName = parent ? parent.name : null;
      flat.push(node);
      node.children.forEach(function (child) { walk(child, depth + 1, node); });
    }
    walk(spans.root, 0, null);
    order = flat;
    return { root: spans.root, spans: spans, flat: order, run: run };
  }

  function buildTrace(run) {
    if (isChatTraceRun(run)) return buildChatTrace(run);
    var t = run.timings_ms || {};
    var cfg = run.config || {};
    var routes = run.routes || {};
    var decision = run.router_decision || {};
    var spans = {};
    var order = [];
    var durations = {
      pre: Number(t.pre_retrieval) || 0,
      embed: Number(t.embedding) || 0,
      vector: Number((routes.vector || {}).latency_ms) || 0,
      bm25: Number((routes.bm25 || {}).latency_ms) || 0,
      graphrag: Number((routes.graphrag || {}).latency_ms) || 0,
      nebula: Number((routes.nebula || {}).latency_ms) || 0,
      rrf: Number(t.rrf) || 0,
      rerank: Number(t.rerank) || 0
    };

    function add(span) {
      spans[span.id] = span;
      return span;
    }
    function makeSpan(id, parentId, name, type, status, statusLabel, startMs, durationMs, input, output, metadata, error, children) {
      return add({
        id: id, parent_id: parentId || null, name: name, type: type,
        status: status, status_label: statusLabel || status,
        start_ms: startMs || 0, duration_ms: durationMs || 0,
        input: input === undefined ? null : input,
        output: output === undefined ? null : output,
        metadata: metadata === undefined ? null : metadata,
        error: error || null,
        children: children || []
      });
    }

    var failures = failedRoutes(run);
    var final = run.final || [];
    var rootStatus = failures.length
      ? (final.length ? { status: "warn", label: "degraded" } : { status: "err", label: "failed" })
      : (!final.length ? { status: "warn", label: "empty" } : { status: "ok", label: "ok" });
    var rootDuration = totalOf(run);

    var cursor = 0;
    var preStart = cursor;
    var preChildren = [];
    var decisionSummary = decision.mode === "auto"
      ? "Auto → " + (decision.selected || []).map(routeLabel).join(" + ")
      : strategyLabel(run.strategy) + " → " + ((cfg.routes || decision.selected || []).map(routeLabel).join(" + ") || "无");
    preChildren.push(makeSpan(
      "decision", "pre", "Route Decision · " + decisionSummary, "decision", "ok", "ok", preStart, 0,
      { query: run.query, strategy: run.strategy },
      decision,
      { note: "路由决策与原因来自 Run 的 router_decision 字段" },
      null
    ));
    var mqSpan = makeSpan(
      "multi-query", "pre", "Multi-Query Expansion", "pre",
      cfg.multi_query ? "ok" : "muted", cfg.multi_query ? "ok" : "skipped", preStart, 0,
      { enabled: !!cfg.multi_query },
      { expanded_queries: run.expanded_queries || [] },
      { note: cfg.multi_query ? "扩展查询的耗时并入 Pre Retrieval" : "未开启 Multi-Query 扩展" },
      null
    );
    preChildren.push(mqSpan);
    makeSpan(
      "pre", "root", "Pre Retrieval", "stage", "ok", "ok", preStart, durations.pre,
      { query: run.query, kb: run.kb, strategy: run.strategy, multi_query: !!cfg.multi_query, route_query_by_file: !!cfg.route_query_by_file },
      { router_decision: decision, expanded_queries: run.expanded_queries || [] },
      { note: "包含 Query 扩展与路由决策" },
      null, preChildren
    );
    cursor += durations.pre;

    // Query Embedding
    var vecStatus = routeStatus(run, "vector");
    var embedSkipped = vecStatus === "disabled" || vecStatus === "skipped";
    makeSpan(
      "embedding", "root", "Query Embedding", "embedding",
      embedSkipped ? "muted" : "ok", embedSkipped ? "skipped" : "ok", cursor, embedSkipped ? 0 : durations.embed,
      { query: run.query },
      { embedding: obsEmbedMeta(), note: embedSkipped ? "Vector 路线未启用，未执行 Embedding" : "模型信息来自 GET /api/chat/config 与 retrieval/config" },
      obsEmbedMeta(),
      null
    );
    if (!embedSkipped) cursor += durations.embed;

    // 三路检索（并行）
    var routesStart = cursor;
    var maxRouteDur = 0;
    ROUTE_ORDER.forEach(function (rt) {
      var r = routes[rt] || { status: "disabled", latency_ms: 0, candidates: [], binding: {} };
      var stMap = statusOfRoute(r.status);
      var dur = (r.status === "disabled" || r.status === "skipped") ? 0 : (Number(r.latency_ms) || 0);
      maxRouteDur = Math.max(maxRouteDur, dur);
      var cands = r.candidates || [];
      var children = [];
      if (rt === "nebula" && r.debug && r.debug.generated_ngql) {
        children.push(makeSpan(
          "nebula-ngql", "nebula", "Generated nGQL", "debug", "ok", "ok", routesStart, 0,
          { instruction: "LLM 生成 nGQL 查询全局 space MedicaKG" },
          { generated_ngql: r.debug.generated_ngql, schema_excerpt: r.debug.schema_excerpt, rows: r.debug.rows || [] },
          { binding: { scope: "global", space: "MedicaKG" } },
          null
        ));
      }
      cands.forEach(function (c, idx) {
        var cid = c.chunk_id != null ? c.chunk_id : c.candidate_id;
        var isVec = rt === "vector";
        var isBm25 = rt === "bm25";
        var label = "Candidate " + pad2(c.rank || idx + 1) + (
          isVec && c.score != null ? " · IP " + Number(c.score).toFixed(2)
            : isBm25 && c.score != null ? " · BM25 " + Number(c.score).toFixed(2)
              : " · 图谱上下文（无分数）"
        );
        children.push(makeSpan(
          rt + "-c-" + (c.rank || idx + 1), rt, label, "candidate", "ok", "ok", routesStart, 0,
          null,
          { chunk_id: cid, rank: c.rank || idx + 1, score: c.score == null ? null : c.score, score_type: c.score_type || "none", content: c.content, metadata: c.metadata || {} },
          { source: rt, file_or_scope: (isVec || isBm25) ? ((c.metadata && c.metadata.filename) || "—") : "图谱上下文" },
          null
        ));
      });
      var routeInput = (rt === "vector" || rt === "bm25")
        ? { kb: r.binding && r.binding.name || run.kb, top_k: cfg.top_k, score_threshold: rt === "vector" ? cfg.score_threshold : null, file_filter: r.file_filter || null }
        : { binding: r.binding || null };
      var routeOutput = {
        status: r.status,
        candidates_count: cands.length,
        candidates: cands.map(function (c) {
          return { chunk_id: c.chunk_id != null ? c.chunk_id : c.candidate_id, rank: c.rank, score: c.score == null ? null : c.score, score_type: c.score_type || "none", filename: c.metadata && c.metadata.filename, page: c.metadata && c.metadata.page, content_preview: truncate(c.content || "", 160) };
        })
      };
      var routeMeta = {
        route: rt,
        binding: r.binding || null,
        binding_note: (rt === "vector" || rt === "bm25") ? "按知识库隔离（Milvus collection = 知识库名）" : "全局绑定，不按知识库隔离",
        score_note: rt === "vector" ? "IP 相似度（归一化向量内积 ≈ 余弦）" : rt === "bm25" ? "BM25 词项匹配分，不与 Vector IP 比较" : "图谱上下文无相似度分数",
        debug_enabled: !!cfg.debug
      };
      makeSpan(
        rt, "root", routeLabel(rt) + " Retrieval", "retrieval", stMap.status, stMap.label,
        routesStart, dur, routeInput, routeOutput, routeMeta, r.error || null, children
      );
    });
    cursor += maxRouteDur;

    // RRF Fusion
    var fused = run.fused || [];
    var rrfApplied = !run.single_route_mode;
    var rrfStatus = !rrfApplied ? { status: "muted", label: "not_applied" } : (fused.length ? { status: "ok", label: "ok" } : { status: "warn", label: "empty" });
    makeSpan(
      "rrf", "root", "RRF Fusion", "fusion", rrfStatus.status, rrfStatus.label, cursor, rrfApplied ? durations.rrf : 0,
      { routes: run.contributing_routes || [], weights: cfg.weights || {}, rrf_k: cfg.rrf_k, single_route_mode: !!run.single_route_mode },
      { fused_count: fused.length, top: fused.slice(0, 6).map(function (f) { return { chunk_id: f.chunk_id || f.candidate_id, rrf_rank: f.rrf_rank, rrf_score: f.rrf_score, contributions: f.contributions || [] }; }) },
      { note: rrfApplied ? "贡献分 = weight / (rrf_k + rank)；RRF 是名次融合分，非相似度" : "单路线不进行 RRF 融合，按原始顺序去重" },
      null
    );
    if (rrfApplied) cursor += durations.rrf;

    // Reranker
    var rerankApplied = !!cfg.rerank;
    var rerankStatus = !rerankApplied ? { status: "muted", label: "skipped" } : (final.length ? { status: "ok", label: "ok" } : { status: "warn", label: "empty" });
    makeSpan(
      "rerank", "root", "Reranker", "rerank", rerankStatus.status, rerankStatus.label, cursor, rerankApplied ? durations.rerank : 0,
      { rerank: rerankApplied, top_n: cfg.rerank_top_n, corpus_count: fused.length },
      { reranked_count: (run.reranked || []).length, final_top: final.slice(0, 6).map(function (f) { return { chunk_id: f.chunk_id || f.candidate_id, final_rank: f.rank, rerank_score: f.rerank_score, rrf_score: f.rrf_score }; }) },
      { model: obsRerankModel(), score_type: "cross_encoder_logit", note: "cross-encoder logit，未归一化、可能为负；重排 Top-N 之外的候选不会进入 final" },
      null
    );
    if (rerankApplied) cursor += durations.rerank;

    // 生成阶段（Retrieval Lab Run 不包含）
    makeSpan(
      "prompt", "root", "Prompt Assembly", "prompt", "muted", "not_captured", cursor, 0,
      null, null,
      { note: "Retrieval Lab Run 仅包含检索链路；Prompt 拼装由 Chat debug trace（P1-9）提供，当前未接入。" },
      null
    );
    makeSpan(
      "generation", "root", "LLM Generation", "generation", "muted", "not_captured", cursor, 0,
      null, null,
      { note: "Retrieval Lab Run 不含生成阶段；Chat Trace 在 generation Span 中展示 usage（DeepSeek stream include_usage）。" },
      null
    );

    var root = makeSpan(
      "root", null, "RAG Request", "request", rootStatus.status, rootStatus.label, 0, rootDuration,
      { kb: run.kb, query: run.query, strategy: run.strategy, config: cfg },
      {
        status: rootStatus.label,
        total_candidates: ROUTE_ORDER.reduce(function (sum, rt) { return sum + routeCandidateCount(routes[rt]); }, 0),
        fused_count: fused.length,
        final_count: final.length,
        failures: failures.map(function (rt) { return { route: rt, status: routeStatus(run, rt), error: (routes[rt] || {}).error || null }; })
      },
      { run_id: run.run_id, kb: run.kb, strategy: run.strategy, created_at: run.created_at, routes: ROUTE_ORDER.map(function (rt) { return { route: rt, status: routeStatus(run, rt) }; }) },
      null,
      ["pre", "embedding", "vector", "bm25", "graphrag", "nebula", "rrf", "rerank", "prompt", "generation"]
    );
    root.id = "root";
    spans.root = root;

    // 保证 children 引用的是 spans 里最终对象
    Object.keys(spans).forEach(function (id) {
      var s = spans[id];
      s.children = (s.children || []).map(function (child) {
        return typeof child === "string" ? spans[child] : (child && child.id ? spans[child.id] || child : child);
      }).filter(Boolean);
    });

    var flat = [];
    function walk(node, depth, parent) {
      node._depth = depth;
      node._parentName = parent ? parent.name : null;
      flat.push(node);
      node.children.forEach(function (child) { walk(child, depth + 1, node); });
    }
    walk(spans.root, 0, null);
    order = flat;

    return { root: spans.root, spans: spans, flat: order, run: run };
  }

  function defaultCollapsed(trace, selectedId) {
    var collapsed = { vector: true, bm25: true, graphrag: true, nebula: true };
    if (!trace) return collapsed;
    var current = trace.spans[selectedId];
    while (current) {
      if (current.parent_id) delete collapsed[current.parent_id];
      current = trace.spans[current.parent_id];
    }
    // 选中候选 Span 时展开其所属路线
    if (selectedId && selectedId.indexOf("-c-") > 0) delete collapsed[selectedId.split("-c-")[0]];
    return collapsed;
  }

  /* ========================================================================
     诊断（确定性规则，不调用 LLM）
     ======================================================================== */
  function buildDiagnostics(run) {
    var list = [];
    var failures = failedRoutes(run);
    var routes = run.routes || {};
    var final = run.final || [];
    if (failures.length) {
      var names = failures.map(function (rt) {
        var r = routes[rt] || {};
        return routeLabel(rt) + (r.status === "timeout" ? " 超时" : " 失败");
      }).join("、");
      if (final.length) {
        list.push({ tone: "warn", title: "部分路线降级", text: names + "；其余可用路线的结果仍被使用，失败原因保留在对应 Span 的 Error 中。" });
      } else {
        list.push({ tone: "err", title: "检索失败", text: names + "，且没有其余可用路线返回结果。" });
      }
    }
    var enabledRoutes = ROUTE_ORDER.filter(function (rt) {
      var st = routeStatus(run, rt);
      return st !== "disabled" && st !== "skipped";
    });
    var candidateCount = enabledRoutes.reduce(function (sum, rt) {
      return sum + routeCandidateCount(routes[rt]);
    }, 0);
    if (enabledRoutes.length && candidateCount === 0 && !failures.length) {
      list.push({ tone: "warn", title: "疑似召回问题", text: "所有已启用路线均未返回候选（零召回）。可检查知识库是否为空、阈值是否过高或重新索引。" });
    } else if (!final.length && !failures.length) {
      list.push({ tone: "warn", title: "无最终结果", text: "检索已返回候选，但没有结果进入最终列表（可能被过滤或重排阶段截断）。" });
    }
    if (run.config && run.config.rerank && (run.fused || []).length && final.length) {
      var fusedTop = run.fused[0].chunk_id || run.fused[0].candidate_id;
      var finalTop = final[0].chunk_id || final[0].candidate_id;
      if (fusedTop !== finalTop) {
        list.push({ tone: "info", title: "排序阶段显著改变了顺序", text: "Top-1 从 RRF 的 " + fusedTop + " 变为最终结果的 " + finalTop + "（Reranker 重排）。" });
      }
    }
    if (run.config && !run.config.debug) {
      list.push({ tone: "info", title: "Debug 详情未开启", text: "本次运行 debug=false，nGQL、Schema 摘要等调试产物未返回。" });
    }
    return list;
  }

  /* ========================================================================
     列表页渲染
     ======================================================================== */
  function statusBadge(info) {
    return '<span class="badge-status ' + info.cls + '"><span class="dot"></span>' + esc(info.label) + "</span>";
  }

  function sourceNoteHtml() {
    var parts = [];
    if (O.usingDemo) {
      parts.push("演示模式：内置示例 Run 或本地 Retrieval Lab 缓存");
    } else if (O.runsFromServer && !O.localFallback) {
      parts.push("数据来源：服务端 Trace（GET /api/traces，含 Retrieval Run 与 Chat）");
    } else if (O.localFallback) {
      parts.push("数据来源：本地 Trace 缓存（服务端不可用或为空时）");
      if (O.runsLoadError) parts.push(O.runsLoadError);
    } else {
      parts.push("数据来源：本地 Retrieval Lab 运行（浏览器 localStorage）");
    }
    if (O.retention && O.retention.retrieval_per_kb != null) {
      parts.push(
        "保留策略：检索每库最多 " + O.retention.retrieval_per_kb + " 条 · Chat 全局 " +
        (O.retention.chat_global != null ? O.retention.chat_global : "—") + " 条（非审计日志）"
      );
    }
    parts.push("Chat Token 仅在 LLM 返回 usage 时展示，检索 Trace 列为 —");
    return '<div class="obs-source-note">' + parts.map(esc).join(" · ") + "。</div>";
  }

  function tabsHtml(active) {
    return '<div class="tabs obs-tabs" role="tablist" aria-label="Observability 视图">' +
      TRACE_TABS.map(function (t) {
        return '<button type="button" role="tab" aria-selected="' + (active === t[0] ? "true" : "false") + '" class="tab' + (active === t[0] ? " active" : "") + '" data-obs-tab="' + t[0] + '">' +
          esc(t[1]) + "</button>";
      }).join("") + "</div>";
  }

  function filterRuns() {
    var f = O.filters;
    var q = f.q.trim().toLowerCase();
    var now = Date.now();
    var rangeMs = f.range === "1h" ? 3600000 : f.range === "24h" ? 86400000 : f.range === "7d" ? 7 * 86400000 : 0;
    return O.runs.filter(function (run) {
      if (f.kb !== "all" && run.kb !== f.kb) return false;
      if (f.strategy !== "all" && run.strategy !== f.strategy) return false;
      var st = runStatusInfo(run).key;
      if (f.status !== "all" && st !== f.status) return false;
      if (q) {
        var hay = ((run.query || "") + " " + (run.run_id || "") + " " + (run.kb || "")).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      if (rangeMs) {
        var t = parseTime(run.created_at);
        if (!t || now - t.getTime() > rangeMs) return false;
      }
      return true;
    });
  }

  function traceListHtml() {
    var list = filterRuns();
    if (!O.runs.length) {
      return '<div class="rl-state-card">' + ui.emptyState({
        icon: "activity",
        title: "暂无本地 Trace 记录",
        desc: "在 Retrieval Lab 运行检索后会写入服务端 Run 存储；也可在演示模式查看示例 Trace。",
        actionsHtml: '<button type="button" class="btn btn-sm btn-primary" data-obs-action="go-retrieval">前往 Retrieval Lab</button>'
      }) + "</div>";
    }
    if (!list.length) {
      return '<div class="rl-state-card">' + ui.emptyState({
        icon: "search",
        title: "没有匹配的 Trace",
        desc: "调整筛选条件或时间范围后重试。",
        actionsHtml: '<button type="button" class="btn btn-sm" data-obs-action="clear-trace-filters">清除筛选</button>'
      }) + "</div>";
    }
    var rows = list.map(function (run) {
      var info = runStatusInfo(run);
      var routes = ROUTE_ORDER.filter(function (rt) { return routeStatus(run, rt) !== "disabled"; });
      var routePills = routes.map(function (rt) {
        var st = routeStatus(run, rt);
        var tone = st === "ok" ? "ok" : (st === "failed" || st === "timeout") ? "err" : (st === "skipped" ? "warn" : "muted");
        return '<span class="obs-route-pill" title="' + esc(routeLabel(rt) + " · " + st) + '">' +
          '<span class="obs-route-dot ' + tone + '"></span>' + esc(routeLabel(rt)) + "</span>";
      }).join("");
      return '<tr class="result-row obs-row" data-trace-id="' + esc(run.run_id) + '" tabindex="0">' +
        '<td class="mono obs-time" title="' + esc(run.created_at || "") + '">' + esc(shortTime(run.created_at)) + "</td>" +
        '<td><div class="result-content obs-query" title="' + esc(run.query || "") + '">' + esc(run.query || "（无查询）") + "</div></td>" +
        '<td class="mono obs-kb">' + esc(run.kb || "—") + "</td>" +
        '<td><div class="obs-strategy-cell"><span class="rl-strategy-tag">' + esc(strategyLabel(run.strategy)) + "</span>" + routePills + "</div></td>" +
        '<td class="num mono">' + fmtMs(totalOf(run)) + "</td>" +
        "<td>" + statusBadge(info) + "</td>" +
        '<td class="obs-token" title="Token 来自 Chat Trace 落库的 usage；未采集时为 —">' + esc(fmtTokenUsage(run.token_usage)) + "</td>" +
        '<td class="mono"><span class="obs-trace-link">' + esc(run.run_id) + "</span></td>" +
      "</tr>";
    }).join("");
    return sourceNoteHtml() + '<div class="rl-table"><table class="results-table obs-table" aria-label="Request Traces">' +
      "<thead><tr><th>时间</th><th>Query</th><th>KB</th><th>策略 / 路线</th><th class=\"num\">总耗时</th><th>状态</th><th>Token</th><th>Trace ID</th></tr></thead>" +
      "<tbody>" + rows + "</tbody></table></div>" +
      '<p class="kb-docs-note">共 ' + list.length + " / " + O.runs.length + ' 条 Trace。点击任意行查看 Trace Tree 与 Span Inspector（只读回放，不重新执行检索或 LLM）。</p>';
  }

  function percentile(values, p) {
    if (!values.length) return null;
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var idx = (sorted.length - 1) * p;
    var lo = Math.floor(idx);
    var hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }

  function latencyHtml() {
    if (!O.runs.length) {
      return '<div class="rl-state-card">' + ui.emptyState({
        icon: "activity",
        title: "暂无本地延迟数据",
        desc: "在 Retrieval Lab 运行检索后，这里会基于本地 Trace 汇总延迟分位数与 Token 接入状态。",
        actionsHtml: '<button type="button" class="btn btn-sm btn-primary" data-obs-action="go-retrieval">前往 Retrieval Lab</button>'
      }) + "</div>";
    }
    var runs = O.runs;
    var serverM = (O.metrics && O.runsFromServer && !O.localFallback && !store.state.demo) ? O.metrics : null;
    var totals = runs.map(totalOf).filter(function (v) { return v > 0; });
    var degraded = 0, failed = 0, candidateSum = 0, finalSum = 0;
    runs.forEach(function (run) {
      var failures = failedRoutes(run);
      if (failures.length) {
        if ((run.final || []).length) degraded += 1; else failed += 1;
      }
      ROUTE_ORDER.forEach(function (rt) {
        candidateSum += routeCandidateCount((run.routes || {})[rt]);
      });
      finalSum += (run.final || []).length;
    });
    var n = runs.length;
    var p50 = percentile(totals, 0.5);
    var p95 = percentile(totals, 0.95);
    var tokenTok = serverM && serverM.token;
    var tokenCardVal = "—";
    var tokenCardSub = "仅 Chat Trace";
    var tokenMuted = true;
    if (tokenTok && tokenTok.sample_count > 0 && tokenTok.avg_total_tokens != null) {
      tokenCardVal = String(Math.round(Number(tokenTok.avg_total_tokens)));
      tokenCardSub = "平均 total_tokens · n=" + tokenTok.sample_count;
      tokenMuted = false;
    }
    var cards;
    if (serverM) {
      cards = [
        { label: "请求数", value: String(serverM.request_count != null ? serverM.request_count : n), sub: "服务端 GET /api/traces/metrics" },
        { label: "延迟 P50", value: fmtMs(serverM.latency_p50_ms != null ? serverM.latency_p50_ms : p50), sub: "总耗时" },
        { label: "延迟 P95", value: fmtMs(serverM.latency_p95_ms != null ? serverM.latency_p95_ms : p95), sub: "总耗时" },
        { label: "平均候选数", value: serverM.avg_candidates != null ? Number(serverM.avg_candidates).toFixed(1) : (n ? (candidateSum / n).toFixed(1) : "—"), sub: "检索 Trace" },
        { label: "平均最终结果", value: serverM.avg_final_count != null ? Number(serverM.avg_final_count).toFixed(1) : (n ? (finalSum / n).toFixed(1) : "—"), sub: "重排后 top-N" },
        { label: "降级率", value: fmtPct(serverM.degraded_rate != null ? serverM.degraded_rate : (n ? degraded / n : null)), sub: "部分路线失败/超时" },
        { label: "失败率", value: fmtPct(serverM.failed_rate != null ? serverM.failed_rate : (n ? failed / n : null)), sub: "含 Chat 生成失败" },
        { label: "Token 用量", value: tokenCardVal, sub: tokenCardSub, muted: tokenMuted }
      ];
    } else {
      cards = [
        { label: "请求数", value: String(n), sub: "本地 Trace" },
        { label: "延迟 P50", value: fmtMs(p50), sub: "总耗时" },
        { label: "延迟 P95", value: fmtMs(p95), sub: "总耗时" },
        { label: "平均候选数", value: n ? (candidateSum / n).toFixed(1) : "—", sub: "全部已启用路线" },
        { label: "平均最终结果", value: n ? (finalSum / n).toFixed(1) : "—", sub: "重排后 top-N" },
        { label: "降级率", value: n ? fmtPct(degraded / n) : "—", sub: "部分路线失败/超时" },
        { label: "失败率", value: n ? fmtPct(failed / n) : "—", sub: "无结果且路线失败" },
        { label: "Token 用量", value: tokenCardVal, sub: tokenMuted ? "未采集" : tokenCardSub, muted: tokenMuted }
      ];
    }
    var cardsHtml = cards.map(function (c) {
      return '<div class="obs-metric-card' + (c.muted ? " muted" : "") + '">' +
        '<span class="obs-metric-label">' + esc(c.label) + (c.muted ? ' <span class="hint-dot" title="Chat 流式需 DeepSeek/OpenAI include_usage；未返回时不估算。">?</span>' : "") + "</span>" +
        '<span class="obs-metric-value">' + esc(c.value) + "</span>" +
        '<span class="obs-metric-sub">' + esc(c.sub) + "</span></div>";
    }).join("");

    var stageRows;
    if (serverM && Array.isArray(serverM.stage_stats) && serverM.stage_stats.length) {
      stageRows = serverM.stage_stats.map(function (row) {
        return {
          label: row.label || row.key,
          vals: { length: row.sample || 0 },
          p50: row.p50_ms,
          p95: row.p95_ms,
          avg: row.avg_ms
        };
      });
    } else {
      stageRows = STAGE_LABELS.map(function (s) {
        var key = s[0];
        var vals = [];
        runs.forEach(function (run) {
          var v;
          if (key === "total") v = totalOf(run);
          else v = Number((run.timings_ms || {})[key]);
          if (isFinite(v) && v > 0) vals.push(v);
        });
        var avg = vals.length ? vals.reduce(function (a, b) { return a + b; }, 0) / vals.length : null;
        return { label: s[1], vals: vals, p50: percentile(vals, 0.5), p95: percentile(vals, 0.95), avg: avg };
      });
    }
    var maxAvg = Math.max.apply(null, stageRows.map(function (r) { return r.avg || 0; }).concat([1]));
    var stageTable = stageRows.map(function (r) {
      var w = r.avg != null ? Math.max(2, Math.round((r.avg / maxAvg) * 100)) : 0;
      return "<tr><td>" + esc(r.label) + '</td><td class="num mono">' + r.vals.length + '</td>' +
        '<td class="num mono">' + fmtMs(r.p50) + '</td><td class="num mono">' + fmtMs(r.p95) + '</td>' +
        '<td class="num mono">' + fmtMs(r.avg) + "</td>" +
        '<td class="obs-bar-cell">' + (r.avg != null ? '<span class="obs-inline-bar" title="平均 ' + esc(fmtMs(r.avg)) + '"><span style="width:' + w + '%"></span></span>' : '<span class="muted">—</span>') + "</td></tr>";
    }).join("");

    var recent = [];
    if (serverM && Array.isArray(serverM.recent_totals) && serverM.recent_totals.length) {
      recent = serverM.recent_totals.slice();
    } else {
      recent = runs.slice(0, 12).slice().reverse().map(function (run) {
        return { created_at: run.created_at, query: run.query, total_ms: totalOf(run) };
      });
    }
    var maxTotal = Math.max.apply(null, recent.map(function (row) { return Number(row.total_ms) || 0; }).concat([1]));
    var bars = recent.map(function (row) {
      var ms = Number(row.total_ms) || 0;
      var h = Math.max(ms > 0 ? 3 : 0, Math.round((ms / maxTotal) * 100));
      return '<div class="obs-bar-col" title="' + esc((row.created_at || "") + " · " + (row.query || "") + " · " + fmtMs(ms)) + '">' +
        '<div class="obs-bar-track"><span class="obs-bar-fill" style="height:' + h + '%"></span></div>' +
        '<span class="obs-bar-x">' + esc(shortClock(row.created_at)) + "</span></div>";
    }).join("");
    var trendTable = recent.map(function (row) {
      var ms = Number(row.total_ms) || 0;
      return "<tr><td class=\"mono\">" + esc(row.created_at || "—") + "</td><td>" + esc(truncate(row.query || "", 42)) + "</td><td class=\"num mono\">" + fmtMs(ms) + "</td></tr>";
    }).join("");

    return sourceNoteHtml() +
      '<div class="obs-metric-grid">' + cardsHtml + "</div>" +
      '<div class="obs-section">' +
        '<div class="rl-section-head"><span class="rl-section-title">最近请求总耗时趋势</span><span class="muted small">最多显示最近 12 条 · 单序列，单位 ms</span></div>' +
        '<div class="card obs-trend-card">' +
          '<div class="obs-trend" role="img" aria-label="最近请求总耗时趋势柱状图">' + bars + "</div>" +
          '<details class="obs-table-view"><summary>查看数据表</summary><div class="rl-table" style="margin-top:8px"><table class="results-table obs-table"><thead><tr><th>时间</th><th>Query</th><th class="num">总耗时</th></tr></thead><tbody>' + trendTable + "</tbody></table></div></details>" +
        "</div>" +
      "</div>" +
      '<div class="obs-section">' +
        '<div class="rl-section-head"><span class="rl-section-title">分阶段延迟</span><span class="muted small">仅统计耗时 &gt; 0 的执行记录（未启用/跳过的路线不计入）</span></div>' +
        '<div class="rl-table"><table class="results-table obs-table"><thead><tr><th>阶段</th><th class="num">样本</th><th class="num">P50</th><th class="num">P95</th><th class="num">平均</th><th>分布（平均）</th></tr></thead><tbody>' + stageTable + "</tbody></table></div>" +
      "</div>" +
      '<div class="obs-section">' +
        '<div class="card obs-token-card">' +
          '<div class="obs-token-head"><span class="rl-section-title">Token 用量</span>' +
          (tokenTok && tokenTok.sample_count > 0
            ? '<span class="badge-status ok"><span class="dot"></span>已采集（Chat）</span>'
            : '<span class="badge-status muted"><span class="dot"></span>暂无样本</span>') +
          "</div>" +
          '<p class="note top" style="margin-top:6px">' + esc(
            (tokenTok && tokenTok.note)
              ? tokenTok.note
              : "默认 LLM 为 DeepSeek（stream_options.include_usage）。检索 Trace 无 Token；未返回 usage 时为 null，不估算。"
          ) + "</p>" +
          (tokenTok && tokenTok.sample_count > 0
            ? '<p class="mono small">平均 total=' + esc(String(Math.round(Number(tokenTok.avg_total_tokens || 0)))) +
              " · P50=" + esc(tokenTok.p50_total_tokens != null ? String(Math.round(tokenTok.p50_total_tokens)) : "—") +
              " · 样本 n=" + esc(String(tokenTok.sample_count)) + "</p>"
            : "") +
        "</div>" +
      "</div>";
  }

  function buildLogs() {
    var logs = [];
    O.runs.forEach(function (run) {
      if (isChatTraceRun(run)) return;
      ROUTE_ORDER.forEach(function (rt) {
        var r = (run.routes || {})[rt];
        if (!r || r.status === "disabled") return;
        logs.push({
          run_id: run.run_id, created_at: run.created_at, kb: run.kb, strategy: run.strategy,
          query: run.query, route: rt, status: r.status, latency_ms: r.latency_ms,
          candidates: routeCandidateCount(r),
          error: r.error || "",
          summary: r.error ? r.error : (r.status === "empty" ? "无候选/无命中" : (r.status === "skipped" ? "已跳过" : "—"))
        });
      });
    });
    logs.sort(function (a, b) {
      return String(b.created_at || "").localeCompare(String(a.created_at || "")) ||
        ROUTE_ORDER.indexOf(a.route) - ROUTE_ORDER.indexOf(b.route);
    });
    return logs;
  }

  function filterLogs(logs) {
    var f = O.logFilters;
    var q = "";
    return logs.filter(function (log) {
      if (f.kb !== "all" && log.kb !== f.kb) return false;
      if (f.route !== "all" && log.route !== f.route) return false;
      if (f.status !== "all" && log.status !== f.status) return false;
      return true;
    });
  }

  function logsHtml() {
    var logs = (O.serverLogs && O.runsFromServer && !O.localFallback) ? O.serverLogs.slice() : buildLogs();
    if (!O.runs.length) {
      return '<div class="rl-state-card">' + ui.emptyState({
        icon: "layers",
        title: "暂无检索日志",
        desc: "在 Retrieval Lab 运行检索后，这里会按路线维度列出每次调用的状态、耗时、候选数与错误摘要。",
        actionsHtml: '<button type="button" class="btn btn-sm btn-primary" data-obs-action="go-retrieval">前往 Retrieval Lab</button>'
      }) + "</div>";
    }
    var filtered = filterLogs(logs);
    if (!filtered.length) {
      return sourceNoteHtml() + '<div class="rl-state-card">' + ui.emptyState({
        icon: "search",
        title: "没有匹配的检索日志",
        desc: "调整知识库 / 路线 / 状态筛选后重试。"
      }) + "</div>";
    }
    function statusTone(st) {
      if (st === "ok") return "ok";
      if (st === "failed" || st === "timeout") return "err";
      if (st === "skipped") return "warn";
      return "muted";
    }
    var rows = filtered.map(function (log) {
      var span = log.route;
      return '<tr class="result-row obs-row" data-log-run="' + esc(log.run_id) + '" data-log-route="' + esc(span) + '" tabindex="0">' +
        '<td class="mono obs-time" title="' + esc(log.created_at || "") + '">' + esc(shortTime(log.created_at)) + "</td>" +
        '<td class="mono obs-kb">' + esc(log.kb || "—") + "</td>" +
        '<td><span class="rl-strategy-tag">' + esc(strategyLabel(log.strategy)) + "</span></td>" +
        '<td><span class="obs-route-pill">' + routeDot(log.route) + esc(routeLabel(log.route)) + "</span></td>" +
        '<td><span class="badge-status ' + statusTone(log.status) + '"><span class="dot"></span>' + esc(log.status) + "</span></td>" +
        '<td class="num mono">' + ((log.status === "skipped") ? "—" : fmtMs(log.latency_ms)) + "</td>" +
        '<td class="num mono">' + log.candidates + "</td>" +
        '<td><span class="obs-error-summary ' + (log.error ? "err" : "") + '" title="' + esc(log.summary) + '">' + esc(truncate(log.summary, 52)) + "</span></td>" +
        '<td class="mono"><span class="obs-trace-link">查看 Trace</span></td>' +
      "</tr>";
    }).join("");
    return sourceNoteHtml() +
      '<div class="rl-table"><table class="results-table obs-table" aria-label="Retrieval Logs">' +
      "<thead><tr><th>时间</th><th>KB</th><th>策略</th><th>路线</th><th>状态</th><th class=\"num\">耗时</th><th class=\"num\">候选</th><th>错误摘要</th><th>Trace</th></tr></thead>" +
      "<tbody>" + rows + "</tbody></table></div>" +
      '<p class="kb-docs-note">按路线维度的本地调用日志（共 ' + filtered.length + " 条）。点击行跳转到对应 Trace Detail 并定位到该路线 Span。</p>";
  }

  function classifyError(route) {
    var err = String(route.error || "");
    if (route.status === "timeout" || /timeout|超时/i.test(err)) return "请求超时";
    if (/connection|refused|connect|无法连接|unavailable|unreachable/i.test(err)) return "服务不可达";
    if (err) return "执行失败";
    return route.status === "timeout" ? "请求超时" : "执行失败";
  }

  function buildErrorGroups() {
    var groups = {};
    var zeroRecall = [];
    O.runs.forEach(function (run) {
      if (isChatTraceRun(run)) {
        if (run.status === "failed" || run.generate_error) {
          var chatKey = "chat|生成失败";
          if (!groups[chatKey]) {
            groups[chatKey] = {
              stage: "生成", route: "chat", type: "执行失败", count: 0,
              latest: "", sampleRun: runKey(run), sampleQuery: run.query || "", error: run.generate_error || ""
            };
          }
          groups[chatKey].count += 1;
          if (String(run.created_at || "") >= String(groups[chatKey].latest || "")) {
            groups[chatKey].latest = run.created_at || "";
            groups[chatKey].sampleRun = runKey(run);
            groups[chatKey].sampleQuery = run.query || "";
            groups[chatKey].error = run.generate_error || "";
          }
        }
        return;
      }
      var failures = failedRoutes(run);
      ROUTE_ORDER.forEach(function (rt) {
        var r = (run.routes || {})[rt];
        if (!r) return;
        if (r.status === "failed" || r.status === "timeout") {
          var type = classifyError(r);
          var key = rt + "|" + type;
          if (!groups[key]) {
            groups[key] = { stage: "检索", route: rt, type: type, count: 0, latest: "", sampleRun: run.run_id, sampleQuery: run.query || "", error: r.error || "" };
          }
          groups[key].count += 1;
          if (String(run.created_at || "") >= String(groups[key].latest || "")) {
            groups[key].latest = run.created_at || "";
            groups[key].sampleRun = run.run_id;
            groups[key].sampleQuery = run.query || "";
            groups[key].error = r.error || "";
          }
        }
      });
      var enabled = ROUTE_ORDER.filter(function (rt) {
        var st = routeStatus(run, rt);
        return st === "ok" || st === "empty";
      });
      var candidateCount = enabled.reduce(function (sum, rt) {
        return sum + routeCandidateCount((run.routes || {})[rt]);
      }, 0);
      if (enabled.length && candidateCount === 0 && !failures.length) {
        zeroRecall.push(run);
      }
    });
    var list = Object.keys(groups).map(function (k) { return groups[k]; });
    list.sort(function (a, b) { return b.count - a.count || String(b.latest).localeCompare(String(a.latest)); });
    if (zeroRecall.length) {
      zeroRecall.sort(function (a, b) { return String(b.created_at || "").localeCompare(String(a.created_at || "")); });
      list.push({
        stage: "检索", route: "all", type: "零召回（非错误）", count: zeroRecall.length,
        latest: zeroRecall[0].created_at || "", sampleRun: zeroRecall[0].run_id,
        sampleQuery: zeroRecall[0].query || "", error: "", zero: true
      });
    }
    return list;
  }

  function errorsHtml() {
    if (!O.runs.length) {
      return '<div class="rl-state-card">' + ui.emptyState({
        icon: "alert",
        title: "暂无错误分析数据",
        desc: "本地 Trace 中还没有可聚合的运行记录。完成检索后，这里会按路线与错误类型聚合失败、超时与零召回。",
        actionsHtml: '<button type="button" class="btn btn-sm btn-primary" data-obs-action="go-retrieval">前往 Retrieval Lab</button>'
      }) + "</div>";
    }
    var groups;
    if (O.serverErrors && O.runsFromServer && !O.localFallback) {
      groups = O.serverErrors.map(function (g) {
        return {
          stage: g.stage,
          route: g.route,
          type: g.type,
          count: g.count,
          latest: g.latest,
          sampleRun: g.sample_trace_id || g.sampleRun,
          sampleQuery: g.sample_query || g.sampleQuery,
          error: g.error || "",
          zero: !!g.zero
        };
      });
    } else {
      groups = buildErrorGroups();
    }
    if (!groups.length) {
      return sourceNoteHtml() + '<div class="rl-state-card">' + ui.emptyState({
        icon: "check",
        title: "暂无错误记录",
        desc: "当前 Trace 中未发现路线失败、超时或零召回。"
      }) + "</div>";
    }
    var totalErrors = groups.filter(function (g) { return !g.zero; }).reduce(function (s, g) { return s + g.count; }, 0);
    var zeroRuns = groups.filter(function (g) { return g.zero; }).reduce(function (s, g) { return s + g.count; }, 0);
    var rows = groups.map(function (g) {
      var tone = g.zero ? "muted" : "err";
      var spanParam = g.route === "all" ? "root" : (g.route === "chat" ? "generation" : g.route);
      return "<tr>" +
        "<td>" + esc(g.stage) + "</td>" +
        '<td><span class="obs-route-pill">' + (g.route === "all" ? "全部" : (g.route === "chat" ? "Chat" : routeDot(g.route) + esc(routeLabel(g.route)))) + "</span></td>" +
        "<td>" + (g.zero ? '<span class="badge-status muted"><span class="dot"></span>' + esc(g.type) + "</span>" : esc(g.type)) + "</td>" +
        '<td class="num mono">' + g.count + "</td>" +
        '<td class="mono obs-time">' + esc(g.latest || "—") + "</td>" +
        '<td><div class="obs-error-sample"><span title="' + esc(g.error || g.sampleQuery) + '">' + esc(truncate(g.error || g.sampleQuery || "—", 40)) + "</span>" +
          '<button type="button" class="btn-link" data-trace-id="' + esc(g.sampleRun) + '" data-trace-span="' + esc(spanParam) + '">查看 Trace</button></div></td>' +
      "</tr>";
    }).join("");
    return sourceNoteHtml() +
      '<div class="obs-metric-grid obs-metric-grid-sm">' +
        '<div class="obs-metric-card"><span class="obs-metric-label">失败 / 超时次数</span><span class="obs-metric-value">' + totalErrors + '</span><span class="obs-metric-sub">按路线调用统计</span></div>' +
        '<div class="obs-metric-card"><span class="obs-metric-label">零召回次数</span><span class="obs-metric-value">' + zeroRuns + '</span><span class="obs-metric-sub">路线成功但无候选</span></div>' +
        '<div class="obs-metric-card"><span class="obs-metric-label">聚合分组</span><span class="obs-metric-value">' + groups.length + '</span><span class="obs-metric-sub">按路线 × 类型（含零召回）</span></div>' +
      "</div>" +
      '<div class="rl-table"><table class="results-table obs-table" aria-label="Error Analysis"><thead><tr><th>阶段</th><th>路线</th><th>错误类型</th><th class="num">次数</th><th>最近时间</th><th>样例</th></tr></thead><tbody>' + rows + "</tbody></table></div>" +
      '<p class="kb-docs-note">错误分析基于本地 Trace 的路线状态做确定性聚合，不调用 LLM。生成阶段错误（LLM 调用失败等）需 Chat debug trace 接入后纳入；当前仅覆盖检索阶段。</p>';
  }

  function toolbarFor(tab) {
    if (tab === "traces") {
      var f = O.filters;
      var kbOpts = '<option value="all">全部知识库</option>' + runKbs().map(function (kb) {
        return '<option value="' + esc(kb) + '"' + (f.kb === kb ? " selected" : "") + ">" + esc(kb) + "</option>";
      }).join("");
      var stOpts = [["all", "全部状态"], ["ok", "正常"], ["degraded", "降级"], ["failed", "失败"], ["empty", "零命中"]].map(function (o) {
        return '<option value="' + o[0] + '"' + (f.status === o[0] ? " selected" : "") + ">" + o[1] + "</option>";
      }).join("");
      var rangeOpts = [["all", "全部时间"], ["1h", "最近 1 小时"], ["24h", "最近 24 小时"], ["7d", "最近 7 天"]].map(function (o) {
        return '<option value="' + o[0] + '"' + (f.range === o[0] ? " selected" : "") + ">" + o[1] + "</option>";
      }).join("");
      var stratOpts = [["all", "全部策略"], ["auto", "Auto"], ["vector", "Vector"], ["bm25", "BM25"], ["graphrag", "GraphRAG"], ["nebula", "NebulaGraph"], ["hybrid", "Hybrid"], ["chat", "Chat"]].map(function (o) {
        return '<option value="' + o[0] + '"' + (f.strategy === o[0] ? " selected" : "") + ">" + o[1] + "</option>";
      }).join("");
      return '<div class="toolbar obs-toolbar">' +
        '<div class="search-wrap">' + icon("search", 14) + '<input id="obsSearch" type="search" class="input" placeholder="搜索 Query / Trace ID…" value="' + esc(f.q) + '" aria-label="搜索 Trace"></div>' +
        '<select id="obsFilterKb" class="select filter-select wide" aria-label="按知识库筛选">' + kbOpts + "</select>" +
        '<select id="obsFilterStrategy" class="select filter-select" aria-label="按策略筛选">' + stratOpts + "</select>" +
        '<select id="obsFilterStatus" class="select filter-select" aria-label="按状态筛选">' + stOpts + "</select>" +
        '<select id="obsFilterRange" class="select filter-select" aria-label="按时间范围筛选">' + rangeOpts + "</select>" +
      "</div>";
    }
    if (tab === "logs") {
      var lf = O.logFilters;
      var kbOpts2 = '<option value="all">全部知识库</option>' + runKbs().map(function (kb) {
        return '<option value="' + esc(kb) + '"' + (lf.kb === kb ? " selected" : "") + ">" + esc(kb) + "</option>";
      }).join("");
      var routeOpts = [["all", "全部路线"], ["vector", "Vector"], ["bm25", "BM25"], ["graphrag", "GraphRAG"], ["nebula", "NebulaGraph"]].map(function (o) {
        return '<option value="' + o[0] + '"' + (lf.route === o[0] ? " selected" : "") + ">" + o[1] + "</option>";
      }).join("");
      var statOpts = [["all", "全部状态"], ["ok", "ok"], ["empty", "empty"], ["failed", "failed"], ["timeout", "timeout"], ["skipped", "skipped"]].map(function (o) {
        return '<option value="' + o[0] + '"' + (lf.status === o[0] ? " selected" : "") + ">" + o[1] + "</option>";
      }).join("");
      return '<div class="toolbar obs-toolbar">' +
        '<select id="obsLogKb" class="select filter-select wide" aria-label="按知识库筛选">' + kbOpts2 + "</select>" +
        '<select id="obsLogRoute" class="select filter-select" aria-label="按路线筛选">' + routeOpts + "</select>" +
        '<select id="obsLogStatus" class="select filter-select" aria-label="按状态筛选">' + statOpts + "</select>" +
        '<span class="spacer"></span><button type="button" class="btn btn-sm" data-obs-action="refresh-runs">' + icon("refresh", 13) + "刷新</button>" +
      "</div>";
    }
    return "";
  }

  function renderBody(tab) {
    var body = document.getElementById("obsBody");
    if (!body) return;
    var api = store.state.api;
    if (tab === "latency") {
      if (!store.state.demo && !O.localFallback && api && typeof api.getTraceMetrics === "function") {
        body.innerHTML = '<div class="muted" style="padding:12px">加载指标…</div>';
        O.metrics = null;
        api.getTraceMetrics(traceMetricsParams()).then(function (data) {
          O.metrics = data || null;
          if (data && data.retention) O.retention = data.retention;
          body.innerHTML = latencyHtml();
        }).catch(function () {
          O.metrics = null;
          body.innerHTML = latencyHtml();
        });
        return;
      }
      O.metrics = null;
      body.innerHTML = latencyHtml();
      return;
    }
    if (tab === "logs" && !store.state.demo && !O.localFallback && api && typeof api.getTraceLogs === "function") {
      body.innerHTML = '<div class="muted" style="padding:12px">加载检索日志…</div>';
      var lf = O.logFilters;
      api.getTraceLogs({
        kb: lf.kb === "all" ? "" : lf.kb,
        range: O.filters.range,
        route: lf.route,
        logStatus: lf.status
      }).then(function (data) {
        O.serverLogs = data && Array.isArray(data.items) ? data.items : null;
        if (data && data.retention) O.retention = data.retention;
        body.innerHTML = logsHtml();
      }).catch(function () {
        O.serverLogs = null;
        body.innerHTML = logsHtml();
      });
      return;
    }
    O.serverLogs = null;
    if (tab === "errors" && !store.state.demo && !O.localFallback && api && typeof api.getTraceErrors === "function") {
      body.innerHTML = '<div class="muted" style="padding:12px">加载错误聚合…</div>';
      api.getTraceErrors(traceMetricsParams()).then(function (data) {
        O.serverErrors = data && Array.isArray(data.items) ? data.items : null;
        body.innerHTML = errorsHtml();
      }).catch(function () {
        O.serverErrors = null;
        body.innerHTML = errorsHtml();
      });
      return;
    }
    O.serverErrors = null;
    if (tab === "logs") body.innerHTML = logsHtml();
    else if (tab === "errors") body.innerHTML = errorsHtml();
    else body.innerHTML = traceListHtml();
  }

  function renderListPage(tab) {
    tab = ["traces", "latency", "logs", "errors"].indexOf(tab) !== -1 ? tab : "traces";
    O.tab = tab;
    pageEl.innerHTML =
      '<div class="page-head">' +
        "<div>" +
          '<h1 class="page-title">Observability</h1>' +
          '<p class="page-desc">运行监控 · 回放 Retrieval Run Trace、查看延迟分位数、检索日志与错误聚合。</p>' +
        "</div>" +
        '<div class="page-actions">' +
          '<button type="button" class="btn btn-sm" data-obs-action="refresh-runs">' + icon("refresh", 13) + "刷新数据</button>" +
          '<button type="button" class="btn btn-sm btn-primary" data-obs-action="go-retrieval">' + icon("retrieval", 13) + "前往 Retrieval Lab</button>" +
        "</div>" +
      "</div>" +
      tabsHtml(tab) +
      '<div class="obs-toolbar-wrap">' + toolbarFor(tab) + "</div>" +
      '<div id="obsBody" class="obs-body"></div>';
    renderBody(tab);
  }

  /* ========================================================================
     Trace Detail
     ======================================================================== */
  function spanStatusMeta(span) {
    if (span.status === "ok") return { cls: "ok", label: "ok" };
    if (span.status === "warn") return { cls: "warn", label: span.status_label || "warn" };
    if (span.status === "err") return { cls: "err", label: span.status_label || "failed" };
    return { cls: "muted", label: span.status_label || "skipped" };
  }

  function traceRowsHtml(trace) {
    var rows = [];
    trace.flat.forEach(function (span) {
      if (span.parent_id) {
        var p = trace.spans[span.parent_id];
        while (p) {
          if (O.collapsed[p.id]) return;
          p = p.parent_id ? trace.spans[p.parent_id] : null;
        }
      }
      var hasChildren = span.children && span.children.length;
      var collapsed = !!O.collapsed[span.id];
      var sm = spanStatusMeta(span);
      var selected = O.selectedSpanId === span.id;
      rows.push(
        '<div class="trace-row' + (selected ? " selected" : "") + (span.status === "err" ? " failed" : "") + '" data-trace-span-select="' + esc(span.id) + '" role="button" tabindex="0" aria-pressed="' + (selected ? "true" : "false") + '" style="padding-left:' + (8 + span._depth * 14) + 'px">' +
          (hasChildren
            ? '<button type="button" class="trace-twisty' + (collapsed ? " collapsed" : "") + '" data-trace-toggle="' + esc(span.id) + '" aria-label="' + (collapsed ? "展开" : "收起") + '">' + icon("chevronRight", 11) + "</button>"
            : '<span class="trace-twisty placeholder" aria-hidden="true"></span>') +
          '<span class="trace-dot ' + sm.cls + '" title="' + esc(sm.label) + '"></span>' +
          '<span class="trace-name">' + esc(span.name) + "</span>" +
          '<span class="trace-flag ' + sm.cls + '">' + esc(sm.label) + "</span>" +
          '<span class="trace-dur mono">' + (span.duration_ms > 0 ? fmtMs(span.duration_ms) : "—") + "</span>" +
        "</div>"
      );
    });
    return rows.join("");
  }

  function jsonBlockHtml(value, field, emptyText) {
    if (value === null || value === undefined) return '<div class="note">' + esc(emptyText || "无数据") + "</div>";
    var text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
    return '<div class="obs-json-head"><button type="button" class="copy-code" data-copy-span-field="' + field + '">复制 JSON</button></div>' +
      '<pre class="code">' + esc(text) + "</pre>";
  }

  function spanInspectorHtml(trace, span) {
    if (!span) return '<div class="rl-state-card">' + ui.emptyState({ icon: "activity", title: "选择一个 Span", desc: "在左侧 Trace Tree 中点击节点查看 Input / Output / Metadata / Error。" }) + "</div>";
    var sm = spanStatusMeta(span);
    return '<div class="span-inspector-head">' +
        '<div class="span-inspector-kicker">SPAN · ' + esc(span.type) + ' · <span class="mono">' + esc(span.id) + "</span></div>" +
        '<h3 class="span-inspector-title">' + esc(span.name) + "</h3>" +
        '<div class="span-inspector-meta"><span class="badge-status ' + sm.cls + '"><span class="dot"></span>' + esc(sm.label) + "</span>" +
          '<span class="mono">' + fmtMs(span.duration_ms) + '</span><span class="mono muted">start +' + fmtMs(span.start_ms) + "</span></div>" +
      "</div>" +
      '<div class="obs-section first">' +
        '<div class="insp-label">Overview</div>' +
        '<div class="meta-grid">' +
          '<div class="mg-item"><span class="mg-label">类型</span><span class="mg-value mono">' + esc(span.type) + "</span></div>" +
          '<div class="mg-item"><span class="mg-label">状态</span><span class="mg-value">' + esc(sm.label) + "</span></div>" +
          '<div class="mg-item"><span class="mg-label">耗时</span><span class="mg-value mono">' + fmtMs(span.duration_ms) + "</span></div>" +
          '<div class="mg-item"><span class="mg-label">开始偏移</span><span class="mg-value mono">+' + fmtMs(span.start_ms) + "</span></div>" +
          '<div class="mg-item"><span class="mg-label">父节点</span><span class="mg-value">' + esc(span._parentName || "—") + "</span></div>" +
          '<div class="mg-item"><span class="mg-label">Span ID</span><span class="mg-value mono">' + esc(span.id) + "</span></div>" +
        "</div>" +
      "</div>" +
      (span.error ? '<div class="obs-section"><div class="insp-label">Error <button type="button" class="copy-code" data-copy-span-field="error">复制错误</button></div>' +
        '<div class="insp-error"><div class="ie-title">' + icon("alert", 13) + esc(sm.label) + "</div><div>" + esc(span.error) + "</div></div></div>" : "") +
      '<div class="obs-section"><div class="insp-label">Input</div>' + jsonBlockHtml(span.input, "input", "该 Span 没有 Input") + "</div>" +
      '<div class="obs-section"><div class="insp-label">Output</div>' + jsonBlockHtml(span.output, "output", "该 Span 没有 Output") + "</div>" +
      '<div class="obs-section"><div class="insp-label">Metadata / Note</div>' + jsonBlockHtml(span.metadata, "metadata", "无 Metadata") + "</div>";
  }

  function diagnosticsHtml(run) {
    var list = buildDiagnostics(run);
    if (!list.length) {
      return '<div class="obs-diag-line ok">' + icon("check", 13) + "<span>确定性诊断：未发现路线失败、零召回或明显的排序突变。</span></div>";
    }
    return list.map(function (d) {
      var cls = d.tone === "err" ? "err" : (d.tone === "warn" ? "warn" : "");
      var ic = d.tone === "info" ? "info" : "alert";
      return '<div class="alert-line ' + cls + '">' + icon(ic, 14) + "<span><b>" + esc(d.title) + "</b>：" + esc(d.text) + "</span></div>";
    }).join("");
  }

  function rerunParams(run) {
    var cfg = run.config || {};
    var params = {
      kb: run.kb,
      query: run.query,
      strategy: run.strategy,
      top_k: cfg.top_k != null ? cfg.top_k : 10,
      score_threshold: cfg.score_threshold != null ? cfg.score_threshold : 0,
      rerank: cfg.rerank ? "1" : "0",
      rerank_top_n: cfg.rerank_top_n != null ? cfg.rerank_top_n : 5,
      rrf_k: cfg.rrf_k != null ? cfg.rrf_k : 60,
      multi_query: cfg.multi_query ? "1" : "0",
      route_query_by_file: cfg.route_query_by_file ? "1" : "0",
      debug: cfg.debug === false ? "0" : "1"
    };
    if (run.strategy === "hybrid") {
      params.routes = (cfg.routes || []).join(",");
      params.weights = ROUTE_ORDER.map(function (rt) {
        return cfg.weights && cfg.weights[rt] != null ? cfg.weights[rt] : 1;
      }).join(",");
    }
    return params;
  }

  function renderTraceDetail(run, spanParam, resetState) {
    var trace = buildTrace(run);
    O.trace = trace;
    O.traceRun = run;
    if (resetState) {
      O.selectedSpanId = spanParam && trace.spans[spanParam] ? spanParam : "root";
      O.collapsed = defaultCollapsed(trace, O.selectedSpanId);
    } else {
      if (spanParam && trace.spans[spanParam]) O.selectedSpanId = spanParam;
      if (!trace.spans[O.selectedSpanId]) O.selectedSpanId = "root";
      if (!O.collapsed) O.collapsed = defaultCollapsed(trace, O.selectedSpanId);
    }
    var info = runStatusInfo(run);
    var span = trace.spans[O.selectedSpanId];
    pageEl.innerHTML =
      '<div class="trace-detail-head">' +
        '<button type="button" class="btn btn-sm btn-ghost obs-back" data-obs-action="back-traces">' + icon("arrowLeft", 14) + "返回 Request Traces</button>" +
        '<div class="trace-detail-title-row">' +
          '<h1 class="page-title">Trace Detail <span class="muted small mono">#' + esc(run.run_id) + "</span></h1>" +
          '<div class="run-actions">' +
            '<button type="button" class="btn btn-sm btn-primary" data-obs-action="rerun-trace"' +
              (isChatTraceRun(run) ? ' disabled title="Chat Trace 请在 Chat Playground 重试"' : "") + ">" +
              icon("retrieval", 13) + "在 Retrieval Lab 中重跑</button>" +
            '<button type="button" class="btn btn-sm" data-obs-action="copy-trace-config">' + icon("copy", 13) + "复制配置</button>" +
            '<button type="button" class="btn btn-sm" data-obs-action="add-eval-dataset"' +
              (store.state.demo ? ' disabled title="演示模式不可用"' : "") + ">加入评估数据集</button>" +
          "</div>" +
        "</div>" +
        '<div class="run-meta">' +
          statusBadge(info) +
          '<span class="rl-strategy-tag">' + esc(strategyLabel(run.strategy)) + "</span>" +
          '<span>KB <span class="mono">' + esc(run.kb || "—") + "</span></span>" +
          '<span class="mono">' + esc(run.created_at || "—") + "</span>" +
          '<span>总耗时 <span class="mono" style="color:var(--text-secondary)">' + fmtMs(totalOf(run)) + "</span></span>" +
          '<span class="badge-status muted" title="' + esc(O.usingDemo ? "演示或本地缓存" : (O.runsFromServer && !O.localFallback ? "服务端 Run 回放" : "本地缓存回放")) + '"><span class="dot"></span>' +
            esc(O.usingDemo ? "演示 Trace" : (O.runsFromServer && !O.localFallback ? "服务端 Trace" : "本地 Trace")) + "</span>" +
        "</div>" +
        '<div class="trace-detail-query">' + esc(run.query || "") + "</div>" +
        diagnosticsHtml(run) +
        '<p class="kb-docs-note">数据来源：只读回放已落库的 Run，不重新调用检索或 LLM。点击 Span 查看右侧 Input / Output / Metadata / Error。</p>' +
      "</div>" +
      '<div class="trace-layout">' +
        '<section class="card trace-tree-card" aria-label="Trace Tree">' +
          '<div class="rl-section-head"><span class="rl-section-title">Trace Tree</span><span class="muted small">' + trace.flat.length + " spans</span></div>" +
          '<div class="trace-tree" role="tree">' + traceRowsHtml(trace) + "</div>" +
        "</section>" +
        '<section class="card span-inspector-card" aria-label="Span Inspector">' + spanInspectorHtml(trace, span) + "</section>" +
      "</div>";
  }

  /* ========================================================================
     事件
     ======================================================================== */
  function navigateTrace(id, span) {
    if (!id) return;
    var hash = "#/traces/" + encodeURIComponent(id) + (span ? "?span=" + encodeURIComponent(span) : "");
    router.navigate(hash);
  }

  async function openAddEvalDatasetDialog() {
    if (store.state.demo) {
      ui.toast("演示模式不可用；请使用真实模式将 Trace 加入评估数据集。", "warn");
      return;
    }
    if (!O.traceRun) return;
    var api = store.state.api;
    if (!api || typeof api.addEvalFromTrace !== "function") {
      ui.toast("评估数据集接口未接入", "err");
      return;
    }
    var run = O.traceRun;
    var traceId = run.run_id || run.trace_id || O.traceId;
    var list = [];
    try {
      if (typeof api.listEvalDatasets === "function") {
        list = await api.listEvalDatasets({ kb: run.kb || "" });
      }
    } catch (_) {
      list = [];
    }
    var opts = list.map(function (d) {
      return '<option value="' + esc(d.id) + '">' + esc(d.name) + "（" + (d.item_count != null ? d.item_count : "?") + " 条）</option>";
    }).join("");
    var body = document.createElement("div");
    body.innerHTML =
      '<p class="note">写入服务端评估数据集。检索命中会填入 <code>relevant_chunks</code> 作初值，请在 Evaluation 中补充标注。</p>' +
      '<div class="field"><label class="field-label" for="obsEvalDs">目标数据集</label>' +
      '<select id="obsEvalDs" class="select"><option value="">新建数据集</option>' + opts + "</select></div>" +
      '<div class="field" style="margin-top:10px"><label class="field-label" for="obsEvalDsName">新数据集名称</label>' +
      '<input id="obsEvalDsName" class="input" type="text" value="Trace 导入 · ' + esc(String(traceId).slice(0, 28)) + '"></div>' +
      '<div class="field-error" id="obsEvalErr" role="alert" hidden></div>';
    ui.openDialog({
      title: "加入评估数据集",
      sub: "Query · " + truncate(String(run.query || ""), 80),
      size: "md",
      body: body,
      actions: [
        { label: "取消", onClick: function (close) { close("cancel"); return false; } },
        {
          label: "加入", tone: "primary",
          onClick: function (close) {
            var errEl = body.querySelector("#obsEvalErr");
            var dsId = body.querySelector("#obsEvalDs").value;
            var dsName = body.querySelector("#obsEvalDsName").value.trim();
            var payload = { trace_id: traceId };
            if (dsId) payload.dataset_id = dsId;
            else if (dsName) payload.dataset_name = dsName;
            else {
              errEl.textContent = "请选择数据集或填写新数据集名称";
              errEl.hidden = false;
              return false;
            }
            api.addEvalFromTrace(payload).then(function (res) {
              try {
                util.storage.set("ragStudio.eval.useServerDatasets", true);
              } catch (_) { /* ignore */ }
              close("ok");
              var ds = res && res.dataset ? res.dataset : null;
              ui.toast("已加入评估数据集" + (ds && ds.name ? "「" + ds.name + "」" : ""), "ok");
              router.go("evaluation", { tab: "datasets" });
            }, function (err) {
              errEl.textContent = (err && err.message) || "导入失败";
              errEl.hidden = false;
            });
            return false;
          }
        }
      ],
      initialFocus: "#obsEvalDs"
    });
  }

  function onClick(event) {
    var actionEl = event.target.closest("[data-obs-action]");
    if (actionEl) {
      var action = actionEl.getAttribute("data-obs-action");
      if (action === "go-retrieval") { router.go("retrieval", {}); return; }
      if (action === "refresh-runs") {
        refreshRuns().then(function () {
          if (O.traceId) renderTraceDetailCurrent();
          else renderListPage(O.tab);
          ui.toast(O.runsFromServer && !O.localFallback ? "已同步服务端 Trace" : "已刷新 Trace 数据", "ok");
        });
        return;
      }
      if (action === "clear-trace-filters") {
        O.filters = { kb: "all", strategy: "all", status: "all", range: "all", q: "" };
        renderListPage("traces");
        return;
      }
      if (action === "back-traces") { router.navigate("#/traces?tab=traces"); return; }
      if (action === "rerun-trace") {
        if (!O.traceRun) return;
        router.go("retrieval", rerunParams(O.traceRun));
        return;
      }
      if (action === "copy-trace-config") {
        if (!O.traceRun) return;
        var run = O.traceRun;
        ui.copyWithToast(JSON.stringify({ run_id: run.run_id, kb: run.kb, query: run.query, strategy: run.strategy, config: run.config }, null, 2), "配置已复制");
        return;
      }
      if (action === "add-eval-dataset") {
        openAddEvalDatasetDialog();
        return;
      }
    }
    var tabBtn = event.target.closest("[data-obs-tab]");
    if (tabBtn) {
      router.replace("traces", { tab: tabBtn.getAttribute("data-obs-tab") });
      return;
    }
    var toggle = event.target.closest("[data-trace-toggle]");
    if (toggle) {
      event.stopPropagation();
      var tid = toggle.getAttribute("data-trace-toggle");
      O.collapsed[tid] = !O.collapsed[tid];
      renderTraceDetailCurrent();
      return;
    }
    var spanRow = event.target.closest("[data-trace-span-select]");
    if (spanRow) {
      O.selectedSpanId = spanRow.getAttribute("data-trace-span-select");
      renderTraceDetailCurrent();
      return;
    }
    var copyField = event.target.closest("[data-copy-span-field]");
    if (copyField) {
      if (!O.traceRun) return;
      var trace = buildTrace(O.traceRun);
      var sp = trace.spans[O.selectedSpanId];
      if (!sp) return;
      var field = copyField.getAttribute("data-copy-span-field");
      var val = field === "error" ? sp.error : sp[field];
      var text = val == null ? "" : (typeof val === "string" ? val : JSON.stringify(val, null, 2));
      ui.copyWithToast(text, field === "error" ? "错误信息已复制" : "已复制 " + field);
      return;
    }
    var traceRow = event.target.closest("[data-trace-id]");
    if (traceRow) {
      navigateTrace(traceRow.getAttribute("data-trace-id"), traceRow.getAttribute("data-trace-span") || "");
      return;
    }
    var logRow = event.target.closest("tr[data-log-run]");
    if (logRow) {
      navigateTrace(logRow.getAttribute("data-log-run"), logRow.getAttribute("data-log-route") || "");
      return;
    }
  }

  function renderTraceDetailCurrent() {
    if (!O.traceRun) return;
    var traceId = O.traceRun.run_id;
    renderTraceDetail(O.traceRun, null, false);
    O.traceId = traceId;
  }

  function onChange(event) {
    var t = event.target;
    if (t.id === "obsFilterKb") { O.filters.kb = t.value; renderBody("traces"); return; }
    if (t.id === "obsFilterStrategy") { O.filters.strategy = t.value; renderBody("traces"); return; }
    if (t.id === "obsFilterStatus") { O.filters.status = t.value; renderBody("traces"); return; }
    if (t.id === "obsFilterRange") { O.filters.range = t.value; renderBody("traces"); return; }
    if (t.id === "obsLogKb") { O.logFilters.kb = t.value; renderBody("logs"); return; }
    if (t.id === "obsLogRoute") { O.logFilters.route = t.value; renderBody("logs"); return; }
    if (t.id === "obsLogStatus") { O.logFilters.status = t.value; renderBody("logs"); return; }
  }

  function onInput(event) {
    if (event.target.id === "obsSearch") {
      O.filters.q = event.target.value;
      renderBody("traces");
      // 保持输入焦点（renderBody 只替换表格区域，不替换输入框）
    }
  }

  function onKeydown(event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    var t = event.target;
    if (!t || !t.closest) return;
    if (t.closest("button")) return;
    var row = t.closest("tr[data-trace-id], tr[data-log-run], [data-trace-span-select]");
    if (!row) return;
    event.preventDefault();
    row.click();
  }

  function init() {
    pageEl = document.getElementById("page-observability");
    if (!pageEl) return;
    pageEl.addEventListener("click", onClick);
    pageEl.addEventListener("change", onChange);
    pageEl.addEventListener("input", onInput);
    pageEl.addEventListener("keydown", onKeydown);
  }

  async function show(route) {
    if (!pageEl) return;
    route = route || { params: {} };
    O.route = route;
    await loadObsModels();
    await refreshRuns();
    var id = route.params && route.params.id ? String(route.params.id) : "";
    O.traceId = id;
    if (id) {
      var run = findRun(id);
      if (run && isSummaryRun(run)) {
        var full = await fetchFullTrace(id);
        if (full) run = full;
      } else if (!run) {
        run = await fetchFullTrace(id);
      }
      if (!run) {
        pageEl.innerHTML = '<div class="rl-state-card" style="margin-top:20px">' + ui.emptyState({
          icon: "alert",
          title: "未找到该 Trace",
          desc: "Trace #" + id + " 不在当前列表中，且服务端未返回该 Run（可能已过期或未落库）。",
          actionsHtml: '<button type="button" class="btn btn-sm" data-obs-action="back-traces">返回 Request Traces</button>'
        }) + "</div>";
        return;
      }
      var spanParam = route.params && route.params.span ? String(route.params.span) : "";
      renderTraceDetail(run, spanParam, true);
      return;
    }
    var tab = route.params && route.params.tab ? String(route.params.tab) : "traces";
    renderListPage(tab);
  }

  RS.observabilityPage = {
    init: init,
    show: show
  };
})(typeof window !== "undefined" ? window : globalThis);
