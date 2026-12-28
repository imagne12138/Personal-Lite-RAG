/* RAG Studio · Retrieval Lab（检索实验室）
   前端按设计文档 §6/§7 调用 GET /api/retrieval/config 与 POST /api/retrieval/run；
   演示模式下由 mock-api.js 提供同名同结构的模拟实现。 */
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
  var DEFAULT_LABELS = { vector: "Vector", bm25: "BM25", graphrag: "GraphRAG", nebula: "NebulaGraph" };
  var STRATEGY_LABELS = { auto: "Auto", hybrid: "Hybrid" };
  var STRATEGIES = ["auto", "vector", "bm25", "graphrag", "nebula", "hybrid"];

  var SCORE_TIPS = {
    vector: "向量相似度：内积（IP），向量已归一化 ≈ 余弦相似度；仅 Vector 路线有。",
    bm25: "BM25 词项匹配分，未归一化，可大于 1；量纲与 Vector IP、RRF、Rerank logit 不同，不可直接比较。",
    rrf: "RRF 融合分 = weight / (rrf_k + rank)，基于名次而非相似度；量纲与 Vector IP、BM25、Rerank logit 不同，不可直接比较。",
    rerank: "Rerank 分数：交叉编码器 logit，未归一化，可能为负数。",
    none: "图谱上下文（GraphRAG / NebulaGraph）没有相似度分数，仅参与融合排名。"
  };

  var pageEl = null;
  var R = {
    config: null,
    configLoading: false,
    configError: "",
    routeDefs: {},
    routeList: [],
    sampleQueries: [],
    pendingRoute: null,
    form: null,
    run: null,
    running: false,
    runError: "",
    runToken: 0,
    tab: "final",
    rawRoute: "vector",
    expandedRoutes: {},
    timingsOpen: false,
    history: [],
    activeRunId: "",
    inspectorCid: "",
    contextFile: "",
    urlSyncTimer: null
  };

  /* ========================================================================
     工具 / 配置派生
     ======================================================================== */
  function routeLabel(rt) {
    var def = R.routeDefs[rt];
    if (def && def.name) return String(def.name);
    return DEFAULT_LABELS[rt] || rt;
  }
  function strategyLabel(s) {
    if (s === "auto" || s === "hybrid") return STRATEGY_LABELS[s];
    return routeLabel(s);
  }
  function globalGraphKb() {
    return (R.config && R.config.graphrag && R.config.graphrag.default_knowledge_base) || "rag";
  }
  function nebulaSpace() {
    return (R.config && R.config.nebula && R.config.nebula.space) || "MedicaKG";
  }
  function embeddingName() {
    return (R.config && R.config.models && R.config.models.embedding && R.config.models.embedding.name) || "bge-large-zh";
  }
  function embeddingDims() {
    return (R.config && R.config.models && R.config.models.embedding && R.config.models.embedding.dimensions) || 1024;
  }
  function rerankName() {
    return (R.config && R.config.models && R.config.models.rerank && R.config.models.rerank.name) || "bge-reranker-large";
  }
  function scoreTip(kind) {
    var base = SCORE_TIPS[kind] || "";
    if (kind === "vector") return "向量相似度（" + embeddingName() + " · " + embeddingDims() + " 维，IP，归一化 ≈ 余弦）。仅 Vector 路线有。";
    if (kind === "bm25") return "BM25 词项匹配分（未归一化，可大于 1）。仅 BM25 路线有，不可与 Vector IP / RRF / Rerank 直接比较。";
    if (kind === "rerank") return "Rerank 分数（" + rerankName() + " 交叉编码器 logit，未归一化，可能为负数）。";
    if (kind === "rrf") return "RRF 融合分 = weight / (rrf_k + rank)，基于名次而非相似度；不可与 Vector IP / BM25 / Rerank logit 直接比较。";
    return base;
  }
  function strategyHint(s) {
    if (s === "auto") return "默认仅 Vector。GraphRAG、NebulaGraph 与 BM25 可在 Hybrid 中勾选；运行后展示决策理由。";
    if (s === "vector") return "仅向量检索：按知识库隔离的 " + ((R.config && R.config.routes && findRouteDef("vector") && findRouteDef("vector").description) || "向量检索") + "。";
    if (s === "bm25") return "仅 BM25 词项检索：按知识库隔离，分数为 BM25，不受 Vector 相似度阈值裁剪。";
    if (s === "graphrag") return "仅 GraphRAG 全局图谱检索：全局默认知识库 " + globalGraphKb() + "，返回 1 个上下文 Document，无相似度分数。";
    if (s === "nebula") return "仅 NebulaGraph 图谱查询：全局 space " + nebulaSpace() + "，由 LLM 生成 nGQL 查询，无相似度分数。";
    if (s === "hybrid") return "自选多路召回并按权重做加权 RRF 融合，再进入 Rerank；BM25 为可选项，权重 0 表示不参与融合。";
    return "";
  }
  function findRouteDef(rt) {
    for (var i = 0; i < R.routeList.length; i += 1) {
      if (R.routeList[i] && R.routeList[i].id === rt) return R.routeList[i];
    }
    return null;
  }
  function defaultBinding(rt, kb) {
    if (rt === "vector" || rt === "bm25") return { scope: "knowledge_base", name: kb || "" };
    if (rt === "graphrag") return { scope: "global", name: globalGraphKb() };
    return { scope: "global", space: nebulaSpace() };
  }
  function bindingText(rt, run) {
    var route = run && run.routes && run.routes[rt];
    var b = (route && route.binding) || defaultBinding(rt, run && run.kb);
    if (rt === "vector" || rt === "bm25") return "知识库 · " + ((b && b.name) || (run && run.kb) || "—");
    if (rt === "graphrag") return "全局 · " + ((b && b.name) || globalGraphKb());
    return "全局 · " + ((b && b.space) || nebulaSpace());
  }
  function nowStr() {
    var d = new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " +
      pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
  }
  function fmtTimeShort(value) {
    if (!value) return "";
    var parts = String(value).split(" ");
    return parts.length > 1 ? parts[1] : String(value);
  }
  function fmtNum(v, d) {
    return v == null || isNaN(Number(v)) ? "—" : Number(v).toFixed(d);
  }
  function fmtRRF(v) {
    return v == null ? "—" : Number(v).toFixed(4);
  }
  function fmtRerank(v) {
    return v == null ? "—" : (Number(v) >= 0 ? "+" : "") + Number(v).toFixed(2);
  }
  function fmtMs(ms) {
    if (ms == null || isNaN(Number(ms))) return "—";
    ms = Number(ms);
    return ms >= 1000 ? (ms / 1000).toFixed(2) + "s" : Math.round(ms) + "ms";
  }
  function truncate(s, n) {
    s = String(s == null ? "" : s);
    return s.length > n ? s.slice(0, n) + "…" : s;
  }

  /* ========================================================================
     配置加载与表单
     ======================================================================== */
  function formKey(kb) {
    return "ragStudio.retrieval.form." + (kb || "default");
  }

  function persistForm() {
    if (!R.form) return;
    var kb = R.form.kb || store.state.selectedKb;
    if (!kb) return;
    util.storage.set(formKey(kb), {
      strategy: R.form.strategy,
      hybridRoutes: R.form.hybridRoutes,
      weights: R.form.weights,
      rrf_k: R.form.rrf_k,
      top_k: R.form.top_k,
      score_threshold: R.form.score_threshold,
      rerank: R.form.rerank,
      rerank_top_n: R.form.rerank_top_n,
      multi_query: R.form.multi_query,
      route_query_by_file: R.form.route_query_by_file,
      debug: R.form.debug
    });
  }

  function restoreForm(cfg, kb) {
    var form = defaultForm(cfg);
    form.kb = kb || form.kb;
    var stored = kb ? util.storage.get(formKey(kb), null) : null;
    if (!stored || typeof stored !== "object") return form;
    if (STRATEGIES.indexOf(stored.strategy) !== -1) form.strategy = stored.strategy;
    if (stored.hybridRoutes && typeof stored.hybridRoutes === "object") {
      var oldDefault = stored.hybridRoutes.vector && !stored.hybridRoutes.bm25 &&
        stored.hybridRoutes.graphrag && stored.hybridRoutes.nebula;
      if (!oldDefault) {
        ROUTE_ORDER.forEach(function (rt) {
          if (stored.hybridRoutes[rt] !== undefined) form.hybridRoutes[rt] = !!stored.hybridRoutes[rt];
        });
      }
    }
    if (stored.weights && typeof stored.weights === "object") {
      ROUTE_ORDER.forEach(function (rt) {
        var n = Number(stored.weights[rt]);
        if (isFinite(n) && n >= 0) form.weights[rt] = n;
      });
    }
    ["rrf_k", "top_k", "score_threshold", "rerank_top_n"].forEach(function (key) {
      if (stored[key] != null && isFinite(Number(stored[key]))) form[key] = Number(stored[key]);
    });
    if (stored.rerank !== undefined) form.rerank = !!stored.rerank;
    if (stored.multi_query !== undefined) form.multi_query = !!stored.multi_query;
    if (stored.route_query_by_file !== undefined) form.route_query_by_file = !!stored.route_query_by_file;
    if (stored.debug !== undefined) form.debug = !!stored.debug;
    return form;
  }

  function defaultForm(cfg) {
    var d = (cfg && cfg.defaults) || {};
    var weights = Object.assign({ vector: 1, bm25: 1, graphrag: 1, nebula: 1 }, d.weights || {});
    var firstSample = Array.isArray(cfg && cfg.sample_queries) && cfg.sample_queries.length ? String(cfg.sample_queries[0]) : "";
    return {
      query: firstSample,
      strategy: STRATEGIES.indexOf(d.strategy) !== -1 ? d.strategy : "auto",
      kb: store.state.selectedKb || (store.state.kbs[0] || ""),
      hybridRoutes: { vector: true, bm25: false, graphrag: false, nebula: false },
      weights: {
        vector: weights.vector != null ? weights.vector : 1,
        bm25: weights.bm25 != null ? weights.bm25 : 1,
        graphrag: weights.graphrag != null ? weights.graphrag : 1,
        nebula: weights.nebula != null ? weights.nebula : 1
      },
      rrf_k: d.rrf_k != null ? d.rrf_k : 60,
      top_k: d.top_k != null ? d.top_k : 10,
      score_threshold: d.score_threshold != null ? d.score_threshold : 0,
      rerank: d.rerank !== false,
      rerank_top_n: d.rerank_top_n != null ? d.rerank_top_n : 5,
      multi_query: d.multi_query !== false,
      route_query_by_file: !!d.route_query_by_file,
      debug: d.debug !== false
    };
  }

  function applyConfig(cfg) {
    R.config = cfg || {};
    R.routeList = Array.isArray(cfg && cfg.routes) ? cfg.routes : [];
    R.routeDefs = {};
    R.routeList.forEach(function (def) {
      if (def && def.id) R.routeDefs[def.id] = def;
    });
    R.sampleQueries = Array.isArray(cfg && cfg.sample_queries)
      ? cfg.sample_queries.filter(function (q) { return typeof q === "string" && q.trim(); })
      : [];
  }

  function renderPageShell() {
    pageEl.innerHTML =
      '<div class="page-head">' +
        "<div>" +
          '<h1 class="page-title">Retrieval Lab</h1>' +
          '<p class="page-desc">多路检索工作台 · 配置查询与策略，查看各引擎执行状态、分数来源与 Chunk 详情。</p>' +
        "</div>" +
        '<div class="page-actions">' +
          '<button type="button" class="btn btn-sm btn-ghost" data-action="reload-config" title="重新读取检索配置">' + icon("refresh", 13) + "刷新配置</button>" +
        "</div>" +
      "</div>" +
      '<div class="rl-layout">' +
        '<aside class="rl-side">' +
          '<div class="rl-config-card" id="rlConfig" aria-label="检索配置"></div>' +
          '<div class="rl-history" id="rlHistory" aria-label="最近运行"></div>' +
        "</aside>" +
        '<section class="rl-results" id="rlResults" aria-label="检索结果"></section>' +
      "</div>";
  }

  function ensureSheetRoot() {
    var root = document.getElementById("sheetRoot");
    if (!root) {
      root = document.createElement("div");
      root.id = "sheetRoot";
      document.body.appendChild(root);
    }
    return root;
  }

  async function loadConfig(force) {
    if (R.configLoading) return;
    if (R.config && !force) {
      renderAll();
      return;
    }
    R.configLoading = true;
    R.configError = "";
    if (force) {
      R.config = null;
      R.routeDefs = {};
    }
    renderAll();
    try {
      var cfg = await store.state.api.getRetrievalConfig();
      if (!cfg || typeof cfg !== "object") throw new Error("检索配置响应为空");
      applyConfig(cfg);
      var kbForForm = store.state.selectedKb || (store.state.kbs[0] || "");
      if (!R.form) R.form = restoreForm(cfg, kbForForm);
      if (R.pendingRoute) {
        applyRouteParams(R.pendingRoute);
        R.pendingRoute = null;
      }
      if (!R.form.kb) R.form.kb = kbForForm;
      persistForm();
      R.configLoading = false;
      await loadHistory();
      renderAll();
      syncUrlSoon();
    } catch (err) {
      R.configLoading = false;
      R.configError = (err && err.message) || "加载检索配置失败";
      renderAll();
    }
  }

  function syncKbOptions() {
    var sel = document.getElementById("rlKb");
    if (!sel) return;
    var kbs = store.state.kbs || [];
    if (!kbs.length) {
      sel.innerHTML = '<option value="">' + (store.state.kbsLoaded ? "暂无知识库" : "加载中…") + "</option>";
      sel.disabled = true;
      sel.value = "";
      return;
    }
    sel.disabled = R.running;
    var current = (R.form && R.form.kb) || store.state.selectedKb || kbs[0];
    if (kbs.indexOf(current) === -1) current = store.state.selectedKb || kbs[0];
    if (R.form) R.form.kb = current;
    sel.innerHTML = kbs.map(function (name) {
      return '<option value="' + esc(name) + '"' + (name === current ? " selected" : "") + ">" + esc(name) + "</option>";
    }).join("");
    sel.value = current;
  }

  function resetRunState() {
    R.runToken += 1;
    R.running = false;
    R.run = null;
    R.runError = "";
    R.activeRunId = "";
    R.tab = "final";
    R.rawRoute = "vector";
    R.expandedRoutes = {};
    R.timingsOpen = false;
    R.inspectorCid = "";
    closeInspector();
  }

  async function handleKbChanged(newKb) {
    if (!R.form || !R.config) return;
    var kb = newKb || store.state.selectedKb || (store.state.kbs[0] || "");
    if (R.form.kb === kb) {
      syncKbOptions();
      return;
    }
    R.form = restoreForm(R.config, kb);
    persistForm();
    resetRunState();
    await loadHistory();
    renderConfig();
    renderHistory();
    renderResults();
    syncUrlSoon();
  }

  /* ========================================================================
     运行历史（localStorage，按知识库隔离）
     ======================================================================== */
  function historyKey(kb) {
    return "ragStudio.runs." + (kb || "default");
  }

  async function loadHistory() {
    var kb = R.form && R.form.kb;
    if (!kb) {
      R.history = [];
      return;
    }
    if (store.state.demo) {
      var stored = util.storage.get(historyKey(kb), []);
      R.history = Array.isArray(stored)
        ? stored.filter(function (item) { return item && typeof item === "object" && item.run_id; }).slice(0, 50)
        : [];
      return;
    }
    try {
      var data = await store.state.api.listRetrievalRuns({ kb: kb, limit: 50 });
      var items = data && Array.isArray(data.items) ? data.items : [];
      R.history = items.filter(function (item) { return item && item.run_id; });
    } catch (_) {
      var fallback = util.storage.get(historyKey(kb), []);
      R.history = Array.isArray(fallback)
        ? fallback.filter(function (item) { return item && typeof item === "object" && item.run_id; }).slice(0, 50)
        : [];
    }
  }

  function saveRunToHistory(run) {
    var kb = run.kb || (R.form && R.form.kb);
    if (!kb) return;
    var list = util.storage.get(historyKey(kb), []);
    if (!Array.isArray(list)) list = [];
    list = list.filter(function (item) { return item && item.run_id !== run.run_id; });
    list.unshift(run);
    list = list.slice(0, 50);
    util.storage.set(historyKey(kb), list);
    if (R.form && R.form.kb === kb) {
      if (store.state.demo) {
        R.history = list;
        renderHistory();
      } else {
        loadHistory().then(function () { renderHistory(); });
      }
    }
  }

  function runStatusInfo(run) {
    if (run && run.status && (!run.routes || !run.final)) {
      var serverMap = {
        completed: { tone: "ok", label: "正常" },
        partial: { tone: "warn", label: "降级" },
        empty: { tone: "muted", label: "零命中" },
        degraded: { tone: "err", label: "失败" }
      };
      if (serverMap[run.status]) return serverMap[run.status];
    }
    var failed = ROUTE_ORDER.some(function (rt) {
      var r = run.routes && run.routes[rt];
      return r && (r.status === "failed" || r.status === "timeout");
    });
    var finalLen = (run.final || []).length;
    if (failed) return finalLen ? { tone: "warn", label: "降级" } : { tone: "err", label: "失败" };
    if (!finalLen) return { tone: "muted", label: "零命中" };
    if (run.single_route_mode) return { tone: "ok", label: "单路" };
    return { tone: "ok", label: "正常" };
  }

  /* ========================================================================
     Run 归一化（兼容真实接口与本地存储，补齐可选字段）
     ======================================================================== */
  function normalizeRun(raw, fallbackKb) {
    if (!raw || typeof raw !== "object") throw new Error("响应结构异常：未返回 Run 对象");
    var run;
    try {
      run = JSON.parse(JSON.stringify(raw));
    } catch (_) {
      run = Object.assign({}, raw);
    }
    run.kb = run.kb || fallbackKb || "";
    run.query = run.query || "";
    run.strategy = run.strategy || "auto";
    run.run_id = run.run_id || ("r-" + Date.now());
    run.created_at = run.created_at || nowStr();

    var defaults = (R.config && R.config.defaults) || {};
    var cfg = run.config || {};
    run.config = {
      routes: Array.isArray(cfg.routes) ? cfg.routes : (run.strategy === "auto" ? ["vector"] : [run.strategy]),
      weights: Object.assign({ vector: 1, bm25: 1, graphrag: 1, nebula: 1 }, defaults.weights || {}, cfg.weights || {}),
      rrf_k: cfg.rrf_k != null ? Number(cfg.rrf_k) : (defaults.rrf_k != null ? Number(defaults.rrf_k) : 60),
      top_k: cfg.top_k != null ? Number(cfg.top_k) : (defaults.top_k != null ? Number(defaults.top_k) : 10),
      score_threshold: cfg.score_threshold != null ? Number(cfg.score_threshold) : 0,
      rerank: cfg.rerank !== undefined ? !!cfg.rerank : true,
      rerank_top_n: cfg.rerank_top_n != null ? Number(cfg.rerank_top_n) : 5,
      multi_query: cfg.multi_query !== undefined ? !!cfg.multi_query : false,
      route_query_by_file: !!cfg.route_query_by_file,
      debug: cfg.debug !== undefined ? !!cfg.debug : true
    };

    var routesIn = run.routes && typeof run.routes === "object" ? run.routes : {};
    var routes = {};
    ROUTE_ORDER.forEach(function (rt) {
      var r = routesIn[rt] || {};
      routes[rt] = {
        status: r.status || "disabled",
        latency_ms: r.latency_ms != null ? Number(r.latency_ms) : 0,
        error: r.error || null,
        skip_reason: r.skip_reason || null,
        binding: r.binding || defaultBinding(rt, run.kb),
        file_filter: r.file_filter || null,
        debug: r.debug || null,
        candidates: Array.isArray(r.candidates) ? r.candidates : []
      };
    });
    run.routes = routes;

    var decision = run.router_decision && typeof run.router_decision === "object" ? run.router_decision : {};
    run.router_decision = {
      mode: decision.mode || (run.strategy === "auto" ? "auto" : "manual"),
      selected: Array.isArray(decision.selected) ? decision.selected : run.config.routes.slice(),
      skipped: Array.isArray(decision.skipped) ? decision.skipped : [],
      reason: decision.reason || "",
      overridden: !!decision.overridden
    };

    var t = run.timings_ms && typeof run.timings_ms === "object" ? run.timings_ms : {};
    var timings = {};
    var sum = 0;
    ["pre_retrieval", "query_expansion", "embedding", "vector", "bm25", "graphrag", "nebula", "rrf", "rerank"].forEach(function (key) {
      var v = Number(t[key]);
      timings[key] = isFinite(v) ? v : 0;
      sum += timings[key];
    });
    if (t.total != null && isFinite(Number(t.total))) timings.total = Number(t.total);
    else timings.total = sum;
    run.timings_ms = timings;

    run.expanded_queries = Array.isArray(run.expanded_queries) ? run.expanded_queries : [];
    run.fused = Array.isArray(run.fused) ? run.fused : [];
    run.reranked = Array.isArray(run.reranked) ? run.reranked : [];
    run.final = Array.isArray(run.final) ? run.final : [];

    var candidateMap = {};
    ROUTE_ORDER.forEach(function (rt) {
      routes[rt].candidates.forEach(function (c) {
        var cid = c && (c.chunk_id != null ? c.chunk_id : c.candidate_id);
        if (cid != null) candidateMap[cid] = { candidate: c, route: rt };
      });
    });

    function enrich(item, index) {
      if (!item || typeof item !== "object") item = {};
      var cid = item.chunk_id != null ? item.chunk_id : item.candidate_id;
      if (cid == null) cid = "c-" + index;
      item.chunk_id = cid;
      var known = candidateMap[cid];
      if (!item.content && known) item.content = known.candidate.content;
      if (!item.metadata && known) item.metadata = known.candidate.metadata;
      if (!item.metadata) item.metadata = {};
      if (!item.source_route) {
        if (known) item.source_route = known.route;
        else {
          var rr = item.route_ranks || {};
          if (rr.vector != null) item.source_route = "vector";
          else if (rr.bm25 != null) item.source_route = "bm25";
          else if (rr.graphrag != null) item.source_route = "graphrag";
          else if (rr.nebula != null) item.source_route = "nebula";
          else item.source_route = "vector";
        }
      }
      if (!item.route_ranks || typeof item.route_ranks !== "object") {
        var ranks = {};
        ROUTE_ORDER.forEach(function (rt) {
          ranks[rt] = null;
          var list = routes[rt].candidates;
          for (var i = 0; i < list.length; i += 1) {
            if ((list[i].chunk_id != null ? list[i].chunk_id : list[i].candidate_id) === cid) {
              ranks[rt] = i + 1;
              break;
            }
          }
        });
        item.route_ranks = ranks;
      } else {
        ROUTE_ORDER.forEach(function (rt) {
          if (item.route_ranks[rt] === undefined) item.route_ranks[rt] = null;
        });
      }
      if (item.rank == null) item.rank = index + 1;
      return item;
    }

    run.fused = run.fused.map(function (f, i) {
      enrich(f, i);
      if (!Array.isArray(f.contributions)) f.contributions = [];
      if (f.rrf_rank == null) f.rrf_rank = i + 1;
      return f;
    });

    var fusedByCid = {};
    run.fused.forEach(function (f) {
      var id = f.chunk_id != null ? f.chunk_id : f.candidate_id;
      if (id != null) fusedByCid[id] = f;
    });

    run.final = run.final.map(function (f, i) {
      enrich(f, i);
      var fid = f.chunk_id != null ? f.chunk_id : f.candidate_id;
      var src = fusedByCid[fid];
      if (src) {
        if (f.rrf_score == null && src.rrf_score != null) f.rrf_score = src.rrf_score;
        if (f.rrf_rank == null && src.rrf_rank != null) f.rrf_rank = src.rrf_rank;
        if ((!f.contributions || !f.contributions.length) && src.contributions && src.contributions.length) {
          f.contributions = src.contributions;
        }
      }
      if (f.rerank_rank === undefined) f.rerank_rank = null;
      if (f.rerank_score === undefined) f.rerank_score = null;
      if (f.rrf_rank === undefined) f.rrf_rank = null;
      if (f.rrf_score === undefined) f.rrf_score = null;
      return f;
    });

    if (!Array.isArray(run.contributing_routes) || !run.contributing_routes.length) {
      var fromContrib = {};
      run.fused.forEach(function (f) {
        (f.contributions || []).forEach(function (c) {
          if (c && c.route) fromContrib[c.route] = true;
        });
      });
      var inferred = Object.keys(fromContrib);
      run.contributing_routes = inferred.length
        ? inferred
        : ROUTE_ORDER.filter(function (rt) {
          return routes[rt].status === "ok" && (routes[rt].candidates || []).length > 0;
        });
    }
    var fusionHasRrf = run.fused.some(function (f) { return f.rrf_score != null; });
    if (fusionHasRrf) {
      run.single_route_mode = false;
    } else if (run.single_route_mode == null) {
      run.single_route_mode = run.contributing_routes.length < 2;
    }
    return run;
  }

  function hasRrfScore(score) {
    return score != null && !isNaN(Number(score));
  }

  /* ========================================================================
     表单渲染
     ======================================================================== */
  function fieldErrorHtml(name) {
    return '<div class="field-error" data-error-for="' + name + '" hidden></div>';
  }

  function isFormDisabled() {
    return R.running || !R.config;
  }

  function renderConfig() {
    var box = document.getElementById("rlConfig");
    if (!box) return;
    if (!R.config) {
      if (R.configLoading) {
        box.innerHTML = '<div class="empty sm"><span class="spinner" aria-hidden="true"></span><div class="e-desc">正在加载检索配置…</div></div>';
      } else if (R.configError) {
        box.innerHTML = ui.emptyState({
          small: true,
          icon: "alert",
          title: "无法加载检索配置",
          desc: R.configError,
          actionsHtml: '<button type="button" class="btn btn-sm" data-action="reload-config">重试</button>'
        });
      } else {
        box.innerHTML = '<div class="empty sm"><div class="e-desc">等待加载检索配置…</div></div>';
      }
      return;
    }
    var c = R.form;
    var kbs = store.state.kbs || [];
    var kbOptionsHtml;
    if (!kbs.length) {
      kbOptionsHtml = '<option value="">' + (store.state.kbsLoaded ? "暂无知识库" : "加载中…") + "</option>";
    } else {
      if (!c.kb || kbs.indexOf(c.kb) === -1) c.kb = store.state.selectedKb || kbs[0];
      kbOptionsHtml = kbs.map(function (k) {
        return '<option value="' + esc(k) + '"' + (k === c.kb ? " selected" : "") + ">" + esc(k) + "</option>";
      }).join("");
    }

    var strategies = STRATEGIES;
    var advCount = [c.multi_query, c.route_query_by_file, c.debug].filter(Boolean).length;
    var hybridHtml = ROUTE_ORDER.map(function (rt) {
      var checked = !!(c.hybridRoutes && c.hybridRoutes[rt]);
      var w = c.weights && c.weights[rt] != null ? c.weights[rt] : 1;
      return '<div class="weight-row"><label><input type="checkbox" data-hybrid-route="' + rt + '"' + (checked ? " checked" : "") + (R.running ? " disabled" : "") + ">" +
        '<span class="rdot ' + rt + '"></span>' + esc(routeLabel(rt)) + "</label>" +
        '<input type="number" class="input weight-input" data-weight="' + rt + '" min="0" step="0.1" value="' + esc(w) + '" aria-label="' + esc(routeLabel(rt)) + ' 权重"' + (checked ? "" : " disabled") + "></div>";
    }).join("") +
      '<div class="weight-row"><label for="rlRrfK">RRF k</label><input id="rlRrfK" type="number" class="input weight-input" min="1" step="1" value="' + esc(c.rrf_k) + '" aria-label="RRF k"' + (R.running ? " disabled" : "") + "></div>" +
      fieldErrorHtml("hybrid");

    var samplesHtml = R.sampleQueries.length
      ? '<div class="samples">' + R.sampleQueries.map(function (q) {
          return '<button type="button" class="sample-link" data-sample="' + esc(q) + '">' + esc(q) + "</button>";
        }).join("") + "</div>"
      : "";

    box.innerHTML =
      '<div class="cfg-block">' +
        '<div class="cfg-block-head"><label class="label" for="rlQuery">Query</label><span class="shortcut-hint">Ctrl / ⌘ + Enter</span></div>' +
        '<textarea id="rlQuery" class="textarea rl-textarea" rows="3" placeholder="输入检索查询…">' + esc(c.query) + "</textarea>" +
        fieldErrorHtml("query") +
        '<button type="button" class="btn btn-primary run-btn" id="rlRunBtn" data-action="run"' + (isFormDisabled() ? " disabled" : "") + ">" + icon("search", 14) + " Run Search</button>" +
        samplesHtml +
      "</div>" +
      '<div class="cfg-block">' +
        '<label class="label" for="rlKb">Knowledge Base</label>' +
        '<select id="rlKb" class="select"' + (isFormDisabled() || !kbs.length ? " disabled" : "") + ">" + kbOptionsHtml + "</select>" +
        '<div class="rl-hint">Vector 与 BM25 按知识库隔离；GraphRAG（全局 ' + esc(globalGraphKb()) + "）与 NebulaGraph（全局 " + esc(nebulaSpace()) + "）为全局绑定，切换知识库只影响 Vector / BM25。</div>" +
        (R.contextFile ? '<div class="rl-context-hint">来自文档 <span class="mono">' + esc(R.contextFile) + "</span> · 可在高级配置开启「按文件名路由」</div>" : "") +
        fieldErrorHtml("kb") +
      "</div>" +
      '<div class="cfg-block">' +
        '<span class="label">Strategy</span>' +
        '<div class="strategy-list" role="radiogroup" aria-label="检索策略">' +
          strategies.map(function (s) {
            return '<label class="strategy-option' + (c.strategy === s ? " active" : "") + '">' +
              '<input type="radio" name="rlStrategy" value="' + s + '"' + (c.strategy === s ? " checked" : "") + (R.running ? " disabled" : "") + ">" +
              '<span class="radio-mark"></span><span>' + esc(strategyLabel(s)) + "</span></label>";
          }).join("") +
        "</div>" +
        '<div class="strategy-hint" id="strategyHint">' + esc(strategyHint(c.strategy)) + "</div>" +
        '<div id="hybridExtra" class="strategy-extra"' + (c.strategy === "hybrid" ? "" : " hidden") + ">" + hybridHtml + "</div>" +
      "</div>" +
      '<div class="cfg-block">' +
        '<span class="label">Parameters</span>' +
        '<div class="params-grid">' +
          '<div class="field"><label class="field-label" for="rlTopK">Top-K</label><input id="rlTopK" type="number" class="input" min="1" max="50" step="1" value="' + esc(c.top_k) + '"' + (R.running ? " disabled" : "") + ">" + fieldErrorHtml("top_k") + "</div>" +
          '<div class="field"><label class="field-label" for="rlThreshold">相似度阈值</label><input id="rlThreshold" type="number" class="input" min="0" max="1" step="0.01" value="' + esc(c.score_threshold) + '"' + (R.running ? " disabled" : "") + ">" + fieldErrorHtml("score_threshold") + "</div>" +
        "</div>" +
        '<div class="switch-row">' +
          '<span class="switch-label">Rerank<small>' + esc(rerankName()) + ' · cross-encoder</small></span>' +
          '<span class="rerank-inline"><span class="muted small">Top-N</span>' +
          '<input id="rlRerankTopN" type="number" class="input input-sm" min="1" step="1" value="' + esc(c.rerank_top_n) + '"' + (c.rerank && !R.running ? "" : " disabled") + ' aria-label="Rerank Top-N">' +
          '<label class="switch"><input type="checkbox" id="rlRerank"' + (c.rerank ? " checked" : "") + (R.running ? " disabled" : "") + ' aria-label="启用 Rerank"><span class="switch-track"></span></label></span>' +
        "</div>" +
        fieldErrorHtml("rerank_top_n") +
      "</div>" +
      '<details class="rl-advanced">' +
        '<summary><span class="chev">' + icon("chevronRight", 12) + '</span>高级配置<span class="adv-count" id="advCount">' + advCount + " / 3 项开启</span></summary>" +
        '<div class="advanced-body">' +
          '<label class="check-line"><input type="checkbox" id="rlMultiQuery"' + (c.multi_query ? " checked" : "") + (R.running ? " disabled" : "") + "><span><b>Multi-Query 扩展</b><small>LLM 生成 3 个查询，提高召回覆盖与耗时</small></span></label>" +
          '<label class="check-line"><input type="checkbox" id="rlRouteQuery"' + (c.route_query_by_file ? " checked" : "") + (R.running ? " disabled" : "") + "><span><b>按文件名路由</b><small>route_query：判断是否按文件名过滤向量检索</small></span></label>" +
          '<label class="check-line"><input type="checkbox" id="rlDebug"' + (c.debug ? " checked" : "") + (R.running ? " disabled" : "") + "><span><b>返回 Debug 详情</b><small>nGQL、候选分数与路由依据（失败路线诊断）</small></span></label>" +
        "</div>" +
      "</details>";
    updateRunButton();
  }

  function updateRunButton() {
    var btn = document.getElementById("rlRunBtn");
    if (!btn) return;
    var disabled = R.running || !R.config;
    btn.disabled = disabled;
    btn.innerHTML = R.running
      ? '<span class="spinner" aria-hidden="true"></span> 检索中…'
      : icon("search", 14) + " Run Search";
  }

  function renderHistory() {
    var box = document.getElementById("rlHistory");
    if (!box || !R.config) return;
    var html = '<div class="rl-history-label">' + icon("clock", 11) + ' 最近运行 <span class="count">' + R.history.length + "</span></div>";
    if (!R.history.length) {
      html += '<div class="rl-history-empty">当前知识库暂无运行记录。完成一次检索后会保存' +
        (store.state.demo ? "在本地" : "在服务端") + "，最多保留 50 条。</div>";
    } else {
      html += R.history.map(function (run) {
        var active = R.activeRunId && run.run_id === R.activeRunId;
        var info = runStatusInfo(run);
        var query = run.query || "（无查询）";
        return '<button type="button" class="hist-item' + (active ? " active" : "") + '" data-history-run="' + esc(run.run_id) + '" title="' + esc(query) + '">' +
          '<div class="hist-top"><span class="hist-q">' + esc(query) + "</span>" +
          '<span class="status ' + info.tone + '"><span class="dot"></span>' + esc(info.label) + "</span></div>" +
          '<div class="hist-meta"><span>' + esc(strategyLabel(run.strategy)) + '</span><span class="mono">' + esc(run.run_id) + '</span><span class="mono">' +
          fmtMs((run.timings_ms && run.timings_ms.total) != null ? run.timings_ms.total : run.total_ms) + "</span></div>" +
          "</button>";
      }).join("");
    }
    box.innerHTML = html;
  }

  /* ========================================================================
     表单读写 / 校验 / URL 同步
     ======================================================================== */
  function setFieldError(name, msg) {
    var el = pageEl.querySelector('[data-error-for="' + name + '"]');
    if (!el) return;
    el.textContent = msg || "";
    el.hidden = !msg;
  }

  function clearFieldErrors() {
    if (!pageEl) return;
    Array.prototype.forEach.call(pageEl.querySelectorAll(".field-error"), function (el) {
      el.textContent = "";
      el.hidden = true;
    });
    Array.prototype.forEach.call(pageEl.querySelectorAll("#rlConfig [aria-invalid='true']"), function (el) {
      el.removeAttribute("aria-invalid");
    });
  }

  function readCfgFromForm() {
    var c = R.form;
    if (!c) return c;
    var q = pageEl.querySelector("#rlQuery"); if (q) c.query = q.value.trim();
    var kb = pageEl.querySelector("#rlKb"); if (kb) c.kb = kb.value;
    var topK = pageEl.querySelector("#rlTopK"); if (topK) c.top_k = topK.value;
    var th = pageEl.querySelector("#rlThreshold"); if (th) c.score_threshold = th.value;
    var rerank = pageEl.querySelector("#rlRerank"); if (rerank) c.rerank = rerank.checked;
    var topN = pageEl.querySelector("#rlRerankTopN"); if (topN) c.rerank_top_n = topN.value;
    var rrf = pageEl.querySelector("#rlRrfK"); if (rrf) c.rrf_k = rrf.value;
    var mq = pageEl.querySelector("#rlMultiQuery"); if (mq) c.multi_query = mq.checked;
    var rq = pageEl.querySelector("#rlRouteQuery"); if (rq) c.route_query_by_file = rq.checked;
    var dbg = pageEl.querySelector("#rlDebug"); if (dbg) c.debug = dbg.checked;
    if (c.strategy === "hybrid") {
      ROUTE_ORDER.forEach(function (rt) {
        var cb = pageEl.querySelector('[data-hybrid-route="' + rt + '"]');
        var wi = pageEl.querySelector('[data-weight="' + rt + '"]');
        c.hybridRoutes[rt] = cb ? cb.checked : false;
        c.weights[rt] = wi ? wi.value : 0;
      });
    }
    return c;
  }

  function validateCfg(c) {
    clearFieldErrors();
    var firstInvalid = null;
    function fail(name, msg, inputSel) {
      setFieldError(name, msg);
      if (msg && inputSel && !firstInvalid) {
        var input = pageEl.querySelector(inputSel);
        if (input) {
          firstInvalid = input;
          input.setAttribute("aria-invalid", "true");
        }
      }
    }
    if (!c.kb) fail("kb", "请先在 Knowledge Bases 中创建或选择知识库", "#rlKb");
    if (!c.query || !c.query.trim()) fail("query", "请输入 Query 后再运行检索", "#rlQuery");
    var topK = Number(c.top_k);
    if (!Number.isInteger(topK) || topK < 1 || topK > 50) fail("top_k", "Top-K 需为 1–50 的整数", "#rlTopK");
    var th = Number(c.score_threshold);
    if (!isFinite(th) || th < 0 || th > 1) fail("score_threshold", "相似度阈值需在 0–1 之间", "#rlThreshold");
    if (c.rerank) {
      var topN = Number(c.rerank_top_n);
      if (!Number.isInteger(topN) || topN < 1) fail("rerank_top_n", "Rerank Top-N 需为 ≥1 的整数", "#rlRerankTopN");
    }
    if (c.strategy === "hybrid") {
      var chosen = ROUTE_ORDER.filter(function (rt) { return c.hybridRoutes[rt]; });
      if (!chosen.length) {
        fail("hybrid", "Hybrid 至少需要勾选一条路线", "#hybridExtra");
      } else {
        var allZero = true;
        var invalidWeight = false;
        chosen.forEach(function (rt) {
          var w = Number(c.weights[rt]);
          if (!isFinite(w) || w < 0) invalidWeight = true;
          if (isFinite(w) && w > 0) allZero = false;
        });
        var k = Number(c.rrf_k);
        if (!Number.isInteger(k) || k < 1) fail("hybrid", "RRF k 需为 ≥1 的整数", "#rlRrfK");
        else if (invalidWeight) fail("hybrid", "路线权重需为 ≥0 的数字", "#hybridExtra");
        else if (allZero) fail("hybrid", "Hybrid 权重不可全部为 0（至少一条参与融合的路线权重 > 0）", "#hybridExtra");
      }
    }
    return firstInvalid;
  }

  function buildPayload(cfg) {
    var payload = {
      kb: cfg.kb,
      query: String(cfg.query || "").trim(),
      strategy: cfg.strategy,
      rrf_k: Number(cfg.rrf_k),
      top_k: Number(cfg.top_k),
      score_threshold: Number(cfg.score_threshold),
      rerank: !!cfg.rerank,
      rerank_top_n: Number(cfg.rerank_top_n),
      multi_query: !!cfg.multi_query,
      route_query_by_file: !!cfg.route_query_by_file,
      debug: !!cfg.debug
    };
    if (cfg.strategy === "hybrid") {
      payload.routes = ROUTE_ORDER.filter(function (rt) { return cfg.hybridRoutes[rt]; });
      payload.weights = {};
      ROUTE_ORDER.forEach(function (rt) { payload.weights[rt] = Number(cfg.weights[rt]) || 0; });
    }
    return payload;
  }

  function urlParamsFromState() {
    var c = R.form;
    if (!c) return {};
    var params = {};
    if (c.kb) params.kb = c.kb;
    if (c.query) params.query = c.query;
    if (c.strategy) params.strategy = c.strategy;
    if (c.top_k !== "" && c.top_k != null) params.top_k = c.top_k;
    if (c.score_threshold !== "" && c.score_threshold != null) params.score_threshold = c.score_threshold;
    if (c.rerank) params.rerank = "1"; else params.rerank = "0";
    if (c.rerank_top_n !== "" && c.rerank_top_n != null) params.rerank_top_n = c.rerank_top_n;
    if (c.rrf_k !== "" && c.rrf_k != null) params.rrf_k = c.rrf_k;
    if (c.multi_query) params.multi_query = "1"; else params.multi_query = "0";
    if (c.route_query_by_file) params.route_query_by_file = "1";
    if (!c.debug) params.debug = "0";
    if (c.strategy === "hybrid") {
      params.routes = ROUTE_ORDER.filter(function (rt) { return c.hybridRoutes[rt]; }).join(",");
      params.weights = ROUTE_ORDER.map(function (rt) { return c.weights[rt]; }).join(",");
    }
    if (R.contextFile) params.file = R.contextFile;
    return params;
  }

  function syncUrlSoon() {
    if (R.urlSyncTimer) clearTimeout(R.urlSyncTimer);
    R.urlSyncTimer = setTimeout(function () {
      R.urlSyncTimer = null;
      if (!R.form || !R.config) return;
      persistForm();
      try {
        var hash = router.build("retrieval", urlParamsFromState());
        if (global.location.hash !== hash) global.history.replaceState(null, "", hash);
      } catch (_) {
        /* file:// 或受限环境忽略 */
      }
    }, 260);
  }

  function boolParam(params, key, fallback) {
    if (params[key] === undefined) return fallback;
    var v = String(params[key]).toLowerCase();
    return v === "1" || v === "true" || v === "yes" || v === "on";
  }

  function applyRouteParams(route) {
    if (!R.form || !route || !route.params) return;
    var p = route.params;
    var has = ["query", "strategy", "top_k", "score_threshold", "rerank", "rerank_top_n", "rrf_k", "multi_query", "route_query_by_file", "debug", "weights", "routes", "kb", "file"]
      .some(function (key) { return p[key] !== undefined; });
    if (!has) return;
    if (p.file !== undefined) R.contextFile = p.file || "";
    if (p.kb && store.state.kbs.indexOf(p.kb) !== -1 && store.state.selectedKb !== p.kb) {
      store.selectKb(p.kb);
    }
    if (p.kb && store.state.kbs.indexOf(p.kb) !== -1) R.form.kb = p.kb;
    if (p.query !== undefined) R.form.query = String(p.query);
    if (p.strategy && STRATEGIES.indexOf(p.strategy) !== -1) R.form.strategy = p.strategy;
    if (p.top_k !== undefined && isFinite(Number(p.top_k))) R.form.top_k = Number(p.top_k);
    if (p.score_threshold !== undefined && isFinite(Number(p.score_threshold))) R.form.score_threshold = Number(p.score_threshold);
    if (p.rerank !== undefined) R.form.rerank = boolParam(p, "rerank", R.form.rerank);
    if (p.rerank_top_n !== undefined && isFinite(Number(p.rerank_top_n))) R.form.rerank_top_n = Number(p.rerank_top_n);
    if (p.rrf_k !== undefined && isFinite(Number(p.rrf_k))) R.form.rrf_k = Number(p.rrf_k);
    if (p.multi_query !== undefined) R.form.multi_query = boolParam(p, "multi_query", R.form.multi_query);
    if (p.route_query_by_file !== undefined) R.form.route_query_by_file = boolParam(p, "route_query_by_file", R.form.route_query_by_file);
    if (p.debug !== undefined) R.form.debug = boolParam(p, "debug", R.form.debug);
    if (p.routes !== undefined) {
      var rs = String(p.routes).split(",").filter(function (x) { return ROUTE_ORDER.indexOf(x) !== -1; });
      if (rs.length) {
        ROUTE_ORDER.forEach(function (rt) { R.form.hybridRoutes[rt] = rs.indexOf(rt) !== -1; });
      }
    }
    if (p.weights !== undefined) {
      var ws = String(p.weights).split(",");
      ROUTE_ORDER.forEach(function (rt, idx) {
        var n = Number(ws[idx]);
        if (isFinite(n) && n >= 0) R.form.weights[rt] = n;
      });
    }
    R.form.kb = store.state.selectedKb || R.form.kb;
    loadHistory().then(function () { renderHistory(); });
  }

  /* ========================================================================
     运行检索
     ======================================================================== */
  async function runSearch() {
    if (R.running || !R.config) return;
    var cfg = readCfgFromForm();
    var invalid = validateCfg(cfg);
    if (invalid) {
      if (invalid.focus) invalid.focus();
      return;
    }
    R.runToken += 1;
    var token = R.runToken;
    R.running = true;
    R.runError = "";
    R.run = null;
    R.activeRunId = "";
    R.tab = "final";
    R.rawRoute = "vector";
    R.timingsOpen = false;
    closeInspector();
    renderConfig();
    renderResults();
    scrollResultsIntoViewIfNarrow();

    try {
      var raw = await store.state.api.runRetrieval(buildPayload(cfg));
      if (token !== R.runToken) return;
      var run = normalizeRun(raw, cfg.kb);
      R.running = false;
      R.run = run;
      R.activeRunId = run.run_id;
      R.tab = "final";
      R.rawRoute = "vector";
      R.expandedRoutes = expandFailedRoutes(run);
      R.timingsOpen = false;
      R.runError = "";
      saveRunToHistory(run);
      renderConfig();
      renderResults();
      renderHistory();
      syncUrlSoon();
    } catch (err) {
      if (token !== R.runToken) return;
      R.running = false;
      R.run = null;
      R.runError = (err && err.message) || "检索请求失败，请稍后重试";
      renderConfig();
      renderResults();
    }
  }

  function scrollResultsIntoViewIfNarrow() {
    try {
      if (global.matchMedia && global.matchMedia("(max-width: 1120px)").matches) {
        var el = document.getElementById("rlResults");
        if (el && el.scrollIntoView) el.scrollIntoView({ block: "start", behavior: "smooth" });
      }
    } catch (_) { /* ignore */ }
  }

  function expandFailedRoutes(run) {
    var map = {};
    if (!run) return map;
    ROUTE_ORDER.forEach(function (rt) {
      var r = run.routes && run.routes[rt];
      if (r && (r.status === "failed" || r.status === "timeout")) map[rt] = true;
    });
    return map;
  }

  async function restoreRun(runId) {
    var found = null;
    for (var i = 0; i < R.history.length; i += 1) {
      if (R.history[i].run_id === runId) { found = R.history[i]; break; }
    }
    if (!found) return;
    var raw = found;
    if (!store.state.demo && (!found.routes || !found.final)) {
      try {
        raw = await store.state.api.getRetrievalRun(runId);
      } catch (err) {
        ui.toast("加载运行记录失败：" + ((err && err.message) || "未知错误"), "err");
        return;
      }
    }
    var run;
    try {
      run = normalizeRun(raw, R.form.kb);
    } catch (err) {
      ui.toast("运行记录解析失败：" + ((err && err.message) || "未知错误"), "err");
      return;
    }
    R.run = run;
    R.activeRunId = run.run_id;
    R.runError = "";
    R.tab = "final";
    R.rawRoute = "vector";
    R.expandedRoutes = expandFailedRoutes(run);
    R.timingsOpen = false;
    R.inspectorCid = "";
    closeInspector();
    // 尽量把表单恢复为该次运行的策略与参数
    var c = R.form;
    c.query = run.query || c.query;
    c.kb = run.kb || c.kb;
    c.strategy = run.strategy || c.strategy;
    if (run.config) {
      if (run.config.top_k != null) c.top_k = run.config.top_k;
      if (run.config.score_threshold != null) c.score_threshold = run.config.score_threshold;
      c.rerank = !!run.config.rerank;
      if (run.config.rerank_top_n != null) c.rerank_top_n = run.config.rerank_top_n;
      if (run.config.rrf_k != null) c.rrf_k = run.config.rrf_k;
      c.multi_query = !!run.config.multi_query;
      c.route_query_by_file = !!run.config.route_query_by_file;
      c.debug = !!run.config.debug;
      ROUTE_ORDER.forEach(function (rt) {
        if (run.config.weights && run.config.weights[rt] != null) c.weights[rt] = run.config.weights[rt];
        c.hybridRoutes[rt] = (run.config.routes || []).indexOf(rt) !== -1;
      });
    }
    renderConfig();
    renderResults();
    renderHistory();
    syncUrlSoon();
  }

  /* ========================================================================
     结果渲染
     ======================================================================== */
  function routeStatusBadge(st) {
    var map = {
      ok: ["ok", "ok"], empty: ["muted", "empty"], failed: ["err", "failed"],
      timeout: ["err", "timeout"], skipped: ["warn", "skipped"], disabled: ["muted", "disabled"]
    };
    var m = map[st] || ["muted", st];
    return '<span class="badge-status ' + m[0] + '"><span class="dot"></span>' + esc(m[1]) + "</span>";
  }
  function routeDot(rt) {
    return '<span class="rdot ' + esc(rt) + '"></span>';
  }

  function sourceText(item, routeOverride) {
    var route = routeOverride || item.source_route || "vector";
    var m = item.metadata || {};
    if (route === "vector" || route === "bm25") {
      var loc = m.page != null ? "Page " + m.page : (m.section || "");
      return (m.filename || "文档") + (loc ? " · " + loc : "");
    }
    if (route === "graphrag") return "图谱上下文 · 全局 " + globalGraphKb();
    return "图谱上下文 · 全局 space " + nebulaSpace();
  }

  function findCandidate(run, cid) {
    var lists = [run.final || [], run.fused || []];
    for (var i = 0; i < lists.length; i += 1) {
      for (var j = 0; j < lists[i].length; j += 1) {
        var x = lists[i][j];
        if ((x.chunk_id != null ? x.chunk_id : x.candidate_id) === cid) return x;
      }
    }
    for (var r = 0; r < ROUTE_ORDER.length; r += 1) {
      var rt = ROUTE_ORDER[r];
      var cands = (run.routes[rt] && run.routes[rt].candidates) || [];
      for (var k = 0; k < cands.length; k += 1) {
        if ((cands[k].chunk_id != null ? cands[k].chunk_id : cands[k].candidate_id) === cid) {
          return Object.assign({}, cands[k], { source_route: rt });
        }
      }
    }
    return null;
  }

  function routeRanksFor(run, cid) {
    var out = { vector: null, bm25: null, graphrag: null, nebula: null };
    ROUTE_ORDER.forEach(function (rt) {
      var r = run.routes[rt];
      if (r && r.status === "ok") {
        for (var i = 0; i < (r.candidates || []).length; i += 1) {
          var c = r.candidates[i];
          if ((c.chunk_id != null ? c.chunk_id : c.candidate_id) === cid) {
            out[rt] = i + 1;
            break;
          }
        }
      }
    });
    return out;
  }

  function routeCandidate(run, rt, cid) {
    var list = (run.routes[rt] && run.routes[rt].candidates) || [];
    for (var i = 0; i < list.length; i += 1) {
      if ((list[i].chunk_id != null ? list[i].chunk_id : list[i].candidate_id) === cid) return list[i];
    }
    return null;
  }

  function configStateHtml() {
    if (R.configLoading) {
      return '<div class="rl-state-card">' + ui.emptyState({
        icon: "retrieval", title: "正在加载检索配置…", desc: "读取可用路线、模型与默认参数。"
      }) + "</div>";
    }
    var actions = '<button type="button" class="btn btn-sm" data-action="reload-config">重试</button>' +
      (store.state.demo ? "" : '<button type="button" class="btn btn-sm btn-primary" data-action="try-demo">以演示模式体验</button>');
    return '<div class="rl-state-card">' + ui.emptyState({
      icon: "alert",
      title: "无法加载检索配置",
      desc: R.configError || "检索配置接口暂不可用",
      actionsHtml: actions
    }) + "</div>";
  }

  function initialHtml() {
    var routesHtml = ROUTE_ORDER.map(function (rt) {
      var def = R.routeDefs[rt] || {};
      var desc = def.description || (rt === "vector" ? "向量检索 · 按知识库隔离" : rt === "bm25" ? "BM25 词项检索 · 按知识库隔离" : rt === "graphrag" ? "全局图谱上下文 · 无分数" : "全局图谱查询 · 无分数");
      return "<div><b>" + routeDot(rt) + esc(routeLabel(rt)) + "</b><span>" + esc(desc) + "</span></div>";
    }).join("");
    var sampleBtn = R.sampleQueries.length
      ? '<button type="button" class="btn btn-primary btn-sm" data-action="run-example" style="margin-top:8px">' + icon("search", 13) + "运行示例检索（Auto）</button>"
      : "";
    return '<div class="rl-initial">' +
      '<div class="empty">' +
        '<div class="e-title">运行一次检索，查看完整的召回与排序过程</div>' +
        '<p class="e-desc">在左侧输入 Query 并选择策略。右侧会展示执行摘要、各检索引擎状态，以及按阶段分列的检索结果。</p>' +
        '<div class="rl-route-mini">' + routesHtml + "</div>" +
        sampleBtn +
      "</div>" +
    "</div>";
  }

  function runningHtml() {
    var c = R.form;
    var routes;
    if (c.strategy === "auto") routes = ["vector"];
    else if (c.strategy === "hybrid") routes = ROUTE_ORDER.filter(function (rt) { return c.hybridRoutes[rt]; });
    else routes = [c.strategy];
    var noteFor = function (rt) {
      if (rt === "vector") return "知识库 · " + (c.kb || "—") + " · IP";
      if (rt === "bm25") return "知识库 · " + (c.kb || "—") + " · BM25";
      if (rt === "graphrag") return "全局 · " + globalGraphKb() + " · 无分数";
      return "全局 · space " + nebulaSpace() + " · 无分数";
    };
    return '<div class="card running-card">' +
      '<div class="running-head"><span class="spinner" aria-hidden="true"></span><div>' +
        '<div class="e-title">正在执行检索…</div>' +
        '<div class="e-desc">策略 ' + esc(strategyLabel(c.strategy)) + " · 等待各路召回、RRF 融合与重排返回</div>" +
      "</div></div>" +
      '<div class="running-routes">' + routes.map(function (rt) {
        return '<div class="running-route">' + routeDot(rt) +
          '<div><div class="rr-name">' + esc(routeLabel(rt)) + '</div><div class="rr-note">' + esc(noteFor(rt)) + "</div></div>" +
          '<span class="badge-status processing"><span class="dot"></span>Searching…</span>' +
        "</div>";
      }).join("") + "</div>" +
    "</div>";
  }

  function runErrorHtml() {
    return '<div class="rl-state-card">' + ui.emptyState({
      icon: "alert",
      title: "检索请求失败",
      desc: R.runError || "检索服务返回异常，请稍后重试。",
      actionsHtml: '<button type="button" class="btn btn-sm btn-primary" data-action="run">重试</button>' +
        '<button type="button" class="btn btn-sm" data-action="fallback-vector">切换到 Vector 单路</button>'
    }) + "</div>";
  }

  function engineNote(run, rt) {
    var r = run.routes[rt] || { status: "disabled", candidates: [], binding: {} };
    if (r.status === "disabled") return { text: "未启用", cls: "" };
    if (rt === "vector" || rt === "bm25") {
      if (r.status === "empty") return { text: rt === "bm25" ? "无词项命中" : "无候选通过过滤", cls: "" };
      if (r.status === "failed" || r.status === "timeout") return { text: bindingText(rt, run) + (r.status === "timeout" ? " · 请求超时" : " · 失败"), cls: "err" };
      return { text: bindingText(rt, run) + (rt === "bm25" ? " · BM25" : ""), cls: "" };
    }
    if (rt === "graphrag") {
      if (r.status === "skipped") return { text: "已跳过：" + (r.skip_reason || "服务健康检查失败"), cls: "warn" };
      if (r.status === "timeout" || r.status === "failed") return { text: bindingText(rt, run) + (r.status === "timeout" ? " · 请求超时" : " · 失败"), cls: "err" };
      if (r.status === "empty") return { text: bindingText(rt, run) + " · 无命中", cls: "" };
      return { text: bindingText(rt, run) + " · 无分数", cls: "" };
    }
    if (r.status === "ok") return { text: bindingText(rt, run) + " · 无分数", cls: "" };
    if (r.status === "failed" || r.status === "timeout") return { text: bindingText(rt, run) + (r.status === "timeout" ? " · 请求超时" : " · 失败"), cls: "err" };
    if (r.status === "empty") return { text: bindingText(rt, run) + " · 无命中", cls: "" };
    return { text: bindingText(rt, run), cls: "" };
  }

  function engineDetailHtml(run, rt) {
    var r = run.routes[rt] || { status: "disabled", candidates: [], binding: {} };
    var parts = [];
    if (r.status === "disabled") {
      parts.push("<div>本次运行未启用该路线。可在左侧策略中选择，或切换到 Hybrid 勾选后重新运行。</div>");
      return parts.join("");
    }
    if (r.error) {
      parts.push('<div class="insp-error"><div class="ie-title">' + icon("alert", 13) + esc(routeLabel(rt)) + " " +
        esc(r.status === "timeout" ? "请求超时" : "执行失败") + "</div>" +
        "<div>" + esc(r.error) + "</div>" +
        '<button type="button" class="btn-link" data-copy-error="' + esc(r.error) + '">复制错误信息</button></div>');
    }
    if (r.status === "skipped") parts.push('<div class="insp-note">已跳过：' + esc(r.skip_reason || "服务健康检查失败") + "</div>");
    if (rt === "vector") {
      parts.push("<div>绑定：知识库 <span class=\"mono\">" + esc(run.kb) + "</span>（Milvus collection = 知识库名）· 度量 IP（归一化向量内积 ≈ 余弦）· 候选 " + (r.candidates || []).length + "</div>");
      if (run.config.debug && r.status === "ok" && (r.candidates || []).length) {
        parts.push('<pre class="code">' + esc((r.candidates || []).slice(0, 3).map(function (c) {
          return "#" + c.rank + "  " + (c.chunk_id || c.candidate_id) + "  IP=" + Number(c.score).toFixed(2) + "  " + ((c.metadata && c.metadata.filename) || "");
        }).join("\n")) + "</pre>");
      } else if (!run.config.debug && r.status === "ok") {
        parts.push("<div>Debug 详情未开启（在左侧「高级配置」中启用「返回 Debug 详情」）。</div>");
      } else if (r.status === "empty") {
        parts.push("<div>路线调用成功，但没有候选通过相似度阈值或 Top-K 过滤。</div>");
      }
    } else if (rt === "bm25") {
      parts.push("<div>绑定：知识库 <span class=\"mono\">" + esc(run.kb) + "</span> · BM25 词项匹配 · 分数未归一化 · 候选 " + (r.candidates || []).length + "。相似度阈值只作用于 Vector，不裁剪 BM25。</div>");
      if (r.file_filter) parts.push("<div>按文件名路由：<span class=\"mono\">" + esc(r.file_filter) + "</span></div>");
      if (run.config.debug && r.status === "ok" && (r.candidates || []).length) {
        parts.push('<pre class="code">' + esc((r.candidates || []).slice(0, 3).map(function (c) {
          return "#" + c.rank + "  " + (c.chunk_id || c.candidate_id) + "  BM25=" + Number(c.score).toFixed(2) + "  " + ((c.metadata && c.metadata.filename) || "");
        }).join("\n")) + "</pre>");
      } else if (!run.config.debug && r.status === "ok") {
        parts.push("<div>Debug 详情未开启（在左侧「高级配置」中启用「返回 Debug 详情」）。</div>");
      } else if (r.status === "empty") {
        parts.push("<div>路线调用成功，但没有文本块命中查询词项。</div>");
      }
    } else if (rt === "graphrag") {
      parts.push("<div>全局 GraphRAG 绑定（默认知识库 <span class=\"mono\">" + esc(globalGraphKb()) + "</span>），<b>不按知识库隔离</b>；返回 1 个上下文 Document，没有相似度分数，仅参与 RRF 融合排名。</div>");
      if (!run.config.debug) parts.push("<div>Debug 详情未开启。</div>");
    } else {
      parts.push("<div>全局 space <span class=\"mono\">" + esc(nebulaSpace()) + "</span>，<b>不按知识库隔离</b>；图谱上下文没有相似度分数，仅参与 RRF 融合排名。</div>");
      if (r.status === "ok" && run.config.debug && r.debug) {
        parts.push('<pre class="code">' + esc((r.debug.generated_ngql || "") + "\n\n-- schema\n" + (r.debug.schema_excerpt || "")) + "</pre>");
      } else if (!run.config.debug) {
        parts.push("<div>Debug 详情未开启。</div>");
      }
    }
    return parts.join("");
  }

  function engineTableHtml(run) {
    var rows = ROUTE_ORDER.map(function (rt) {
      var r = run.routes[rt] || { status: "disabled", candidates: [], latency_ms: 0 };
      var expanded = !!R.expandedRoutes[rt];
      var note = engineNote(run, rt);
      var bindTitle = (rt === "vector" || rt === "bm25") ? "按知识库隔离" : "全局绑定，不按知识库隔离";
      var dur = (r.status === "disabled" || r.status === "skipped") ? "—" : fmtMs(r.latency_ms);
      return '<tr class="engine-row' + (expanded ? " expanded" : "") + '" data-engine-toggle="' + rt + '" tabindex="0" aria-expanded="' + (expanded ? "true" : "false") + '">' +
        '<td><span class="engine-route">' + routeDot(rt) + esc(routeLabel(rt)) + "</span></td>" +
        "<td>" + routeStatusBadge(r.status) + "</td>" +
        '<td class="num mono">' + dur + "</td>" +
        '<td class="num mono">' + ((r.candidates || []).length) + "</td>" +
        '<td><span class="engine-note ' + note.cls + '" title="' + esc(bindTitle) + '">' + esc(note.text) + "</span></td>" +
        '<td style="width:26px;text-align:right"><span class="engine-chev">' + icon("chevronRight", 13) + "</span></td>" +
      "</tr>" +
        (expanded ? '<tr class="engine-detail-row"><td colspan="6"><div class="engine-detail">' + engineDetailHtml(run, rt) + "</div></td></tr>" : "");
    }).join("");
    return '<div class="rl-section">' +
      '<div class="rl-section-head"><span class="rl-section-title">检索引擎执行状态</span>' +
      '<span class="muted small">点击行展开绑定说明与 Debug 详情 · GraphRAG / NebulaGraph 为全局绑定，非按知识库隔离</span></div>' +
      '<div class="rl-table"><table class="engine-table" aria-label="检索引擎执行状态">' +
      '<thead><tr><th>Route</th><th>Status</th><th class="num">Latency</th><th class="num">Candidates</th><th>Binding / Note</th><th></th></tr></thead>' +
      "<tbody>" + rows + "</tbody></table></div>" +
    "</div>";
  }

  function finalTabHtml(run) {
    var final = run.final || [];
    if (!final.length) {
      var failed = ROUTE_ORDER.some(function (rt) {
        var r = run.routes[rt];
        return r && (r.status === "failed" || r.status === "timeout");
      });
      return '<div class="empty"><div class="e-title">' + (failed ? "检索失败：已启用路线未能返回结果" : "检索成功但没有命中") + "</div>" +
        '<div class="e-desc">' + (failed
          ? "请检查对应服务状态，或切换为 Vector / Hybrid 策略后重试。失败原因保留在上方引擎状态中。"
          : "可尝试降低相似度阈值、提高 Top-K、关闭按文件名路由，或把策略切换为多路检索/Hybrid。") + "</div></div>";
    }
    var rerankHint = run.config.rerank
      ? "Rerank 重排（" + esc(rerankName()) + "）取 Top-" + esc(run.config.rerank_top_n)
      : (run.single_route_mode ? "单路原始顺序（已做阈值过滤）" : "RRF 融合顺序");
    var rows = final.map(function (item) {
      var cid = item.chunk_id || item.candidate_id;
      var route = item.source_route || "vector";
      var vecCand = routeCandidate(run, "vector", cid);
      var vecScore = vecCand && vecCand.score != null ? vecCand.score : null;
      var bm25Cand = routeCandidate(run, "bm25", cid);
      var bm25Score = bm25Cand && bm25Cand.score != null ? bm25Cand.score : null;
      var hasRrf = hasRrfScore(item.rrf_score);
      var meta = item.metadata || {};
      return '<tr class="result-row" data-chunk-id="' + esc(cid) + '" tabindex="0">' +
        '<td class="rank-cell">' + pad2(item.rank) + "</td>" +
        "<td><div class=\"result-content\">" + esc(item.content || "") + "</div>" +
        '<div class="result-source">' + routeDot(route) + "<span>" + esc(sourceText(item, route)) + "</span>" +
        ((route === "vector" || route === "bm25") && meta.id ? '<span class="mono">· ' + esc(meta.id) + "</span>" : "") +
        "</div></td>" +
        '<td class="score-cell' + (vecScore == null ? " none" : "") + '" title="' + esc(scoreTip("vector")) + '">' + (vecScore == null ? "—" : fmtNum(vecScore, 2)) + "</td>" +
        '<td class="score-cell' + (bm25Score == null ? " none" : "") + '" title="' + esc(scoreTip("bm25")) + '">' + (bm25Score == null ? "—" : fmtNum(bm25Score, 2)) + "</td>" +
        '<td class="score-cell' + (hasRrf ? "" : " none") + '" title="' + esc(scoreTip("rrf")) + '">' +
        (hasRrf ? '<span class="mono">' + fmtRRF(item.rrf_score) + "</span>" +
          (item.rrf_rank != null ? '<span class="muted small"> · #' + esc(item.rrf_rank) + "</span>" : "") : "—") + "</td>" +
        '<td class="score-cell wide' + (item.rerank_score != null ? "" : " none") + '" title="' + esc(scoreTip("rerank")) + '">' + (item.rerank_score != null ? fmtRerank(item.rerank_score) : "—") + "</td>" +
        '<td class="row-arrow">' + icon("chevronRight", 14) + "</td>" +
      "</tr>";
    }).join("");
    return '<div class="rl-caption"><span>最终顺序来源：<b>' + rerankHint + "。</b></span><span>各类分数按阶段分列，量纲不同、不可直接比较；点击行查看完整 Chunk 与分数轨迹。</span></div>" +
      '<div class="rl-table"><table class="results-table" aria-label="最终检索结果">' +
      "<thead><tr><th></th><th>Chunk / 来源文档</th>" +
      '<th class="num"><span class="th-score"><span class="rdot vector"></span>Vector IP <span class="hint-dot" title="' + esc(scoreTip("vector")) + '">?</span></span></th>' +
      '<th class="num"><span class="th-score"><span class="rdot bm25"></span>BM25 <span class="hint-dot" title="' + esc(scoreTip("bm25")) + '">?</span></span></th>' +
      '<th class="num"><span class="th-score">RRF 分 <span class="hint-dot" title="' + esc(scoreTip("rrf")) + '">?</span></span></th>' +
      '<th class="num"><span class="th-score">Rerank logit <span class="hint-dot" title="' + esc(scoreTip("rerank")) + '">?</span></span></th><th></th></tr></thead>' +
      "<tbody>" + rows + "</tbody></table></div>";
  }

  function rrfTabHtml(run) {
    var fused = run.fused || [];
    if (!fused.length) return '<div class="empty"><div class="e-title">没有融合结果</div><div class="e-desc">本次运行没有可融合的候选。</div></div>';
    if (run.single_route_mode) {
      var rows = fused.map(function (f) {
        var cid = f.chunk_id || f.candidate_id;
        return '<tr class="result-row" data-chunk-id="' + esc(cid) + '" tabindex="0">' +
          '<td class="rank-cell">' + pad2(f.rrf_rank || 1) + "</td>" +
          "<td><div class=\"result-content\">" + esc(f.content || "") + '</div><div class="result-source">' + routeDot(f.source_route || "vector") + "<span>" + esc(sourceText(f)) + "</span></div></td>" +
          '<td><div class="rrf-contribs"><span class="rrf-contrib">单路来源 ' + esc(routeLabel((run.contributing_routes || [])[0])) + " · 无 RRF 分</span></div></td>" +
          '<td class="score-cell none">—</td></tr>';
      }).join("");
      return '<div class="rl-caption"><span>单路线不进行 RRF 融合，按原始顺序去重，因此不显示 RRF 分数。</span></div>' +
        '<div class="rl-table"><table class="results-table"><thead><tr><th></th><th>候选</th><th>来源</th><th class="num">RRF 分</th></tr></thead><tbody>' + rows + "</tbody></table></div>";
    }
    var bodyRows = fused.map(function (f) {
      var cid = f.chunk_id || f.candidate_id;
      var contribs = (f.contributions || []).map(function (c) {
        return '<span class="rrf-contrib">' + routeDot(c.route) + " " + esc(routeLabel(c.route)) + " #" + c.rank + " · w=" + esc(c.weight) + " → " + Number(c.score).toFixed(5) + "</span>";
      }).join("");
      return '<tr class="result-row" data-chunk-id="' + esc(cid) + '" tabindex="0">' +
        '<td class="rank-cell">' + pad2(f.rrf_rank) + "</td>" +
        "<td><div class=\"result-content\">" + esc(f.content || "") + '</div><div class="result-source">' + routeDot(f.source_route || "vector") + "<span>" + esc(sourceText(f)) + "</span></div></td>" +
        '<td><div class="rrf-contribs">' + contribs + "</div></td>" +
        '<td class="score-cell' + (f.rrf_score != null ? "" : " none") + '" title="' + esc(scoreTip("rrf")) + '">' + fmtRRF(f.rrf_score) + "</td></tr>";
    }).join("");
    return '<div class="rl-caption"><span>贡献分 = <b>weight / (rrf_k + rank)</b>，当前 k = <span class="mono">' + esc(run.config.rrf_k) + "。</span></span><span>RRF 是名次融合分，不是相似度。</span></div>" +
      '<div class="rl-table"><table class="results-table" aria-label="融合 RRF 结果"><thead><tr><th></th><th>候选</th><th>来源贡献</th><th class="num">RRF 分</th></tr></thead><tbody>' + bodyRows + "</tbody></table></div>";
  }

  function rawTabHtml(run) {
    var rt = R.rawRoute || "vector";
    if (ROUTE_ORDER.indexOf(rt) === -1) rt = "vector";
    var r = run.routes[rt] || { status: "disabled", candidates: [], binding: {} };
    var subtabs = ROUTE_ORDER.map(function (x) {
      var rr = run.routes[x] || { status: "disabled", candidates: [] };
      var active = rt === x ? " active" : "";
      return '<button type="button" class="subtab' + active + '" data-raw-route="' + x + '" aria-pressed="' + (rt === x ? "true" : "false") + '">' +
        routeDot(x) + esc(routeLabel(x)) + routeStatusBadge(rr.status) +
        (rr.status === "ok" ? '<span class="mono muted">' + (rr.candidates || []).length + "</span>" : "") + "</button>";
    }).join("");
    var body = "";
    if (r.status === "disabled") {
      body = '<div class="raw-state"><div class="note">本次运行未启用 ' + esc(routeLabel(rt)) + " 路线。可在左侧策略中选择，或切换到 Hybrid 勾选后重新运行。</div></div>";
    } else if (r.status === "skipped") {
      body = '<div class="raw-state"><div class="insp-note">已跳过 ' + esc(routeLabel(rt)) + "：" + esc(r.skip_reason || "服务健康检查失败") + "</div></div>";
    } else if (r.status === "failed" || r.status === "timeout") {
      body = '<div class="raw-state"><div class="insp-error"><div class="ie-title">' + icon("alert", 13) + esc(routeLabel(rt)) + " " +
        esc(r.status === "timeout" ? "请求超时" : "失败") + "（" + fmtMs(r.latency_ms) + "）</div>" +
        "<div>" + esc(r.error || "未知错误") + "</div>" +
        '<button type="button" class="btn-link" data-copy-error="' + esc(r.error || "") + '">复制错误信息</button></div>' +
        '<div class="note top">失败路线不影响其余路线的结果；可在上方运行摘要与引擎状态中查看降级说明。</div></div>';
    } else if (r.status === "empty" || !(r.candidates || []).length) {
      body = '<div class="empty"><div class="e-title">' + esc(routeLabel(rt)) + ' 未返回候选</div><div class="e-desc">路线调用成功但结果为空；可放宽过滤条件或切换策略。</div></div>';
    } else {
      var rows = r.candidates.map(function (c) {
        var cid = c.chunk_id || c.candidate_id;
        var isVec = rt === "vector";
        var isBm25 = rt === "bm25";
        var scored = isVec || isBm25;
        var src = sourceText(c, rt);
        return '<tr class="result-row" data-chunk-id="' + esc(cid) + '" tabindex="0">' +
          '<td class="rank-cell">' + pad2(c.rank || 1) + "</td>" +
          '<td><div class="result-content clamp-3">' + esc(c.content || "") + "</div>" +
          '<div class="result-source">' + routeDot(rt) + "<span>" + esc(src) + "</span>" +
          (scored && c.metadata && c.metadata.id ? '<span class="mono">· ' + esc(c.metadata.id) + "</span>" : "") + "</div></td>" +
          '<td class="score-cell' + (scored ? "" : " none") + '" title="' + esc(isVec ? scoreTip("vector") : isBm25 ? scoreTip("bm25") : scoreTip("none")) + '">' + (scored ? fmtNum(c.score, 2) : "—") + "</td>" +
          '<td class="row-arrow">' + icon("chevronRight", 14) + "</td></tr>";
      }).join("");
      var debugHtml = "";
      if (rt === "nebula" && run.config.debug && r.debug) {
        debugHtml = '<details class="rl-debug"><summary><span class="chev">' + icon("chevronRight", 12) + "</span>Debug · 生成的 nGQL 与 Schema 摘要</summary>" +
          '<div class="rl-debug-body"><div class="rl-debug-label">Generated nGQL</div><pre class="code">' + esc(r.debug.generated_ngql || "") + "</pre>" +
          '<div class="rl-debug-label">Schema Excerpt</div><pre class="code">' + esc(r.debug.schema_excerpt || "") + "</pre></div></details>";
      } else if (rt === "nebula" && !run.config.debug) {
        debugHtml = '<div class="note top">Debug 详情未开启（左侧高级配置中启用「返回 Debug 详情」后可查看生成的 nGQL）。</div>';
      }
      body = '<div class="rl-caption"><span>' + esc(routeLabel(rt)) + " 路线的原始候选顺序，未经过 RRF 融合或 Rerank。</span>" +
        (rt === "vector" ? "" : "<span>图谱上下文没有相似度分数，显示 —。</span>") + "</div>" +
        '<div class="rl-table"><table class="results-table"><thead><tr><th></th><th>Chunk / 来源</th>' +
        '<th class="num">' + (rt === "vector" ? "Vector IP" : rt === "bm25" ? "BM25" : "Score") + "</th><th></th></tr></thead><tbody>" + rows + "</tbody></table></div>" + debugHtml;
    }
    return '<div class="subtabs">' + subtabs + "</div>" + body;
  }

  function buildMatrixRows(run) {
    var map = new Map();
    function get(cid) {
      if (!map.has(cid)) {
        map.set(cid, { cid: cid, content: "", source: "", sourceRoute: "vector", routeRanks: {}, rrfRank: null, rrfScore: null, rerankRank: null, rerankScore: null, finalRank: null });
      }
      return map.get(cid);
    }
    ROUTE_ORDER.forEach(function (rt) {
      var r = run.routes[rt];
      if (r && r.status === "ok") {
        (r.candidates || []).forEach(function (c, idx) {
          var cid = c.chunk_id || c.candidate_id;
          var row = get(cid);
          row.content = c.content;
          row.source = sourceText(c, rt);
          row.sourceRoute = rt;
          row.routeRanks[rt] = idx + 1;
        });
      }
    });
    (run.fused || []).forEach(function (f) {
      var cid = f.chunk_id || f.candidate_id;
      var row = get(cid);
      row.rrfRank = f.rrf_rank;
      row.rrfScore = f.rrf_score;
      if (!row.content) { row.content = f.content; row.source = sourceText(f); row.sourceRoute = f.source_route || row.sourceRoute; }
    });
    (run.reranked || []).forEach(function (x) {
      var row = get(x.chunk_id);
      row.rerankRank = x.rerank_rank;
      row.rerankScore = x.rerank_score;
    });
    (run.final || []).forEach(function (f) {
      var cid = f.chunk_id || f.candidate_id;
      var row = get(cid);
      row.finalRank = f.rank;
      if (hasRrfScore(f.rrf_score)) {
        row.rrfScore = f.rrf_score;
        if (f.rrf_rank != null) row.rrfRank = f.rrf_rank;
      }
      if (!row.content) { row.content = f.content; row.source = sourceText(f); row.sourceRoute = f.source_route || row.sourceRoute; }
    });
    return Array.from(map.values()).sort(function (a, b) {
      return (a.finalRank || 999) - (b.finalRank || 999) || (a.rrfRank || 999) - (b.rrfRank || 999);
    });
  }

  function matrixTabHtml(run) {
    var rows = buildMatrixRows(run);
    if (!rows.length) return '<div class="empty"><div class="e-title">没有可对比的候选</div><div class="e-desc">本次运行没有任何路线的候选结果。</div></div>';
    function rankCell(v) {
      return v != null ? '<span class="matrix-cell">#' + v + "</span>" : '<span class="matrix-dropped">—</span>';
    }
    var trs = rows.map(function (row) {
      var finalCls = "matrix-cell";
      if (row.finalRank == null) finalCls += " matrix-dropped";
      else if (row.rrfRank != null && row.finalRank !== row.rrfRank) finalCls += row.finalRank < row.rrfRank ? " matrix-up" : " matrix-down";
      return '<tr class="result-row" data-chunk-id="' + esc(row.cid) + '" tabindex="0">' +
        '<td class="wrap"><div style="font-size:12px;line-height:1.5;color:var(--text);display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden">' + esc(row.content) + "</div>" +
        '<div class="result-source">' + routeDot(row.sourceRoute) + "<span>" + esc(row.source) + '</span><span class="mono">· ' + esc(row.cid) + "</span></div></td>" +
        '<td class="num">' + rankCell(row.routeRanks.vector) + "</td>" +
        '<td class="num">' + rankCell(row.routeRanks.bm25) + "</td>" +
        '<td class="num">' + rankCell(row.routeRanks.graphrag) + "</td>" +
        '<td class="num">' + rankCell(row.routeRanks.nebula) + "</td>" +
        '<td class="num">' + rankCell(hasRrfScore(row.rrfScore) ? row.rrfRank : (run.single_route_mode ? null : row.rrfRank)) + "</td>" +
        '<td class="num">' + (hasRrfScore(row.rrfScore) ? '<span class="matrix-cell">' + fmtRRF(row.rrfScore) + "</span>" : '<span class="matrix-dropped">—</span>') + "</td>" +
        '<td class="num">' + rankCell(row.rerankRank) + "</td>" +
        '<td class="num">' + (row.rerankScore == null ? '<span class="matrix-dropped">—</span>' : '<span class="matrix-cell">' + fmtRerank(row.rerankScore) + "</span>") + "</td>" +
        '<td class="num">' + (row.finalRank != null ? '<span class="' + finalCls + '">#' + row.finalRank + "</span>" : '<span class="matrix-cell matrix-dropped">—</span>') + "</td>" +
      "</tr>";
    }).join("");
    return '<div class="rl-caption"><span>行 = 去重后的候选；列为各阶段名次与分数，<span class="mono">—</span> 表示未进入该阶段。</span><span>重排 Top-N 之外的候选保留在矩阵中，最终名次为 —；绿/黄表示最终名次相对 RRF 名次的升降。</span></div>' +
      '<div class="rl-table"><table class="results-table matrix-table" aria-label="多路检索对比矩阵"><thead><tr><th>候选</th><th class="num">Vector</th><th class="num">BM25</th><th class="num">GraphRAG</th><th class="num">NebulaGraph</th><th class="num">RRF #</th><th class="num">RRF 分</th><th class="num">Rerank #</th><th class="num">Rerank logit</th><th class="num">最终</th></tr></thead><tbody>' + trs + "</tbody></table></div>";
  }

  function runHtml(run) {
    var t = run.timings_ms || {};
    var cfg = run.config || {};
    var decision = run.router_decision || {};
    var selected = cfg.routes || decision.selected || [];
    var final = run.final || [];
    var failures = ROUTE_ORDER.filter(function (rt) {
      var r = run.routes[rt];
      return r && (r.status === "failed" || r.status === "timeout");
    });
    var counts = ROUTE_ORDER.map(function (rt) {
      return routeLabel(rt) + " " + (((run.routes[rt] || {}).candidates || []).length);
    }).join(" · ");
    var routerHtml = "";
    if (run.strategy === "auto") {
      var skipped = (decision.skipped || []).map(function (s) {
        return '<span class="router-skip">· ' + esc(routeLabel(s.route) || s.route) + " 已跳过：" + esc(s.reason) + "</span>";
      }).join(" ");
      routerHtml = '<div class="router-line"><span class="router-name">Auto</span><span>→ ' +
        esc(selected.map(routeLabel).join(" + ")) + "</span>" +
        '<span class="router-reason">· ' + esc(decision.reason || "") + "</span>" + skipped +
        '<button type="button" class="btn-link" data-action="override-auto">手动覆盖</button></div>';
    } else {
      routerHtml = '<div class="router-line"><span class="router-name">' + esc(strategyLabel(run.strategy)) + "</span><span>→ " +
        esc(selected.map(routeLabel).join(" + ") || "无") + "</span>" +
        '<span class="router-reason">· ' + esc(decision.reason || "") + "</span></div>";
    }
    var timingItems = [
      ["前处理", t.pre_retrieval], ["Embed", t.embedding], ["Vector", t.vector], ["BM25", t.bm25], ["GraphRAG", t.graphrag],
      ["Nebula", t.nebula], ["RRF", t.rrf], ["Rerank", t.rerank]
    ].filter(function (x) { return x[1] != null && x[1] > 0; }).map(function (x) {
      return "<span><b>" + esc(x[0]) + "</b> " + fmtMs(x[1]) + "</span>";
    }).join("");
    var alertHtml = "";
    if (failures.length) {
      var names = failures.map(function (rt) {
        return routeLabel(rt) + (run.routes[rt].status === "timeout" ? " 超时" : " 失败");
      }).join("、");
      if (final.length) {
        alertHtml = '<div class="alert-line warn">' + icon("alert", 14) + "<span><b>部分路线降级</b>：" + esc(names) + "。以下结果来自其余可用路线，失败原因保留在引擎状态中。</span></div>";
      } else {
        alertHtml = '<div class="alert-line err">' + icon("alert", 14) + "<span><b>检索未返回结果</b>：" + esc(names) + "，且没有其余可用路线。请检查服务或切换为 Vector / Hybrid。</span></div>";
      }
    } else if (!final.length && run.strategy !== "initial") {
      alertHtml = '<div class="alert-line warn">' + icon("info", 14) + "<span><b>检索成功但没有命中</b>：没有候选通过当前过滤条件。可降低相似度阈值、提高 Top-K 或切换为多路检索。</span></div>";
    }
    var matrixCount = buildMatrixRows(run).length;
    var finalCountText = cfg.rerank ? ("重排 " + final.length) : (run.single_route_mode ? ("最终 " + final.length) : ("未重排 · 最终 " + final.length));
    var tabs = [
      ["final", "最终结果", final.length],
      ["rrf", "融合 RRF", (run.fused || []).length],
      ["raw", "各路原始结果", ROUTE_ORDER.length],
      ["matrix", "对比矩阵", matrixCount]
    ].map(function (tb) {
      return '<button type="button" role="tab" aria-selected="' + (R.tab === tb[0] ? "true" : "false") + '" class="tab' + (R.tab === tb[0] ? " active" : "") + '" data-rl-tab="' + tb[0] + '">' +
        esc(tb[1]) + '<span class="count">' + tb[2] + "</span></button>";
    }).join("");
    var tabBody;
    if (R.tab === "rrf") tabBody = rrfTabHtml(run);
    else if (R.tab === "raw") tabBody = rawTabHtml(run);
    else if (R.tab === "matrix") tabBody = matrixTabHtml(run);
    else tabBody = finalTabHtml(run);

    return '<div class="run-head">' +
      '<div class="run-top">' +
        '<h2 class="run-query">' + esc(run.query) + "</h2>" +
        '<div class="run-actions">' +
          '<button type="button" class="btn btn-sm" data-action="open-trace">' + icon("activity", 13) + "Trace Detail</button>" +
          '<button type="button" class="btn btn-sm" data-action="compare">对比</button>' +
          '<button type="button" class="btn btn-sm btn-ghost" data-action="copy-config">' + icon("copy", 13) + "复制配置</button>" +
        "</div>" +
      "</div>" +
      '<div class="run-meta">' +
        '<span class="rl-strategy-tag">' + esc(strategyLabel(run.strategy)) + "</span>" +
        '<span>KB <span class="mono">' + esc(run.kb) + "</span></span>" +
        '<span class="mono">' + esc(run.created_at) + "</span>" +
        '<span class="mono">#' + esc(run.run_id) + "</span>" +
        '<span>总耗时 <span class="mono" style="color:var(--text-secondary)">' + fmtMs(t.total) + "</span></span>" +
        '<button type="button" class="btn-link muted" data-action="toggle-timings">' + (R.timingsOpen ? "收起耗时明细" : "耗时明细") + "</button>" +
      "</div>" +
      '<div class="timings-row"' + (R.timingsOpen ? "" : " hidden") + "><span><b>总耗时</b> " + fmtMs(t.total) + "</span>" + timingItems + "</div>" +
      '<div class="run-stats">候选：' + esc(counts) + ' <span class="arrow">→</span> 融合 ' + (run.fused || []).length +
        ' <span class="arrow">→</span> ' + esc(finalCountText) + "</div>" +
      routerHtml +
    "</div>" +
    alertHtml +
    engineTableHtml(run) +
    '<div class="rl-section">' +
      '<div class="tabs" role="tablist" aria-label="检索结果标签">' + tabs + "</div>" +
      '<div class="tab-body" role="tabpanel" style="padding-top:12px">' + tabBody + "</div>" +
    "</div>";
  }

  function renderResults() {
    var box = document.getElementById("rlResults");
    if (!box) return;
    if (!R.config) {
      box.innerHTML = configStateHtml();
      return;
    }
    if (R.running) {
      box.innerHTML = runningHtml();
      return;
    }
    if (R.runError) {
      box.innerHTML = runErrorHtml();
      return;
    }
    if (!R.run) {
      box.innerHTML = initialHtml();
      return;
    }
    box.innerHTML = runHtml(R.run);
  }

  function renderAll() {
    if (!pageEl) return;
    renderConfig();
    renderHistory();
    renderResults();
  }

  /* ========================================================================
     Chunk Inspector（右侧滑出）
     ======================================================================== */
  function closeInspector() {
    R.inspectorCid = "";
    var root = document.getElementById("sheetRoot");
    if (root) root.innerHTML = "";
  }

  function scoreTraceHtml(run, item, cid) {
    var rr = routeRanksFor(run, cid);
    var fused = (run.fused || []).find(function (f) { return (f.chunk_id != null ? f.chunk_id : f.candidate_id) === cid; });
    var reranked = (run.reranked || []).find(function (x) { return x.chunk_id === cid; });
    var finalItem = (run.final || []).find(function (f) { return (f.chunk_id != null ? f.chunk_id : f.candidate_id) === cid; });
    var rows = [];
    if (rr.vector != null) {
      var vc = routeCandidate(run, "vector", cid);
      rows.push({
        stage: "原始召回",
        source: '<span class="st-source">' + routeDot("vector") + "Vector #" + rr.vector + "</span>",
        score: "IP " + fmtNum(vc ? vc.score : null, 2),
        note: embeddingName() + " · 归一化向量内积 ≈ 余弦"
      });
    }
    if (rr.bm25 != null) {
      var bc = routeCandidate(run, "bm25", cid);
      rows.push({
        stage: "原始召回",
        source: '<span class="st-source">' + routeDot("bm25") + "BM25 #" + rr.bm25 + "</span>",
        score: "BM25 " + fmtNum(bc ? bc.score : null, 2),
        note: "词项匹配分，未归一化，不与 Vector IP 比较"
      });
    }
    if (rr.graphrag != null) {
      rows.push({ stage: "原始召回", source: '<span class="st-source">' + routeDot("graphrag") + "GraphRAG #" + rr.graphrag + "</span>", score: "—", note: "图谱上下文 · 全局 " + globalGraphKb() + " · 无分数" });
    }
    if (rr.nebula != null) {
      rows.push({ stage: "原始召回", source: '<span class="st-source">' + routeDot("nebula") + "NebulaGraph #" + rr.nebula + "</span>", score: "—", note: "图谱上下文 · 全局 space " + nebulaSpace() + " · 无分数" });
    }
    var rrfItem = fused && hasRrfScore(fused.rrf_score) ? fused : (finalItem && hasRrfScore(finalItem.rrf_score) ? finalItem : null);
    if (rrfItem) {
      var contrib = (rrfItem.contributions || []).map(function (c) {
        return esc(routeLabel(c.route)) + " #" + c.rank + " · w=" + esc(c.weight) + " → " + Number(c.score).toFixed(5);
      }).join("<br>");
      rows.push({
        stage: "融合 RRF",
        source: "RRF #" + (rrfItem.rrf_rank != null ? rrfItem.rrf_rank : "—") + (contrib ? '<span class="st-note">' + contrib + "</span>" : ""),
        score: fmtRRF(rrfItem.rrf_score),
        note: "weight / (rrf_k + rank)，不是相似度"
      });
    }
    if (reranked) {
      rows.push({ stage: "重排", source: "Rerank #" + reranked.rerank_rank, score: fmtRerank(reranked.rerank_score), note: "cross-encoder logit，未归一化、可能为负" });
    }
    if (finalItem) {
      rows.push({ stage: "最终", source: "Final #" + finalItem.rank, score: "—", note: "最终送入生成阶段的顺序" });
    }
    if (!rows.length) return '<div class="note">该候选没有可展示的分数轨迹。</div>';
    return '<table class="score-trace"><thead><tr><th>阶段</th><th>来源 / 说明</th><th class="num">分数</th></tr></thead><tbody>' +
      rows.map(function (r) {
        return "<tr><td>" + esc(r.stage) + "</td><td>" + r.source + (r.note ? '<span class="st-note">' + esc(r.note) + "</span>" : "") + '</td><td class="num">' + esc(r.score) + "</td></tr>";
      }).join("") + "</tbody></table>";
  }

  function openInspector(cid) {
    var run = R.run;
    if (!run) return;
    var item = findCandidate(run, cid);
    if (!item) {
      ui.toast("未找到该候选", "warn");
      return;
    }
    var cidReal = item.chunk_id != null ? item.chunk_id : item.candidate_id;
    R.inspectorCid = cidReal;
    var rr = routeRanksFor(run, cidReal);
    var fused = (run.fused || []).find(function (f) { return (f.chunk_id != null ? f.chunk_id : f.candidate_id) === cidReal; });
    var finalItem = (run.final || []).find(function (f) { return (f.chunk_id != null ? f.chunk_id : f.candidate_id) === cidReal; });
    var route = item.source_route || (rr.vector != null ? "vector" : rr.bm25 != null ? "bm25" : rr.graphrag != null ? "graphrag" : rr.nebula != null ? "nebula" : "vector");
    var rankLabel = finalItem ? "最终 #" + pad2(finalItem.rank) : fused ? "RRF #" + pad2(fused.rrf_rank) : "原始 #" + pad2(item.rank || 1);
    var meta = item.metadata || {};
    var isVec = route === "vector";
    var isBm25 = route === "bm25";
    var embedHtml = isVec
      ? '<dl class="kv-list">' +
          "<dt>嵌入模型</dt><dd>" + esc(embeddingName()) + "</dd>" +
          '<dt>维度</dt><dd class="mono">' + esc(embeddingDims()) + "</dd>" +
          "<dt>归一化</dt><dd>是（IP ≈ 余弦）</dd>" +
          '<dt>Milvus 主键</dt><dd class="mono">' + esc(cidReal) + "</dd>" +
          '<dt>Collection</dt><dd class="mono">' + esc(run.kb) + "</dd>" +
        '</dl><div class="note top">向量不在前端重算，仅展示元数据；图谱路线不是向量库文档，不显示 Embedding。</div>'
      : isBm25
        ? '<dl class="kv-list">' +
            "<dt>检索方式</dt><dd>BM25 词项匹配</dd>" +
            '<dt>Milvus 主键</dt><dd class="mono">' + esc(cidReal) + "</dd>" +
            '<dt>Collection</dt><dd class="mono">' + esc(run.kb) + "</dd>" +
          '</dl><div class="note top">BM25 不经过 Embedding，分数与 Vector IP 量纲不同。</div>'
        : '<div class="note">图谱上下文不是向量库文档，没有 Embedding 信息。</div>';
    var ngqlHtml = (route === "nebula" && item.ngql && run.config.debug)
      ? '<section class="insp-section"><div class="insp-label">生成的 nGQL</div><pre class="code">' + esc(item.ngql) + "</pre></section>"
      : "";
    var html =
      '<div class="rl-overlay" data-rl-sheet-overlay>' +
        '<aside class="rl-sheet" role="dialog" aria-modal="true" aria-label="Chunk 详情">' +
          '<div class="rl-sheet-head">' +
            '<div style="min-width:0">' +
              '<div class="rl-sheet-kicker">' + esc(rankLabel) + ' <span class="muted">·</span> ' + routeDot(route) + " " + esc(routeLabel(route)) + "</div>" +
              '<h3 class="rl-sheet-title">' + esc(sourceText(item, route)) + "</h3>" +
              '<div class="rl-sheet-meta"><span class="mono">' + esc(cidReal) + "</span></div>" +
            "</div>" +
            '<button type="button" class="icon-btn rl-sheet-close" data-rl-sheet-close aria-label="关闭详情">' + icon("close") + "</button>" +
          "</div>" +
          '<div class="rl-sheet-body">' +
            '<section class="insp-section first"><div class="insp-label">完整 Chunk</div><div class="rl-chunk-full">' + esc(item.content || "") + "</div></section>" +
            '<section class="insp-section"><div class="insp-label">分数轨迹 <span class="section-meta">不可跨阶段比较</span></div>' + scoreTraceHtml(run, item, cidReal) + "</section>" +
            '<section class="insp-section"><div class="insp-label">Embedding</div>' + embedHtml + "</section>" +
            '<section class="insp-section"><div class="insp-label">Metadata <button type="button" class="copy-code" data-copy-meta>复制 JSON</button></div>' +
              '<pre class="code">' + esc(JSON.stringify(meta, null, 2)) + "</pre>" +
            "</section>" +
            ngqlHtml +
          "</div>" +
        "</aside>" +
      "</div>";
    var root = ensureSheetRoot();
    root.innerHTML = html;
    var metaJson = JSON.stringify(meta, null, 2);
    var sheet = root.querySelector(".rl-sheet");
    if (sheet) {
      sheet.addEventListener("click", function (event) {
        if (event.target.closest("[data-rl-sheet-close]")) { closeInspector(); return; }
        if (event.target.closest("[data-copy-meta]")) ui.copyWithToast(metaJson, "Metadata 已复制");
      });
    }
    var overlay = root.querySelector("[data-rl-sheet-overlay]");
    if (overlay) {
      overlay.addEventListener("mousedown", function (event) {
        if (event.target === overlay) closeInspector();
      });
    }
  }

  /* ========================================================================
     对比运行
     ======================================================================== */
  function openCompare() {
    var a = R.run;
    if (!a) return;
    var kb = a.kb || (R.form && R.form.kb);
    var stored = util.storage.get(historyKey(kb), []);
    if (!Array.isArray(stored)) stored = [];
    var otherRaw = null;
    for (var i = 0; i < stored.length; i += 1) {
      if (stored[i] && stored[i].run_id && stored[i].run_id !== a.run_id) {
        otherRaw = stored[i];
        break;
      }
    }
    if (!otherRaw) {
      ui.toast("需要至少两次同知识库运行记录才能对比，请再运行一次检索。", "warn");
      return;
    }
    var b;
    try {
      b = normalizeRun(otherRaw, kb);
    } catch (err) {
      ui.toast("参考运行记录解析失败", "err");
      return;
    }
    var ids = [];
    (a.final || []).forEach(function (x) { var id = x.chunk_id || x.candidate_id; if (ids.indexOf(id) === -1) ids.push(id); });
    (b.final || []).forEach(function (x) { var id = x.chunk_id || x.candidate_id; if (ids.indexOf(id) === -1) ids.push(id); });
    var mapA = new Map((a.final || []).map(function (x) { return [x.chunk_id || x.candidate_id, x]; }));
    var mapB = new Map((b.final || []).map(function (x) { return [x.chunk_id || x.candidate_id, x]; }));
    var inter = 0;
    ids.forEach(function (id) { if (mapA.has(id) && mapB.has(id)) inter += 1; });
    var jaccard = ids.length ? Math.round(inter / ids.length * 100) + "%" : "—";

    var cfgRows = [
      ["策略", strategyLabel(a.strategy), strategyLabel(b.strategy)],
      ["启用路线", (a.config.routes || []).map(routeLabel).join(" + ") || "无", (b.config.routes || []).map(routeLabel).join(" + ") || "无"],
      ["Top-K / 阈值", a.config.top_k + " / " + a.config.score_threshold, b.config.top_k + " / " + b.config.score_threshold],
      ["Rerank", a.config.rerank ? "开 · Top-" + a.config.rerank_top_n : "关", b.config.rerank ? "开 · Top-" + b.config.rerank_top_n : "关"],
      ["RRF k", a.single_route_mode ? "—" : String(a.config.rrf_k), b.single_route_mode ? "—" : String(b.config.rrf_k)],
      ["Multi-Query", a.config.multi_query ? "开" : "关", b.config.multi_query ? "开" : "关"],
      ["最终条数", String((a.final || []).length), String((b.final || []).length)],
      ["总耗时", fmtMs(a.timings_ms && a.timings_ms.total), fmtMs(b.timings_ms && b.timings_ms.total)]
    ].map(function (row) {
      var diff = row[1] !== row[2];
      return '<tr' + (diff ? ' class="diff"' : "") + "><td>" + esc(row[0]) + '</td><td class="mono">' + esc(row[1]) + '</td><td class="mono">' + esc(row[2]) + "</td></tr>";
    }).join("");

    var itemRows = ids.map(function (id) {
      var x = mapA.get(id);
      var y = mapB.get(id);
      var src = findCandidate(a, id) || findCandidate(b, id) || x || y || {};
      var text = truncate(String(src.content || "").replace(/\s+/g, " "), 46);
      var ra = x ? x.rank : null;
      var rb = y ? y.rank : null;
      var delta = '<span class="muted">—</span>';
      if (ra != null && rb != null) {
        if (ra === rb) delta = '<span class="muted">—</span>';
        else if (ra < rb) delta = '<span class="matrix-up">↑ ' + (rb - ra) + "</span>";
        else delta = '<span class="matrix-down">↓ ' + (ra - rb) + "</span>";
      } else if (ra != null) {
        delta = '<span class="matrix-up">新增</span>';
      } else {
        delta = '<span class="matrix-down">移出</span>';
      }
      return "<tr><td><div style=\"font-size:12px;line-height:1.5;color:var(--text)\">" + esc(text) + "</div>" +
        '<div class="mono muted" style="font-size:10.5px;margin-top:2px">' + esc(id) + "</div></td>" +
        '<td class="mono">' + (ra != null ? "#" + ra : "—") + '</td><td class="mono">' + (rb != null ? "#" + rb : "—") + "</td><td>" + delta + "</td></tr>";
    }).join("");

    var bodyHtml =
      '<div class="rl-compare-note">A = 当前运行，B = 参考运行（同知识库最近一次其他运行）。对比在浏览器端基于结构化 Run 计算，不新增后端接口；最终集合 Top-K 的 Jaccard 重合度 <b class="mono">' + esc(jaccard) + "</b>（交集 " + inter + " / 并集 " + ids.length + "）。</div>" +
      '<div class="rl-compare-runs">' +
        '<div><div class="muted small">A · ' + esc(a.run_id) + " · " + esc(strategyLabel(a.strategy)) + '</div><div class="rl-compare-q">' + esc(a.query) + "</div></div>" +
        '<div><div class="muted small">B · ' + esc(b.run_id) + " · " + esc(strategyLabel(b.strategy)) + '</div><div class="rl-compare-q">' + esc(b.query) + "</div></div>" +
      "</div>" +
      '<div class="insp-label" style="margin-bottom:6px">配置差异 <span class="section-meta">高亮行表示配置不同</span></div>' +
      '<div class="rl-table" style="margin-bottom:16px"><table class="rl-compare-table"><thead><tr><th>配置项</th><th>A</th><th>B</th></tr></thead><tbody>' + cfgRows + "</tbody></table></div>" +
      '<div class="insp-label" style="margin-bottom:6px">最终结果名次变化 <span class="section-meta">' + ids.length + ' 个候选</span></div>' +
      '<div class="rl-table"><table class="rl-compare-table"><thead><tr><th>候选</th><th>A 名次</th><th>B 名次</th><th>变化</th></tr></thead><tbody>' + itemRows + "</tbody></table></div>";

    var bodyEl = document.createElement("div");
    bodyEl.innerHTML = bodyHtml;
    ui.openDialog({
      title: "对比运行",
      sub: "策略 / 参数差异、最终结果集合重合度与逐条名次变化",
      size: "lg",
      className: "modal-compare",
      body: bodyEl,
      actions: [{ label: "关闭", id: "rlCompareClose", onClick: function (close) { close("cancel"); return false; } }]
    });
  }

  /* ========================================================================
     事件处理
     ======================================================================== */
  function handleKbSelectChange(value) {
    if (!value) return;
    if (store.state.kbs.indexOf(value) === -1) return;
    if (store.state.selectedKb === value) {
      R.form.kb = value;
      loadHistory().then(function () {
        renderConfig();
        renderHistory();
        renderResults();
      });
      return;
    }
    store.selectKb(value);
  }

  function onClick(event) {
    var sample = event.target.closest("[data-sample]");
    if (sample) {
      R.form.query = sample.getAttribute("data-sample") || "";
      var ta = document.getElementById("rlQuery");
      if (ta) { ta.value = R.form.query; ta.focus(); }
      clearFieldErrors();
      syncUrlSoon();
      return;
    }
    var actionEl = event.target.closest("[data-action]");
    if (actionEl) {
      var action = actionEl.getAttribute("data-action");
      if (action === "run") { runSearch(); return; }
      if (action === "reload-config") { loadConfig(true); return; }
      if (action === "try-demo") {
        actionEl.disabled = true;
        store.enableDemo().then(function () {
          R.config = null;
          R.form = null;
          R.run = null;
          R.runError = "";
          R.activeRunId = "";
          loadConfig(true);
        }, function () {
          actionEl.disabled = false;
        });
        return;
      }
      if (action === "run-example") {
        if (!R.sampleQueries.length) return;
        R.form.query = R.sampleQueries[0];
        R.form.strategy = "auto";
        renderConfig();
        runSearch();
        return;
      }
      if (action === "toggle-timings") { R.timingsOpen = !R.timingsOpen; renderResults(); return; }
      if (action === "copy-config") {
        var payload = R.run
          ? { run_id: R.run.run_id, kb: R.run.kb, query: R.run.query, strategy: R.run.strategy, config: R.run.config }
          : (R.form ? buildPayload(R.form) : {});
        ui.copyWithToast(JSON.stringify(payload, null, 2), "配置已复制");
        return;
      }
      if (action === "compare") { openCompare(); return; }
      if (action === "open-trace") {
        if (!R.run) {
          ui.toast("当前没有可回放的运行记录", "warn");
          return;
        }
        router.navigate("#/traces/" + encodeURIComponent(R.run.run_id));
        return;
      }
      if (action === "override-auto") {
        if (!R.run) return;
        var selected = (R.run.router_decision && R.run.router_decision.selected) || [];
        R.form.strategy = "hybrid";
        ROUTE_ORDER.forEach(function (rt) { R.form.hybridRoutes[rt] = selected.indexOf(rt) !== -1; });
        renderConfig();
        ui.toast("已切换为手动 Hybrid 配置（仅影响下一次运行，不修改默认策略）", "ok");
        syncUrlSoon();
        return;
      }
      if (action === "fallback-vector") {
        R.form.strategy = "vector";
        renderConfig();
        runSearch();
        return;
      }
      if (action === "copy-error") {
        ui.copyWithToast(actionEl.getAttribute("data-copy-error") || "", "错误信息已复制");
        return;
      }
    }
    var tabBtn = event.target.closest("[data-rl-tab]");
    if (tabBtn) { R.tab = tabBtn.getAttribute("data-rl-tab"); renderResults(); return; }
    var rawBtn = event.target.closest("[data-raw-route]");
    if (rawBtn) { R.rawRoute = rawBtn.getAttribute("data-raw-route"); renderResults(); return; }
    var engineRow = event.target.closest("[data-engine-toggle]");
    if (engineRow) {
      var rt = engineRow.getAttribute("data-engine-toggle");
      R.expandedRoutes[rt] = !R.expandedRoutes[rt];
      renderResults();
      return;
    }
    var histBtn = event.target.closest("[data-history-run]");
    if (histBtn) {
      restoreRun(histBtn.getAttribute("data-history-run"));
      return;
    }
    var row = event.target.closest("tr.result-row[data-chunk-id]");
    if (row) {
      openInspector(row.getAttribute("data-chunk-id"));
    }
  }

  function onChange(event) {
    var t = event.target;
    if (t.name === "rlStrategy") {
      if (R.running) return;
      R.form.strategy = t.value;
      renderConfig();
      syncUrlSoon();
      return;
    }
    if (t.id === "rlRerank") {
      R.form.rerank = t.checked;
      var topN = document.getElementById("rlRerankTopN");
      if (topN) topN.disabled = !t.checked || R.running;
      syncUrlSoon();
      return;
    }
    if (t.id === "rlMultiQuery" || t.id === "rlRouteQuery" || t.id === "rlDebug") {
      if (t.id === "rlMultiQuery") R.form.multi_query = t.checked;
      if (t.id === "rlRouteQuery") R.form.route_query_by_file = t.checked;
      if (t.id === "rlDebug") R.form.debug = t.checked;
      var count = [R.form.multi_query, R.form.route_query_by_file, R.form.debug].filter(Boolean).length;
      var el = document.getElementById("advCount");
      if (el) el.textContent = count + " / 3 项开启";
      syncUrlSoon();
      return;
    }
    if (t.hasAttribute("data-hybrid-route")) {
      var rt = t.getAttribute("data-hybrid-route");
      R.form.hybridRoutes[rt] = t.checked;
      var wi = pageEl.querySelector('[data-weight="' + rt + '"]');
      if (wi) wi.disabled = !t.checked;
      syncUrlSoon();
      return;
    }
    if (t.hasAttribute("data-weight")) {
      var wrt = t.getAttribute("data-weight");
      R.form.weights[wrt] = t.value;
      syncUrlSoon();
      return;
    }
    if (t.id === "rlKb") {
      handleKbSelectChange(t.value);
      return;
    }
    if (["rlQuery", "rlTopK", "rlThreshold", "rlRerankTopN", "rlRrfK"].indexOf(t.id) !== -1) {
      readCfgFromForm();
      syncUrlSoon();
    }
  }

  function onInput(event) {
    var t = event.target;
    if (t.id === "rlQuery") {
      R.form.query = t.value;
      syncUrlSoon();
    } else if (t.id === "rlTopK") {
      R.form.top_k = t.value;
    } else if (t.id === "rlThreshold") {
      R.form.score_threshold = t.value;
    } else if (t.id === "rlRerankTopN") {
      R.form.rerank_top_n = t.value;
    } else if (t.id === "rlRrfK") {
      R.form.rrf_k = t.value;
    } else if (t.hasAttribute("data-weight")) {
      R.form.weights[t.getAttribute("data-weight")] = t.value;
    }
    if (t.id === "rlTopK" || t.id === "rlThreshold" || t.id === "rlRerankTopN" || t.id === "rlRrfK" || t.hasAttribute("data-weight")) {
      persistForm();
    }
  }

  function onKeydown(event) {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && event.target && event.target.id === "rlQuery") {
      event.preventDefault();
      if (!R.running) runSearch();
      return;
    }
    if (event.key !== "Enter") return;
    var row = event.target.closest && event.target.closest("tr.result-row[data-chunk-id]");
    if (row) {
      event.preventDefault();
      openInspector(row.getAttribute("data-chunk-id"));
      return;
    }
    var engineRow = event.target.closest && event.target.closest("[data-engine-toggle]");
    if (engineRow) {
      event.preventDefault();
      var rt = engineRow.getAttribute("data-engine-toggle");
      R.expandedRoutes[rt] = !R.expandedRoutes[rt];
      renderResults();
    }
  }

  function onGlobalKeydown(event) {
    if (event.key !== "Escape") return;
    if (document.querySelector("#modalRoot .modal-backdrop")) return;
    if (document.querySelector("#sheetRoot .rl-overlay")) closeInspector();
  }

  /* ========================================================================
     初始化 / 生命周期
     ======================================================================== */
  function init() {
    pageEl = document.getElementById("page-retrieval");
    if (!pageEl) return;
    renderPageShell();
    pageEl.addEventListener("click", onClick);
    pageEl.addEventListener("change", onChange);
    pageEl.addEventListener("input", onInput);
    pageEl.addEventListener("keydown", onKeydown);
    document.addEventListener("keydown", onGlobalKeydown);

    store.on("kb", function () {
      if (!R.config) return;
      var kb = store.state.selectedKb || (store.state.kbs[0] || "");
      if (R.form && R.form.kb !== kb) {
        handleKbChanged(kb);
      } else {
        syncKbOptions();
      }
      // 当从全局切换器改选 KB 时，若当前运行属于旧 KB 则清除
      if (R.run && R.run.kb !== kb) {
        resetRunState();
        loadHistory().then(function () {
          renderHistory();
          renderResults();
        });
      }
    });
    store.on("kbs", function () {
      if (!R.config || !R.form) return;
      var kbs = store.state.kbs || [];
      if (R.form.kb && kbs.length && kbs.indexOf(R.form.kb) === -1) {
        var next = store.state.selectedKb && kbs.indexOf(store.state.selectedKb) !== -1 ? store.state.selectedKb : kbs[0];
        handleKbChanged(next);
        return;
      }
      if (!R.form.kb) {
        var nextKb = store.state.selectedKb || kbs[0] || "";
        if (nextKb) {
          R.form.kb = nextKb;
          loadHistory().then(function () {
            renderConfig();
            renderHistory();
            renderResults();
          });
          return;
        }
      }
      syncKbOptions();
    });
  }

  function show(route) {
    if (!pageEl) return;
    if (!R.config) {
      if (route) R.pendingRoute = route;
      if (!R.configLoading && !R.config) loadConfig(false);
      else if (R.configError) renderAll();
      return;
    }
    if (route) applyRouteParams(route);
    if (!R.form) R.form = restoreForm(R.config, store.state.selectedKb || (store.state.kbs[0] || ""));
    if (!R.form.kb) R.form.kb = store.state.selectedKb || (store.state.kbs[0] || "");
    persistForm();
    loadHistory().then(function () {
      renderAll();
      syncUrlSoon();
    });
  }

  RS.retrievalPage = {
    init: init,
    show: show
  };
})(typeof window !== "undefined" ? window : globalThis);
