/* RAG Studio · 尚未接入的页面占位（Retrieval Lab / Observability / Evaluation） */
(function (global) {
  "use strict";

  var RS = global.RagStudio = global.RagStudio || {};
  var util = RS.util;
  var store = RS.store;
  var router = RS.router;

  var esc = util.escapeHtml;
  var icon = util.icon;

  var PAGES = {
    retrieval: {
      icon: "retrieval",
      title: "Retrieval Lab",
      status: "下一阶段接入",
      desc: "把 Query 经过 Embedding、三路召回（Vector / GraphRAG / NebulaGraph）、RRF 融合与 Rerank 的完整过程摊开呈现，并支持按需切换检索策略。",
      planned: [
        "Query Playground：左查询与参数、右结果区，支持 Auto / Vector / GraphRAG / NebulaGraph / Hybrid 策略",
        "路线状态卡：逐路状态、耗时、候选数、错误与降级；GraphRAG / NebulaGraph 标注全局绑定",
        "结果标签页：最终结果、融合 RRF、各路原始结果与对比矩阵；分数按来源区分，不跨空间比较",
        "运行历史与对比：本地保存运行记录，支持参数差异与 Top-K 重合度对比",
        "Trace Detail：基于运行结果生成 Trace 树与 Span Inspector"
      ],
      deps: [
        "GET /api/retrieval/config — 路线注册表、默认参数、模型与切分配置",
        "POST /api/retrieval/run — 返回候选、RRF、rerank、耗时与路由决策的结构化 Run"
      ]
    },
    traces: {
      icon: "activity",
      title: "Observability",
      status: "待接入",
      desc: "查看请求链路、阶段耗时、检索日志与错误分析。当前版本尚未提供 trace 持久化与查询接口。",
      planned: [
        "Request Traces 列表与 Trace Detail（Tree + Span Inspector：Overview / Input / Output / Metadata / Error）",
        "Latency & Token Usage：延迟分位数与 token 用量（未接入时显示 —，不估算冒充真实值）",
        "Retrieval Logs 与 Error Analysis：按阶段/路线聚合错误与近期样例",
        "手动诊断入口：POST /api/trace 会重跑检索 + LLM，仅在人工明确确认后调用"
      ],
      deps: [
        "GET /api/traces、GET /api/traces/{id} — 服务端 trace 持久化（v2）",
        "前端本地采集 trace（v1）将在 Retrieval Lab 接入时一并落地"
      ]
    },
    evaluation: {
      icon: "evaluation",
      title: "Evaluation",
      status: "待接入",
      desc: "面向检索与生成的评估闭环：数据集、指标卡与实验 A/B 对比。当前后端尚未接入评估运行器。",
      planned: [
        "Datasets：评估集列表、JSONL/CSV 导入与条目编辑",
        "Runs / Experiments：检索参数、切分与模型配置快照",
        "Metrics：Recall@K、Precision@K、MRR、NDCG 与 Faithfulness / Answer Relevance",
        "Comparison：配置差异、指标增量与逐查询明细"
      ],
      deps: [
        "GET/POST /api/eval/datasets、POST /api/eval/runs、GET /api/eval/runs/{id}"
      ]
    }
  };

  var pageEl = null;

  function render(route) {
    if (!pageEl) return;
    var key = route && route.page;
    var page = PAGES[key] || PAGES.retrieval;
    var params = (route && route.params) || {};
    var kb = params.kb || store.state.selectedKb || "";
    var file = params.file || "";

    var contextHtml = "";
    if (kb) {
      contextHtml = '<div class="placeholder-context">' +
        "<span>当前知识库</span><span class=\"mono-chip\">" + esc(kb) + "</span>" +
        (file ? "<span>·</span><span>上下文文件</span><span class=\"mono-chip\">" + esc(file) + "</span>" : "") +
        "</div>";
    }

    var plannedHtml = page.planned.map(function (item) {
      return "<li>" + esc(item) + "</li>";
    }).join("");

    var depsHtml = page.deps.join("\n");

    pageEl.innerHTML =
      '<div class="placeholder-wrap">' +
        '<div class="placeholder-card">' +
          '<div class="placeholder-head">' +
            '<div class="ph-icon" aria-hidden="true">' + icon(page.icon, 18) + "</div>" +
            "<div>" +
              '<h1>' + esc(page.title) + "</h1>" +
              '<p class="ph-sub">本模块尚未接入 · ' + esc(page.status) + "</p>" +
            "</div>" +
            '<span class="spacer"></span>' +
            '<span class="badge-status muted"><span class="dot"></span>' + esc(page.status) + "</span>" +
          "</div>" +
          '<p>' + esc(page.desc) + "</p>" +
          contextHtml +
          '<ul class="placeholder-list">' + plannedHtml + "</ul>" +
          '<div class="placeholder-dep">' +
            '<div class="label">依赖接口</div>' +
            '<pre class="code">' + esc(depsHtml) + "</pre>" +
          "</div>" +
          '<div class="placeholder-actions">' +
            '<button type="button" class="btn btn-primary btn-sm" data-placeholder-action="go-kb">' +
              icon("database", 13) + "前往 Knowledge Bases" +
            "</button>" +
          "</div>" +
        "</div>" +
      "</div>";

    var btn = pageEl.querySelector('[data-placeholder-action="go-kb"]');
    if (btn) {
      btn.addEventListener("click", function () {
        router.go("kb", {});
      });
    }
  }

  function init() {
    pageEl = document.getElementById("page-placeholder");
  }

  RS.placeholderPage = {
    init: init,
    render: render
  };
})(typeof window !== "undefined" ? window : globalThis);
