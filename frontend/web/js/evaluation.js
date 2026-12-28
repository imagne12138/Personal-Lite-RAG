/* RAG Studio · Evaluation（本地数据集管理 + 实验指标 / A-B 对比）
   Datasets 为纯前端本地管理（localStorage，支持 JSONL/CSV 导入）；
   Experiments / Comparison 读取 GET /api/eval/runs（演示模式由 mock-api 提供示例实验；
   真实模式接口未接入时展示明确空态，不伪造指标）。 */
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

  var DS_KEY = "ragStudio.eval.datasets";
  var DS_SYNC_KEY = "ragStudio.eval.useServerDatasets";
  var STRATEGY_LABELS = { auto: "Auto", vector: "Vector", bm25: "BM25", graphrag: "GraphRAG", nebula: "NebulaGraph", hybrid: "Hybrid" };
  var METRICS = [
    { key: "recall_at_k", label: "Recall@K", short: "召回率", desc: "前 K 个结果中命中的相关项数量 / 标注的相关项总数（分母为 0 时显示 N/A）。越高越好。" },
    { key: "precision_at_k", label: "Precision@K", short: "准确率", desc: "前 K 个结果中命中的相关项数量 / K。越高越好。" },
    { key: "mrr", label: "MRR", short: "平均倒数排名", desc: "第一个相关结果名次倒数的均值；未命中记 0。越高越好。" },
    { key: "ndcg", label: "NDCG", short: "归一化折损累计增益", desc: "按相关性等级加权的折损累计增益归一化值。越高越好。" },
    { key: "faithfulness", label: "Faithfulness", short: "忠实度", desc: "LLM-as-judge：回答是否只依据检索上下文、无编造（0–1）。依赖 judge 模型与 Prompt 版本，需记录以保证可比性。" },
    { key: "answer_relevance", label: "Answer Relevance", short: "答案相关性", desc: "LLM-as-judge：回答是否切题并回应问题（0–1）。依赖 judge 模型与 Prompt 版本。" }
  ];

  var pageEl = null;
  var E = {
    tab: "datasets",
    datasets: [],
    selectedDatasetId: "",
    runs: [],
    runsLoading: false,
    runsLoaded: false,
    runsError: "",
    selectedRunId: "",
    compareA: "",
    compareB: "",
    expandedDetail: {},
    compareExpanded: {},
    importTargetId: "",
    runSubmitting: false,
    datasetsLoading: false,
    datasetsError: ""
  };

  /* ========================================================================
     基础工具
     ======================================================================== */
  function nowStr() {
    var d = new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " +
      pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
  }
  function uid(prefix) {
    return prefix + "-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e6).toString(36);
  }
  function truncate(s, n) {
    s = String(s == null ? "" : s);
    return s.length > n ? s.slice(0, n) + "…" : s;
  }
  function strategyLabel(s) { return STRATEGY_LABELS[s] || s || "—"; }
  function fmtMetric(v) {
    return v == null || isNaN(Number(v)) ? "N/A" : Number(v).toFixed(2);
  }
  function metricOf(obj, key) {
    if (!obj || obj[key] == null || isNaN(Number(obj[key]))) return null;
    return Number(obj[key]);
  }
  function metricByKey(key) {
    for (var i = 0; i < METRICS.length; i += 1) if (METRICS[i].key === key) return METRICS[i];
    return null;
  }

  /* ========================================================================
     数据集存储 / 示例
     ======================================================================== */
  function demoDatasets() {
    return [
      {
        id: "ds-demo-attention",
        name: "Attention 机制问答评估集（演示）",
        kb: "rag",
        description: "演示用评估集：围绕 Bahdanau Attention 计算过程、注意力权重与注意力类型对比。",
        createdAt: "2026-12-17 09:20:00",
        source: "demo",
        demo: true,
        items: [
          { id: "itm-demo-01", query: "Bahdanau Attention 如何计算？", kb: "rag", ground_truth_answer: "计算 Query 与每个 Encoder Hidden State 的匹配分数 e_ij，经 Softmax 归一化为权重，再对 Encoder Hidden State 加权求和得到上下文向量。", relevant_docs: "attention.pdf", relevant_chunks: "v-01, v-02", note: "核心计算流程" },
          { id: "itm-demo-02", query: "Attention 权重如何归一化？", kb: "rag", ground_truth_answer: "通过对注意力分数按行做 Softmax：α_ij = exp(e_ij) / Σ_k exp(e_ik)。", relevant_docs: "attention.pdf", relevant_chunks: "v-03", note: "公式类问题" },
          { id: "itm-demo-03", query: "加性注意力与乘性注意力的区别？", kb: "rag", ground_truth_answer: "Bahdanau Attention 使用前馈网络计算加性打分 a(s, h)；Luong Attention 使用点积/双线性等乘性打分。", relevant_docs: "attention.pdf, 深度学习讲义.pdf", relevant_chunks: "v-02, v-07", note: "概念对比" },
          { id: "itm-demo-04", query: "Attention 如何解决长句信息瓶颈？", kb: "rag", ground_truth_answer: "解码器在每一步动态计算注意力权重并聚合编码器状态，不再依赖单一固定长度上下文向量。", relevant_docs: "深度学习讲义.pdf", relevant_chunks: "v-05", note: "动机类问题" },
          { id: "itm-demo-05", query: "Transformer 注意力与 RNN 注意力的关系？", kb: "rag", ground_truth_answer: "Scaled Dot-Product Attention 与 Bahdanau 注意力思想一致，但以 Q/K/V 矩阵并行计算，不依赖循环结构。", relevant_docs: "attention.pdf", relevant_chunks: "v-07", note: "跨文档关联" }
        ]
      },
      {
        id: "ds-demo-chunking",
        name: "RAG 切分策略评估集（演示）",
        kb: "university_student_innovation",
        description: "演示用评估集：RAG 常见文本切分策略与 chunk_overlap 的作用。",
        createdAt: "2026-12-17 09:42:10",
        source: "demo",
        demo: true,
        items: [
          { id: "itm-demo-06", query: "RAG 的五种文本切分策略有哪些？", kb: "university_student_innovation", ground_truth_answer: "固定长度切分、递归字符切分、语义切分、文档结构切分、父子/多向量切分。", relevant_docs: "RAG的五种切分策略.pdf", relevant_chunks: "chunk-01, chunk-02", note: "列举类问题" },
          { id: "itm-demo-07", query: "chunk_overlap 在切分中起什么作用？", kb: "university_student_innovation", ground_truth_answer: "相邻块之间保留部分重合文本，减少语义在切分边界被截断的问题。", relevant_docs: "RAG的五种切分策略.pdf", relevant_chunks: "chunk-03", note: "参数理解" },
          { id: "itm-demo-08", query: "中文场景常用哪个文本切分器？", kb: "university_student_innovation", ground_truth_answer: "常用 ChineseRecursiveTextSplitter，并按需设置 chunk_size 与 chunk_overlap。", relevant_docs: "RAG的五种切分策略.pdf", relevant_chunks: "chunk-04", note: "实践建议" }
        ]
      }
    ];
  }

  function normalizeItem(raw, defaultKb) {
    if (!raw || typeof raw !== "object") return null;
    var item = {
      id: raw.id ? String(raw.id) : uid("itm"),
      query: raw.query != null ? String(raw.query).trim() : "",
      kb: raw.kb != null && String(raw.kb).trim() ? String(raw.kb).trim() : (defaultKb || ""),
      ground_truth_answer: raw.ground_truth_answer != null ? String(raw.ground_truth_answer) : "",
      relevant_docs: Array.isArray(raw.relevant_docs) ? raw.relevant_docs.join(", ") : (raw.relevant_docs != null ? String(raw.relevant_docs) : ""),
      relevant_chunks: Array.isArray(raw.relevant_chunks) ? raw.relevant_chunks.join(", ") : (raw.relevant_chunks != null ? String(raw.relevant_chunks) : ""),
      note: raw.note != null ? String(raw.note) : ""
    };
    return item.query ? item : null;
  }

  function normalizeDataset(raw) {
    if (!raw || typeof raw !== "object" || !raw.name) return null;
    var items = Array.isArray(raw.items) ? raw.items.map(function (it) { return normalizeItem(it, raw.kb); }).filter(Boolean) : [];
    return {
      id: raw.id ? String(raw.id) : uid("ds"),
      name: String(raw.name),
      kb: raw.kb ? String(raw.kb) : "",
      description: raw.description ? String(raw.description) : "",
      createdAt: raw.createdAt ? String(raw.createdAt) : (raw.created_at ? String(raw.created_at) : nowStr()),
      source: raw.source || "manual",
      demo: !!raw.demo,
      items: items
    };
  }

  function useServerDatasets() {
    if (store.state.demo) return false;
    return !!util.storage.get(DS_SYNC_KEY, false);
  }

  function setUseServerDatasets(enabled) {
    util.storage.set(DS_SYNC_KEY, !!enabled);
  }

  function saveDatasetsLocal() {
    util.storage.set(DS_KEY, E.datasets);
  }

  function saveDatasets() {
    if (!useServerDatasets()) saveDatasetsLocal();
  }

  function datasetItemsPayload(ds) {
    return (ds.items || []).map(function (it) {
      return {
        id: it.id,
        query: it.query,
        kb: it.kb,
        ground_truth_answer: it.ground_truth_answer,
        relevant_docs: it.relevant_docs,
        relevant_chunks: it.relevant_chunks,
        note: it.note
      };
    });
  }

  async function syncDatasetItemsToServer(ds) {
    var api = store.state.api;
    if (!api || typeof api.replaceEvalDatasetItems !== "function") return;
    var updated = await api.replaceEvalDatasetItems(ds.id, datasetItemsPayload(ds));
    var norm = normalizeDataset(updated);
    if (norm) {
      for (var i = 0; i < E.datasets.length; i += 1) {
        if (E.datasets[i].id === norm.id) { E.datasets[i] = norm; break; }
      }
    }
  }

  async function loadServerDatasets() {
    if (!useServerDatasets()) return;
    var api = store.state.api;
    if (!api || typeof api.listEvalDatasets !== "function") {
      E.datasetsError = "评估数据集接口不可用";
      return;
    }
    E.datasetsLoading = true;
    E.datasetsError = "";
    try {
      var list = await api.listEvalDatasets();
      var full = [];
      for (var i = 0; i < list.length; i += 1) {
        var row = list[i];
        var detail = row;
        if (typeof api.getEvalDataset === "function") {
          detail = await api.getEvalDataset(row.id);
        }
        var norm = normalizeDataset(detail);
        if (norm) full.push(norm);
      }
      E.datasets = full;
      if (!E.selectedDatasetId || !findDataset(E.selectedDatasetId)) {
        E.selectedDatasetId = E.datasets.length ? E.datasets[0].id : "";
      }
    } catch (err) {
      E.datasetsError = (err && err.message) || "加载服务端数据集失败";
      E.datasets = [];
    } finally {
      E.datasetsLoading = false;
    }
  }

  function ensureDatasets() {
    var raw;
    try {
      raw = global.localStorage.getItem(DS_KEY);
    } catch (_) {
      raw = null;
    }
    if (useServerDatasets()) {
      if (!E.datasetsLoading && !E.datasets.length && !E.datasetsError) {
        /* 由 show() 触发 loadServerDatasets */
      }
    } else if (raw === null || raw === undefined) {
      if (store.state.demo) {
        E.datasets = demoDatasets();
        saveDatasetsLocal();
      } else {
        E.datasets = [];
      }
    } else {
      E.datasets = util.storage.get(DS_KEY, []);
      if (!Array.isArray(E.datasets)) E.datasets = [];
      E.datasets = E.datasets.map(normalizeDataset).filter(Boolean);
    }
    if (!E.selectedDatasetId || !findDataset(E.selectedDatasetId)) {
      E.selectedDatasetId = E.datasets.length ? E.datasets[0].id : "";
    }
  }

  function findDataset(id) {
    for (var i = 0; i < E.datasets.length; i += 1) if (E.datasets[i].id === id) return E.datasets[i];
    return null;
  }

  /* ========================================================================
     文件导入解析（JSONL / JSON / CSV）
     ======================================================================== */
  function readFileText(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || "")); };
      reader.onerror = function () { reject(new Error("文件读取失败")); };
      reader.readAsText(file);
    });
  }

  function parseCsvText(text) {
    var rows = [];
    var row = [];
    var cur = "";
    var inQ = false;
    var s = String(text || "").replace(/^﻿/, "");
    for (var i = 0; i < s.length; i += 1) {
      var ch = s[i];
      if (inQ) {
        if (ch === '"') {
          if (s[i + 1] === '"') { cur += '"'; i += 1; } else inQ = false;
        } else cur += ch;
      } else if (ch === '"') {
        inQ = true;
      } else if (ch === ",") {
        row.push(cur); cur = "";
      } else if (ch === "\n") {
        row.push(cur); rows.push(row); row = []; cur = "";
      } else if (ch !== "\r") {
        cur += ch;
      }
    }
    if (cur.length || row.length) { row.push(cur); rows.push(row); }
    return rows.filter(function (r) { return r.some(function (c) { return String(c).trim() !== ""; }); });
  }

  function normalizeRecord(raw, defaultKb) {
    if (!raw || typeof raw !== "object") return null;
    var lower = {};
    Object.keys(raw).forEach(function (k) {
      lower[String(k).trim().toLowerCase()] = raw[k];
    });
    function pick(keys) {
      for (var i = 0; i < keys.length; i += 1) {
        var v = lower[keys[i]];
        if (v !== undefined && v !== null && String(v).trim() !== "") {
          if (Array.isArray(v)) return v.map(String).join(", ");
          return String(v);
        }
      }
      return "";
    }
    return normalizeItem({
      query: pick(["query", "question", "问题", "q"]),
      kb: pick(["kb", "knowledge_base", "知识库"]) || defaultKb,
      ground_truth_answer: pick(["ground_truth_answer", "ground_truth", "answer", "标准答案", "标准答案answer", "reference"]),
      relevant_docs: pick(["relevant_docs", "documents", "relevant_document", "docs", "相关文档"]),
      relevant_chunks: pick(["relevant_chunks", "chunks", "relevant_chunk", "chunk_ids", "相关chunk", "相关chunkid"]),
      note: pick(["note", "notes", "备注"])
    }, defaultKb);
  }

  function parseRecords(text, filename, defaultKb) {
    var trimmed = String(text || "").replace(/^﻿/, "").trim();
    if (!trimmed) return { items: [], skipped: 0, error: "文件内容为空" };
    var ext = (filename.split(".").pop() || "").toLowerCase();
    var items = [];
    var skipped = 0;
    if (ext === "jsonl" || (ext !== "csv" && trimmed.charAt(0) === "{")) {
      trimmed.split(/\r?\n/).forEach(function (line) {
        line = line.trim();
        if (!line) return;
        try {
          var item = normalizeRecord(JSON.parse(line), defaultKb);
          if (item) items.push(item); else skipped += 1;
        } catch (_) { skipped += 1; }
      });
      return { items: items, skipped: skipped };
    }
    if (ext === "json" || trimmed.charAt(0) === "[") {
      try {
        var parsed = JSON.parse(trimmed);
        var arr = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.items) ? parsed.items : [parsed]);
        arr.forEach(function (rec) {
          var item = normalizeRecord(rec, defaultKb);
          if (item) items.push(item); else skipped += 1;
        });
        return { items: items, skipped: skipped };
      } catch (err) {
        return { items: [], skipped: 0, error: "JSON 解析失败：" + err.message };
      }
    }
    // CSV / TXT
    var rows = parseCsvText(trimmed);
    if (!rows.length) return { items: [], skipped: 0, error: "CSV 内容为空" };
    var headers = rows[0].map(function (h) { return String(h).trim().toLowerCase(); });
    rows.slice(1).forEach(function (r) {
      var obj = {};
      headers.forEach(function (h, idx) { obj[h] = r[idx] != null ? r[idx] : ""; });
      var item = normalizeRecord(obj, defaultKb);
      if (item) items.push(item); else skipped += 1;
    });
    return { items: items, skipped: skipped };
  }

  async function handleImportFile(file) {
    if (!file) return;
    var targetId = E.importTargetId;
    try {
      var text = await readFileText(file);
      var baseName = file.name.replace(/\.[^.]+$/, "") || "导入数据集";
      var defaultKb = "";
      var target = targetId ? findDataset(targetId) : null;
      if (target) defaultKb = target.kb || "";
      if (!defaultKb) defaultKb = store.state.selectedKb || (store.state.kbs[0] || "");
      var parsed = parseRecords(text, file.name, defaultKb);
      if (parsed.error) throw new Error(parsed.error);
      if (!parsed.items.length) {
        ui.toast("未解析到有效条目（需要至少包含 query / question 字段）", "warn");
        return;
      }
      var ds = target;
      if (!ds) {
        ds = {
          id: uid("ds"),
          name: baseName,
          kb: defaultKb,
          description: "由 " + file.name + " 本地导入",
          createdAt: nowStr(),
          source: "import",
          demo: false,
          items: []
        };
        E.datasets.unshift(ds);
      }
      parsed.items.forEach(function (it) {
        if (!it.kb) it.kb = ds.kb || defaultKb;
        ds.items.push(it);
      });
      var afterImport = function () {
        E.selectedDatasetId = ds.id;
        renderBody();
        ui.toast("已导入 " + parsed.items.length + " 条" + (parsed.skipped ? "，跳过 " + parsed.skipped + " 条无效记录" : "") + "到「" + ds.name + "」", "ok");
      };
      if (useServerDatasets() && store.state.api && typeof store.state.api.replaceEvalDatasetItems === "function") {
        syncDatasetItemsToServer(ds).then(afterImport, function (err) {
          ui.toast("导入后同步服务端失败：" + ((err && err.message) || "未知错误"), "err");
          afterImport();
        });
      } else {
        saveDatasets();
        afterImport();
      }
    } catch (err) {
      ui.toast("导入失败：" + ((err && err.message) || "未知错误"), "err");
    }
  }

  /* ========================================================================
     对话框：数据集 / 条目
     ======================================================================== */
  function openDatasetDialog(datasetId) {
    var existing = datasetId ? findDataset(datasetId) : null;
    var kbs = store.state.kbs || [];
    var kbOpts = kbs.length
      ? kbs.map(function (k) { return '<option value="' + esc(k) + '"' + ((existing ? existing.kb : (store.state.selectedKb || kbs[0])) === k ? " selected" : "") + ">" + esc(k) + "</option>"; }).join("")
      : '<option value="">（暂无知识库）</option>';
    var body = document.createElement("div");
    body.innerHTML =
      '<div class="field"><label class="field-label" for="evalDsName">数据集名称</label>' +
        '<input id="evalDsName" class="input" type="text" maxlength="80" autocomplete="off" value="' + esc(existing ? existing.name : "") + '" placeholder="例如 Attention 问答评估集"></div>' +
      '<div class="field" style="margin-top:10px"><label class="field-label" for="evalDsKb">关联知识库</label>' +
        '<select id="evalDsKb" class="select">' + kbOpts + "</select></div>" +
      '<div class="field" style="margin-top:10px"><label class="field-label" for="evalDsDesc">说明（可选）</label>' +
        '<textarea id="evalDsDesc" class="textarea" rows="2" placeholder="数据集用途、标注口径等">' + esc(existing ? existing.description : "") + "</textarea></div>" +
      '<div class="field-error" id="evalDsError" role="alert" hidden></div>';

    ui.openDialog({
      title: existing ? "编辑数据集信息" : "新建数据集",
      sub: useServerDatasets() ? "数据集保存在服务端 evaluation.db。" : "数据集保存在浏览器本地（localStorage）。",
      size: "sm",
      body: body,
      actions: [
        { label: "取消", onClick: function (close) { close("cancel"); return false; } },
        {
          label: existing ? "保存" : "创建", tone: "primary", id: "evalDsSave",
          onClick: function (close) {
            var serverMode = useServerDatasets();
            var api = store.state.api;
            var nameEl = body.querySelector("#evalDsName");
            var name = nameEl.value.trim();
            var errEl = body.querySelector("#evalDsError");
            if (!name) {
              errEl.textContent = "请输入数据集名称";
              errEl.hidden = false;
              nameEl.focus();
              return false;
            }
            var kb = body.querySelector("#evalDsKb").value;
            var desc = body.querySelector("#evalDsDesc").value.trim();
            function finishOk(msg) {
              if (E.selectedDatasetId && !findDataset(E.selectedDatasetId)) {
                E.selectedDatasetId = E.datasets[0] ? E.datasets[0].id : "";
              }
              renderBody();
              ui.toast(msg, "ok");
              return true;
            }
            if (serverMode && api) {
              if (existing) {
                api.updateEvalDataset(existing.id, { name: name, kb: kb, description: desc }).then(function (updated) {
                  var norm = normalizeDataset(updated);
                  if (norm) {
                    norm.items = existing.items;
                    for (var i = 0; i < E.datasets.length; i += 1) {
                      if (E.datasets[i].id === norm.id) { E.datasets[i] = norm; break; }
                    }
                  }
                  finishOk("数据集信息已更新");
                  close("ok");
                }, function (err) {
                  errEl.textContent = (err && err.message) || "保存失败";
                  errEl.hidden = false;
                });
              } else {
                api.createEvalDataset({ name: name, kb: kb, description: desc, source: "manual", items: [] }).then(function (created) {
                  var norm = normalizeDataset(created);
                  if (norm) {
                    E.datasets.unshift(norm);
                    E.selectedDatasetId = norm.id;
                  }
                  finishOk("数据集「" + name + "」已创建");
                  close("ok");
                }, function (err) {
                  errEl.textContent = (err && err.message) || "创建失败";
                  errEl.hidden = false;
                });
              }
              return false;
            }
            if (existing) {
              existing.name = name;
              existing.kb = kb;
              existing.description = desc;
            } else {
              var ds = {
                id: uid("ds"), name: name, kb: kb, description: desc,
                createdAt: nowStr(), source: "manual", demo: false, items: []
              };
              E.datasets.unshift(ds);
              E.selectedDatasetId = ds.id;
            }
            saveDatasets();
            return finishOk(existing ? "数据集信息已更新" : "数据集「" + name + "」已创建");
          }
        }
      ],
      onMount: function (bodyEl, close, api) {
        var saveBtn = api.getButton("evalDsSave");
        bodyEl.addEventListener("keydown", function (e) {
          if (e.key === "Enter" && !e.isComposing && e.target.tagName !== "TEXTAREA") {
            e.preventDefault();
            if (saveBtn && !saveBtn.disabled) saveBtn.click();
          }
        });
      },
      initialFocus: "#evalDsName"
    });
  }

  async function openRunDialog() {
    if (store.state.demo) {
      ui.toast("演示模式使用内置示例实验；真实模式可在数据集上运行评估。", "info");
      return;
    }
    var ds = findDataset(E.selectedDatasetId) || E.datasets.filter(function (d) { return d.items && d.items.length; })[0];
    if (!ds || !ds.items.length) {
      ui.toast("请先创建数据集并添加至少一条 query", "warn");
      if (E.tab !== "datasets") router.replace("evaluation", { tab: "datasets" });
      return;
    }
    var api = store.state.api;
    var cfg = {};
    if (api && typeof api.getEvalConfig === "function") {
      try {
        cfg = await api.getEvalConfig();
      } catch (_) {
        cfg = {};
      }
    }
    var defs = cfg.defaults || {};
    var pipelines = Array.isArray(cfg.pipelines) ? cfg.pipelines : [];
    var pipeOpts = pipelines.length
      ? pipelines.map(function (p) {
          return '<option value="' + esc(p.id) + '"' + ((defs.pipeline || "retrieval_only") === p.id ? " selected" : "") + ">" + esc(p.label || p.id) + "</option>";
        }).join("")
      : '<option value="retrieval_only" selected>仅检索指标</option><option value="rag_full">检索 + 生成 + Judge</option>';
    var stratOpts = ["auto", "vector", "hybrid"].map(function (s) {
      return '<option value="' + s + '"' + ((defs.strategy || "auto") === s ? " selected" : "") + ">" + esc(strategyLabel(s)) + "</option>";
    }).join("");
    var body = document.createElement("div");
    body.innerHTML =
      '<div class="field"><label class="field-label" for="evalRunName">实验名称（可选）</label>' +
        '<input id="evalRunName" class="input" type="text" maxlength="120" autocomplete="off" placeholder="默认使用数据集名 + 策略"></div>' +
      '<div class="field" style="margin-top:10px"><label class="field-label" for="evalRunPipeline">评估管线</label>' +
        '<select id="evalRunPipeline" class="select">' + pipeOpts + "</select></div>" +
      '<div class="field" style="margin-top:10px"><label class="field-label" for="evalRunStrategy">检索策略</label>' +
        '<select id="evalRunStrategy" class="select">' + stratOpts + '</select></div>' +
      '<div class="field" style="margin-top:10px"><label class="field-label" for="evalRunTopK">Top-K</label>' +
        '<input id="evalRunTopK" class="input" type="number" min="1" max="50" value="' + esc(String(defs.top_k != null ? defs.top_k : 5)) + '"></div>' +
      '<div class="field eval-run-check" style="margin-top:10px">' +
        '<label><input id="evalRunRerank" type="checkbox"' + (defs.rerank !== false ? " checked" : "") + "> 启用 Rerank</label></div>" +
      '<p class="note">数据集：' + esc(ds.name) + " · " + ds.items.length + ' 条 · KB <span class="mono">' + esc(ds.kb || "—") + "</span></p>" +
      (cfg.indexing && cfg.indexing.note ? '<p class="note muted small">' + esc(cfg.indexing.note) + "</p>" : "") +
      '<div class="field-error" id="evalRunError" role="alert" hidden></div>';
    ui.openDialog({
      title: "新建评估实验",
      sub: "将对数据集中每条 query 依次执行检索（rag_full 模式含生成与 Judge）。条目较多时耗时较长。",
      size: "md",
      body: body,
      actions: [
        { label: "取消", onClick: function (close) { close("cancel"); return false; } },
        {
          label: "开始运行", tone: "primary", id: "evalRunStart",
          onClick: function (close) {
            if (E.runSubmitting) return false;
            var errEl = body.querySelector("#evalRunError");
            var topK = parseInt(body.querySelector("#evalRunTopK").value, 10);
            if (!topK || topK < 1 || topK > 50) {
              errEl.textContent = "Top-K 需在 1–50 之间";
              errEl.hidden = false;
              return false;
            }
            var payload = {
              name: body.querySelector("#evalRunName").value.trim(),
              dataset: {
                id: ds.id,
                name: ds.name,
                kb: ds.kb || "",
                items: ds.items.map(function (it) {
                  return {
                    id: it.id,
                    query: it.query,
                    kb: it.kb,
                    ground_truth_answer: it.ground_truth_answer,
                    relevant_docs: it.relevant_docs,
                    relevant_chunks: it.relevant_chunks,
                    note: it.note
                  };
                })
              },
              config: {
                pipeline: body.querySelector("#evalRunPipeline").value || "retrieval_only",
                retrieval: {
                  strategy: body.querySelector("#evalRunStrategy").value || "auto",
                  top_k: topK,
                  score_threshold: defs.score_threshold != null ? defs.score_threshold : 0,
                  rerank: !!body.querySelector("#evalRunRerank").checked,
                  rerank_top_n: topK,
                  multi_query: true
                }
              }
            };
            if (!api || typeof api.runEval !== "function") {
              errEl.textContent = "评估运行器不可用";
              errEl.hidden = false;
              return false;
            }
            E.runSubmitting = true;
            var saveBtn = body.querySelector("#evalRunStart");
            if (saveBtn) saveBtn.disabled = true;
            api.runEval(payload).then(function (run) {
              E.runSubmitting = false;
              close("ok");
              E.runsLoaded = false;
              E.selectedRunId = run && run.run_id ? run.run_id : "";
              router.replace("evaluation", { tab: "experiments" });
              loadRuns(true);
              ui.toast("评估实验已完成：" + (run && run.name ? run.name : "实验"), "ok");
            }, function (err) {
              E.runSubmitting = false;
              if (saveBtn) saveBtn.disabled = false;
              errEl.textContent = (err && err.message) || "运行失败";
              errEl.hidden = false;
            });
            return false;
          }
        }
      ],
      initialFocus: "#evalRunName"
    });
  }

  function openItemDialog(datasetId, itemId) {
    var ds = findDataset(datasetId);
    if (!ds) return;
    var existing = null;
    if (itemId) {
      for (var i = 0; i < ds.items.length; i += 1) if (ds.items[i].id === itemId) existing = ds.items[i];
    }
    var body = document.createElement("div");
    body.innerHTML =
      '<div class="field"><label class="field-label" for="evalItemQuery">Query *</label>' +
        '<textarea id="evalItemQuery" class="textarea" rows="2" placeholder="评估查询问题">' + esc(existing ? existing.query : "") + "</textarea></div>" +
      '<div class="field" style="margin-top:10px"><label class="field-label" for="evalItemAnswer">标准答案（可选）</label>' +
        '<textarea id="evalItemAnswer" class="textarea" rows="2" placeholder="参考答案 / 要点">' + esc(existing ? existing.ground_truth_answer : "") + "</textarea></div>" +
      '<div class="field" style="margin-top:10px"><label class="field-label" for="evalItemDocs">相关文档（逗号分隔）</label>' +
        '<input id="evalItemDocs" class="input" type="text" placeholder="例如 attention.pdf, 深度学习讲义.pdf" value="' + esc(existing ? existing.relevant_docs : "") + '"></div>' +
      '<div class="field" style="margin-top:10px"><label class="field-label" for="evalItemChunks">相关 Chunk（逗号分隔）</label>' +
        '<input id="evalItemChunks" class="input" type="text" placeholder="例如 v-01, v-02" value="' + esc(existing ? existing.relevant_chunks : "") + '"></div>' +
      '<div class="field" style="margin-top:10px"><label class="field-label" for="evalItemNote">备注（可选）</label>' +
        '<input id="evalItemNote" class="input" type="text" placeholder="问题类型或标注说明" value="' + esc(existing ? existing.note : "") + '"></div>' +
      '<div class="field-error" id="evalItemError" role="alert" hidden></div>';

    ui.openDialog({
      title: existing ? "编辑条目" : "添加条目",
      sub: "所属数据集：" + ds.name + (ds.kb ? " · KB " + ds.kb : ""),
      size: "lg",
      body: body,
      actions: [
        { label: "取消", onClick: function (close) { close("cancel"); return false; } },
        {
          label: existing ? "保存" : "添加", tone: "primary", id: "evalItemSave",
          onClick: function (close) {
            var q = body.querySelector("#evalItemQuery").value.trim();
            var errEl = body.querySelector("#evalItemError");
            if (!q) {
              errEl.textContent = "Query 不能为空";
              errEl.hidden = false;
              body.querySelector("#evalItemQuery").focus();
              return false;
            }
            var item = {
              id: existing ? existing.id : uid("itm"),
              query: q,
              kb: ds.kb || "",
              ground_truth_answer: body.querySelector("#evalItemAnswer").value.trim(),
              relevant_docs: body.querySelector("#evalItemDocs").value.trim(),
              relevant_chunks: body.querySelector("#evalItemChunks").value.trim(),
              note: body.querySelector("#evalItemNote").value.trim()
            };
            if (existing) {
              for (var i = 0; i < ds.items.length; i += 1) {
                if (ds.items[i].id === existing.id) { ds.items[i] = item; break; }
              }
            } else {
              ds.items.push(item);
            }
            if (useServerDatasets()) {
              syncDatasetItemsToServer(ds).then(function () {
                renderBody();
                ui.toast(existing ? "条目已更新" : "条目已添加", "ok");
                close("ok");
              }, function (err) {
                errEl.textContent = (err && err.message) || "保存失败";
                errEl.hidden = false;
              });
              return false;
            }
            saveDatasets();
            renderBody();
            ui.toast(existing ? "条目已更新" : "条目已添加", "ok");
            return true;
          }
        }
      ],
      onMount: function (bodyEl, close, api) {
        var saveBtn = api.getButton("evalItemSave");
        bodyEl.addEventListener("keydown", function (e) {
          if (e.key === "Enter" && !e.isComposing && e.target.tagName === "INPUT") {
            e.preventDefault();
            if (saveBtn && !saveBtn.disabled) saveBtn.click();
          }
        });
      },
      initialFocus: "#evalItemQuery"
    });
  }

  /* ========================================================================
     视图：Datasets
     ======================================================================== */
  function datasetListHtml() {
    if (!E.datasets.length) {
      return '<div class="eval-empty-list">还没有本地数据集。</div>';
    }
    return E.datasets.map(function (ds) {
      var active = ds.id === E.selectedDatasetId;
      return '<button type="button" class="eval-ds-item' + (active ? " active" : "") + '" data-eval-dataset="' + esc(ds.id) + '">' +
        '<div class="eval-ds-top"><span class="eval-ds-name" title="' + esc(ds.name) + '">' + esc(ds.name) + "</span>" +
        (ds.demo ? '<span class="badge-status warn mini"><span class="dot"></span>DEMO</span>' : "") + "</div>" +
        '<div class="eval-ds-meta"><span class="mono">' + esc(ds.kb || "—") + "</span><span>" + ds.items.length + " 条</span></div>" +
      "</button>";
    }).join("");
  }

  function datasetDetailHtml() {
    var ds = E.selectedDatasetId ? findDataset(E.selectedDatasetId) : null;
    if (!ds) {
      return '<div class="card eval-main-card">' + ui.emptyState({
        icon: "evaluation",
        title: E.datasets.length ? "选择一个数据集" : "还没有数据集",
        desc: "新建数据集或导入 JSONL / CSV 文件，然后维护 Query、标准答案与相关文档 / Chunk。评估运行器接入后即可在数据集上运行实验。",
        actionsHtml: '<button type="button" class="btn btn-sm btn-primary" data-eval-action="new-dataset">' + icon("plus", 13) + "新建数据集</button>" +
          '<button type="button" class="btn btn-sm" data-eval-action="import-file">导入 JSONL / CSV</button>'
      }) + "</div>";
    }
    var sourceLabel = ds.demo ? "演示示例（DEMO）" : (ds.source === "import" ? "本地导入" : (ds.source === "manual" ? "手动创建" : "本地"));
    var itemsHtml;
    if (!ds.items.length) {
      itemsHtml = '<div class="card eval-main-card">' + ui.emptyState({
        icon: "file",
        title: "数据集暂无条目",
        desc: "添加条目或导入 JSONL / CSV（字段：query、ground_truth_answer、relevant_docs、relevant_chunks、note，可选 kb）。",
        actionsHtml: '<button type="button" class="btn btn-sm btn-primary" data-eval-action="add-item">' + icon("plus", 13) + "添加条目</button>" +
          '<button type="button" class="btn btn-sm" data-eval-action="import-file">导入文件</button>'
      }) + "</div>";
    } else {
      var rows = ds.items.map(function (it, idx) {
        var docs = it.relevant_docs || "";
        var chunks = it.relevant_chunks || "";
        var rel = [docs ? "文档: " + docs : "", chunks ? "Chunk: " + chunks : ""].filter(Boolean).join(" · ") || "—";
        return "<tr>" +
          '<td class="mono muted num">' + pad2(idx + 1) + "</td>" +
          '<td><div class="eval-item-query" title="' + esc(it.query) + '">' + esc(it.query) + "</div></td>" +
          '<td><div class="eval-item-answer" title="' + esc(it.ground_truth_answer) + '">' + esc(it.ground_truth_answer || "—") + "</div></td>" +
          '<td><div class="eval-item-rel" title="' + esc(rel) + '">' + esc(rel) + "</div></td>" +
          '<td><div class="eval-item-note" title="' + esc(it.note) + '">' + esc(it.note || "—") + "</div></td>" +
          '<td class="eval-item-actions"><button type="button" class="btn-link" data-eval-action="edit-item" data-item-id="' + esc(it.id) + '">编辑</button>' +
            '<button type="button" class="btn-link danger" data-eval-action="delete-item" data-item-id="' + esc(it.id) + '">删除</button></td>' +
        "</tr>";
      }).join("");
      itemsHtml = '<div class="rl-table"><table class="results-table eval-table" aria-label="数据集条目">' +
        '<thead><tr><th class="num">#</th><th>Query</th><th>标准答案</th><th>相关文档 / Chunk</th><th>备注</th><th>操作</th></tr></thead>' +
        "<tbody>" + rows + "</tbody></table></div>" +
        '<p class="kb-docs-note">共 ' + ds.items.length + " 条。数据集与条目仅保存在浏览器本地，不会上传到后端；评估运行器（POST /api/eval/runs）待接入。</p>";
    }
    return '<div class="eval-main-head">' +
        '<div class="eval-main-title-row">' +
          '<div style="min-width:0"><h2 class="eval-main-title">' + esc(ds.name) + (ds.demo ? ' <span class="badge-status warn mini"><span class="dot"></span>DEMO</span>' : "") + "</h2>" +
          '<div class="eval-main-meta"><span>KB <span class="mono">' + esc(ds.kb || "—") + "</span></span><span>·</span><span>" + ds.items.length + " 条</span><span>·</span><span>来源 " + esc(sourceLabel) + '</span><span>·</span><span class="mono">' + esc(ds.createdAt || "—") + "</span></div></div>" +
          '<div class="run-actions">' +
            '<button type="button" class="btn btn-sm btn-primary" data-eval-action="add-item">' + icon("plus", 13) + "添加条目</button>" +
            '<button type="button" class="btn btn-sm" data-eval-action="import-file">导入 JSONL / CSV</button>' +
            '<button type="button" class="btn btn-sm" data-eval-action="edit-dataset">编辑信息</button>' +
            '<button type="button" class="btn btn-sm btn-ghost danger" data-eval-action="delete-dataset">' + icon("trash", 13) + "删除</button>" +
          "</div>" +
        "</div>" +
        (ds.description ? '<p class="eval-main-desc">' + esc(ds.description) + "</p>" : "") +
      "</div>" +
      itemsHtml;
  }

  function datasetsHtml() {
    return '<div class="eval-layout">' +
      '<aside class="eval-side">' +
        '<div class="card eval-side-card">' +
          '<div class="eval-side-head"><span class="rl-section-title">Datasets <span class="count">' + E.datasets.length + "</span></span>" +
            '<button type="button" class="btn btn-sm btn-primary" data-eval-action="new-dataset">' + icon("plus", 13) + "新建</button></div>" +
          '<div class="eval-dataset-list">' + datasetListHtml() + "</div>" +
          '<div class="eval-side-foot"><button type="button" class="btn btn-sm btn-block" data-eval-action="import-file">' + icon("upload", 13) + "导入 JSONL / CSV</button></div>" +
        "</div>" +
        '<p class="note eval-side-note">' +
          (store.state.demo
            ? "演示模式：数据集在浏览器本地；支持 JSONL / CSV 导入。"
            : (useServerDatasets()
              ? "数据源：<b>服务端</b>（logs/evaluation.db）。" + (E.datasetsLoading ? "正在加载…" : (E.datasetsError ? esc(E.datasetsError) : ""))
              : "数据源：<b>浏览器本地</b> localStorage。") +
            ' <button type="button" class="btn-link" data-eval-action="toggle-server-datasets">' +
              (useServerDatasets() ? "改回本地" : "使用服务端") + "</button>") +
          "</p>" +
        '<input type="file" id="evalImportInput" accept=".jsonl,.json,.csv,.txt" hidden aria-label="选择要导入的数据集文件">' +
      "</aside>" +
      '<section class="eval-main" id="evalMain">' + datasetDetailHtml() + "</section>" +
    "</div>";
  }

  /* ========================================================================
     实验 / 对比数据加载
     ======================================================================== */
  function ensureRuns() {
    if (E.runsLoaded || E.runsLoading) return;
    loadRuns(false);
  }

  async function loadRuns(force) {
    if (E.runsLoading) return;
    if (E.runsLoaded && !force) return;
    E.runsLoading = true;
    E.runsError = "";
    if (E.tab !== "datasets") renderBody();
    try {
      var runs = await store.state.api.getEvalRuns();
      E.runs = Array.isArray(runs) ? runs.filter(function (r) { return r && r.run_id; }) : [];
      E.runsLoaded = true;
      ensureRunSelections();
    } catch (err) {
      E.runsError = (err && err.message) || "加载评估实验失败";
      E.runs = [];
      E.runsLoaded = true;
    } finally {
      E.runsLoading = false;
      refreshRunnerBadge();
      if (E.tab !== "datasets") renderBody();
    }
  }

  function ensureRunSelections() {
    var ids = E.runs.map(function (r) { return r.run_id; });
    if (!E.selectedRunId || ids.indexOf(E.selectedRunId) === -1) E.selectedRunId = ids[0] || "";
    if (!E.compareA || ids.indexOf(E.compareA) === -1) E.compareA = ids[0] || "";
    if (!E.compareB || ids.indexOf(E.compareB) === -1) {
      E.compareB = ids.length > 1 ? ids[1] : (ids[0] || "");
    }
    if (ids.length > 1 && E.compareA === E.compareB) {
      E.compareB = ids.filter(function (id) { return id !== E.compareA; })[0] || "";
    }
  }

  function runsLoadingHtml(label) {
    return '<div class="rl-state-card"><div class="empty"><span class="spinner" aria-hidden="true"></span><div class="e-title">' + esc(label || "正在加载实验…") + '</div><div class="e-desc">读取评估实验结果。</div></div></div>';
  }

  function runsErrorHtml() {
    var actions = '<button type="button" class="btn btn-sm" data-eval-action="retry-runs">重试</button>' +
      (store.state.demo ? "" : '<button type="button" class="btn btn-sm btn-primary" data-eval-action="try-demo">以演示模式体验</button>');
    return '<div class="rl-state-card">' + ui.emptyState({
      icon: "alert",
      title: "评估服务未接入",
      desc: E.runsError || "评估运行器与实验查询接口暂不可用。Datasets 标签仍可本地管理数据集。",
      actionsHtml: actions
    }) + "</div>";
  }

  /* ========================================================================
     视图：Experiments
     ======================================================================== */
  function experimentListHtml() {
    return E.runs.map(function (run) {
      var active = run.run_id === E.selectedRunId;
      return '<button type="button" class="eval-ds-item' + (active ? " active" : "") + '" data-eval-run="' + esc(run.run_id) + '">' +
        '<div class="eval-ds-top"><span class="eval-ds-name" title="' + esc(run.name || run.run_id) + '">' + esc(run.name || run.run_id) + "</span>" +
        (run.demo ? '<span class="badge-status warn mini"><span class="dot"></span>DEMO</span>' : "") + "</div>" +
        '<div class="eval-ds-meta"><span>' + esc(strategyLabel(run.config && run.config.retrieval && run.config.retrieval.strategy)) + "</span>" +
        '<span class="mono">' + esc(run.run_id) + "</span></div>" +
      "</button>";
    }).join("");
  }

  function configSnapshotRows(run) {
    var c = run.config || {};
    var r = c.retrieval || {};
    var idx = c.indexing || {};
    var gen = c.generation || {};
    function spec(label, valueHtml) {
      return '<div class="spec-row"><div class="spec-label">' + esc(label) + '</div><div class="spec-value">' + valueHtml + "</div></div>";
    }
    return spec("检索策略", esc(strategyLabel(r.strategy)) + (r.routes && r.routes.length ? ' <span class="muted small">· ' + esc(r.routes.join(" + ")) + "</span>" : "")) +
      spec("Top-K / 阈值", '<span class="mono">' + esc(r.top_k != null ? r.top_k : "—") + " / " + esc(r.score_threshold != null ? r.score_threshold : "—") + "</span>") +
      spec("Rerank", r.rerank ? ("开 · Top-" + esc(r.rerank_top_n != null ? r.rerank_top_n : "—")) : "关") +
      spec("Multi-Query", r.multi_query ? "开" : "关") +
      spec("切分", '<span class="mono">chunk_size ' + esc(idx.chunk_size != null ? idx.chunk_size : "—") + " / overlap " + esc(idx.chunk_overlap != null ? idx.chunk_overlap : "—") + "</span>") +
      spec("Embedding", esc(idx.embedding || "—")) +
      spec("Prompt 版本", '<span class="mono">' + esc(gen.prompt_version || "—") + "</span>") +
      spec("Judge 模型", '<span class="mono">' + esc(gen.judge_model || "—") + "</span>");
  }

  function experimentDetailHtml() {
    var run = null;
    for (var i = 0; i < E.runs.length; i += 1) if (E.runs[i].run_id === E.selectedRunId) run = E.runs[i];
    if (!run) {
      return '<div class="card eval-main-card">' + ui.emptyState({ icon: "evaluation", title: "选择一个实验", desc: "在左侧选择实验查看指标与逐查询明细。" }) + "</div>";
    }
    var metrics = run.metrics || {};
    var details = Array.isArray(run.details) ? run.details : [];
    var metricCards = METRICS.map(function (m) {
      var v = metricOf(metrics, m.key);
      return '<div class="eval-metric-card">' +
        '<div class="eval-metric-head"><span class="obs-metric-label">' + esc(m.label) + ' <span class="hint-dot" title="' + esc(m.desc) + '">?</span></span><span class="eval-metric-dir">↑</span></div>' +
        '<div class="obs-metric-value">' + fmtMetric(v) + "</div>" +
        '<div class="obs-metric-sub">' + esc(m.short) + "</div>" +
      "</div>";
    }).join("");
    var defs = '<details class="eval-defs"><summary>指标定义与口径</summary><ul>' +
      METRICS.map(function (m) { return "<li><b>" + esc(m.label) + "</b>：" + esc(m.desc) + "</li>"; }).join("") +
      "</ul></details>";
    var detailRows = details.map(function (d, idx) {
      var expanded = !!E.expandedDetail[run.run_id + "#" + idx];
      var cells = METRICS.map(function (m) {
        var v = metricOf(d, m.key);
        return '<td class="num mono">' + fmtMetric(v) + "</td>";
      }).join("");
      var main = '<tr class="result-row eval-query-row" data-eval-query-toggle="' + esc(run.run_id + "#" + idx) + '" tabindex="0" aria-expanded="' + (expanded ? "true" : "false") + '">' +
        '<td class="rank-cell">' + pad2(idx + 1) + "</td>" +
        '<td><div class="eval-q-text" title="' + esc(d.query || "") + '">' + esc(d.query || "") + "</div></td>" +
        cells +
        '<td class="row-arrow"><span class="engine-chev' + (expanded ? " expanded" : "") + '">' + icon("chevronRight", 13) + "</span></td>" +
      "</tr>";
      var detail = expanded
        ? '<tr class="eval-detail-row"><td colspan="' + (METRICS.length + 3) + '"><div class="eval-query-detail">' +
            '<div class="eval-detail-grid">' +
              '<div class="eval-detail-block"><div class="insp-label">生成答案</div><div class="eval-answer">' + esc(d.answer || "（未记录）") + "</div></div>" +
              '<div class="eval-detail-block"><div class="insp-label">检索命中依据</div>' +
                '<dl class="kv-list"><dt>检索命中</dt><dd class="mono">' + esc((d.retrieved || []).join(", ") || "—") + "</dd>" +
                "<dt>标注相关</dt><dd class=\"mono\">" + esc((d.relevant || []).join(", ") || "—") + "</dd></dl>" +
              "</div>" +
            "</div>" +
            (run.demo ? '<p class="note">以上为演示示例数据（DEMO）；正式接入评估运行器后将展示真实检索/生成产物与指标计算依据。</p>' : "") +
          "</div></td></tr>"
        : "";
      return main + detail;
    }).join("");
    var table = details.length
      ? '<div class="rl-table"><table class="results-table eval-table" aria-label="逐查询指标明细">' +
          '<thead><tr><th class="num">#</th><th>Query</th>' + METRICS.map(function (m) { return '<th class="num">' + esc(m.label) + "</th>"; }).join("") + "<th></th></tr></thead>" +
          "<tbody>" + detailRows + "</tbody></table></div>"
      : '<div class="card eval-main-card">' + ui.emptyState({ icon: "file", title: "暂无逐查询明细", desc: "该实验未返回 details 字段。" }) + "</div>";

    return '<div class="eval-main-head">' +
        '<div class="eval-main-title-row">' +
          '<div style="min-width:0"><h2 class="eval-main-title">' + esc(run.name || run.run_id) + (run.demo ? ' <span class="badge-status warn mini"><span class="dot"></span>DEMO</span>' : "") + "</h2>" +
          '<div class="eval-main-meta"><span>数据集 <span class="mono">' + esc(run.dataset || run.dataset_id || "—") + "</span></span><span>·</span>" +
            '<span>KB <span class="mono">' + esc(run.kb || "—") + "</span></span><span>·</span>" +
            '<span class="mono">' + esc(run.created_at || "—") + '</span><span>·</span><span class="mono">' + esc(run.run_id) + "</span></div></div>" +
          '<div class="run-actions">' +
            '<button type="button" class="btn btn-sm" data-eval-action="copy-run-config" data-run-id="' + esc(run.run_id) + '">' + icon("copy", 13) + "复制配置</button>" +
            '<button type="button" class="btn btn-sm btn-primary" data-eval-action="new-run"' + (store.state.demo ? ' disabled title="演示模式使用内置示例实验"' : "") + ">新建实验</button>" +
          "</div>" +
        "</div>" +
        (run.demo ? '<div class="eval-demo-banner">' + icon("info", 14) + "<span><b>演示示例数据（DEMO）</b>：评估运行器尚未接入，以下指标与逐查询明细为内置示例；接入后将展示真实评估结果。</span></div>" : "") +
      "</div>" +
      '<div class="eval-metric-grid">' + metricCards + "</div>" +
      defs +
      '<div class="eval-section">' +
        '<div class="rl-section-head"><span class="rl-section-title">逐查询明细</span><span class="muted small">点击行展开查看生成答案与命中依据 · 分母为空时显示 N/A</span></div>' +
        table +
      "</div>" +
      '<div class="eval-section">' +
        '<div class="rl-section-head"><span class="rl-section-title">实验配置快照</span><span class="muted small">用于保证实验可复现与可比性</span></div>' +
        '<div class="card"><div class="spec-list">' + configSnapshotRows(run) + "</div></div>" +
      "</div>";
  }

  function experimentsHtml() {
    if (E.runsLoading) return runsLoadingHtml("正在加载评估实验…");
    if (E.runsError) return runsErrorHtml();
    if (!E.runs.length) {
      return '<div class="rl-state-card">' + ui.emptyState({
        icon: "evaluation",
        title: "暂无评估实验",
        desc: "评估运行器（POST /api/eval/runs）与实验查询接口（GET /api/eval/runs）尚未接入，当前不展示伪造指标。你仍可以在 Datasets 标签管理本地数据集。" + (store.state.demo ? "" : "也可切换演示模式查看示例实验界面。"),
        actionsHtml: '<button type="button" class="btn btn-sm" data-eval-action="retry-runs">重试</button>' +
          (store.state.demo ? '<button type="button" class="btn btn-sm" data-eval-action="go-datasets">前往 Datasets</button>' : '<button type="button" class="btn btn-sm" data-eval-action="try-demo">以演示模式体验</button>')
      }) + "</div>";
    }
    return '<div class="eval-layout">' +
      '<aside class="eval-side">' +
        '<div class="card eval-side-card">' +
          '<div class="eval-side-head"><span class="rl-section-title">Experiments <span class="count">' + E.runs.length + "</span></span>" +
            '<button type="button" class="btn btn-sm" data-eval-action="retry-runs" title="重新读取实验列表">' + icon("refresh", 13) + "</button></div>" +
          '<div class="eval-dataset-list">' + experimentListHtml() + "</div>" +
        "</div>" +
        '<p class="note eval-side-note">实验与指标来自 GET /api/eval/runs；当前评估运行器尚未接入，' + (store.state.demo ? "演示模式展示内置示例。" : "真实模式不展示虚构指标。") + "</p>" +
      "</aside>" +
      '<section class="eval-main" id="evalMain">' + experimentDetailHtml() + "</section>" +
    "</div>";
  }

  /* ========================================================================
     视图：Comparison
     ======================================================================== */
  function runById(id) {
    for (var i = 0; i < E.runs.length; i += 1) if (E.runs[i].run_id === id) return E.runs[i];
    return null;
  }

  function compareConfigRows(a, b) {
    var ca = a.config || {}, cb = b.config || {};
    var ra = ca.retrieval || {}, rb = cb.retrieval || {};
    var ia = ca.indexing || {}, ib = cb.indexing || {};
    var ga = ca.generation || {}, gb = cb.generation || {};
    var rows = [
      ["数据集", a.dataset || a.dataset_id || "—", b.dataset || b.dataset_id || "—"],
      ["检索策略", strategyLabel(ra.strategy), strategyLabel(rb.strategy)],
      ["启用路线", (ra.routes || []).join(" + ") || "—", (rb.routes || []).join(" + ") || "—"],
      ["Top-K / 阈值", (ra.top_k != null ? ra.top_k : "—") + " / " + (ra.score_threshold != null ? ra.score_threshold : "—"), (rb.top_k != null ? rb.top_k : "—") + " / " + (rb.score_threshold != null ? rb.score_threshold : "—")],
      ["Rerank", ra.rerank ? "开 · Top-" + (ra.rerank_top_n != null ? ra.rerank_top_n : "—") : "关", rb.rerank ? "开 · Top-" + (rb.rerank_top_n != null ? rb.rerank_top_n : "—") : "关"],
      ["Multi-Query", ra.multi_query ? "开" : "关", rb.multi_query ? "开" : "关"],
      ["切分 (chunk_size / overlap)", (ia.chunk_size != null ? ia.chunk_size : "—") + " / " + (ia.chunk_overlap != null ? ia.chunk_overlap : "—"), (ib.chunk_size != null ? ib.chunk_size : "—") + " / " + (ib.chunk_overlap != null ? ib.chunk_overlap : "—")],
      ["Embedding", ia.embedding || "—", ib.embedding || "—"],
      ["Prompt 版本", ga.prompt_version || "—", gb.prompt_version || "—"],
      ["Judge 模型", ga.judge_model || "—", gb.judge_model || "—"]
    ];
    return rows.map(function (r) {
      return { label: r[0], a: String(r[1]), b: String(r[2]), diff: String(r[1]) !== String(r[2]) };
    });
  }

  function metricCompareRows(a, b) {
    var ma = a.metrics || {}, mb = b.metrics || {};
    return METRICS.map(function (m) {
      var va = metricOf(ma, m.key);
      var vb = metricOf(mb, m.key);
      var delta = (va == null || vb == null) ? null : (vb - va);
      return { key: m.key, label: m.label, short: m.short, desc: m.desc, a: va, b: vb, delta: delta, dir: "higher" };
    });
  }

  function mergeQueryRows(a, b) {
    var map = new Map();
    var order = [];
    function add(list, side) {
      (Array.isArray(list) ? list : []).forEach(function (d, idx) {
        var key = d && d.query ? String(d.query) : ("#" + idx);
        if (!map.has(key)) {
          map.set(key, { key: key, a: null, b: null });
          order.push(key);
        }
        map.get(key)[side] = d;
      });
    }
    add(a.details, "a");
    add(b.details, "b");
    return order.map(function (k) { return map.get(k); });
  }

  function queryWinner(a, b) {
    if (!a && !b) return { label: "—", side: "" };
    if (!a) return { label: "B", side: "b" };
    if (!b) return { label: "A", side: "a" };
    var keys = ["recall_at_k", "mrr", "ndcg", "precision_at_k"];
    for (var i = 0; i < keys.length; i += 1) {
      var va = metricOf(a, keys[i]);
      var vb = metricOf(b, keys[i]);
      if (va == null || vb == null) continue;
      if (va - vb > 0.005) return { label: "A", side: "a" };
      if (vb - va > 0.005) return { label: "B", side: "b" };
    }
    return { label: "平手", side: "" };
  }

  function compareTableHtml(a, b) {
    var rows = mergeQueryRows(a, b);
    if (!rows.length) return '<div class="card eval-main-card">' + ui.emptyState({ icon: "file", title: "暂无逐查询明细", desc: "两次实验都未返回 details 字段。" }) + "</div>";
    var trs = rows.map(function (row) {
      var d = row.a || row.b || {};
      var key = a.run_id + "|" + b.run_id + "|" + row.key;
      var expanded = !!E.compareExpanded[key];
      var w = queryWinner(row.a, row.b);
      var main = '<tr class="result-row eval-query-row" data-eval-compare-toggle="' + esc(key) + '" tabindex="0" aria-expanded="' + (expanded ? "true" : "false") + '">' +
        '<td><div class="eval-q-text" title="' + esc(d.query || row.key) + '">' + esc(d.query || row.key) + "</div></td>" +
        '<td class="num mono">' + fmtMetric(metricOf(row.a, "recall_at_k")) + "</td>" +
        '<td class="num mono">' + fmtMetric(metricOf(row.b, "recall_at_k")) + "</td>" +
        '<td class="num mono">' + fmtMetric(metricOf(row.a, "mrr")) + "</td>" +
        '<td class="num mono">' + fmtMetric(metricOf(row.b, "mrr")) + "</td>" +
        '<td>' + (w.label === "A" ? '<span class="matrix-up">A 胜出</span>' : w.label === "B" ? '<span class="matrix-up">B 胜出</span>' : '<span class="muted">' + esc(w.label === "平手" ? "平手" : "—") + "</span>") + "</td>" +
        '<td class="row-arrow"><span class="engine-chev' + (expanded ? " expanded" : "") + '">' + icon("chevronRight", 13) + "</span></td>" +
      "</tr>";
      var detail = expanded
        ? '<tr class="eval-detail-row"><td colspan="7"><div class="eval-compare-detail">' +
            '<div class="eval-compare-col"><div class="insp-label">A · ' + esc(a.name || a.run_id) + '</div><div class="eval-answer">' + esc((row.a && row.a.answer) || "（无记录）") + "</div>" +
              '<dl class="kv-list"><dt>检索命中</dt><dd class="mono">' + esc(((row.a && row.a.retrieved) || []).join(", ") || "—") + "</dd><dt>标注相关</dt><dd class=\"mono\">" + esc(((row.a && row.a.relevant) || []).join(", ") || "—") + "</dd>" +
              "<dt>Faithfulness</dt><dd class=\"mono\">" + fmtMetric(metricOf(row.a, "faithfulness")) + '</dd><dt>Answer Relevance</dt><dd class="mono">' + fmtMetric(metricOf(row.a, "answer_relevance")) + "</dd></dl></div>" +
            '<div class="eval-compare-col"><div class="insp-label">B · ' + esc(b.name || b.run_id) + '</div><div class="eval-answer">' + esc((row.b && row.b.answer) || "（无记录）") + "</div>" +
              '<dl class="kv-list"><dt>检索命中</dt><dd class="mono">' + esc(((row.b && row.b.retrieved) || []).join(", ") || "—") + "</dd><dt>标注相关</dt><dd class=\"mono\">" + esc(((row.b && row.b.relevant) || []).join(", ") || "—") + "</dd>" +
              "<dt>Faithfulness</dt><dd class=\"mono\">" + fmtMetric(metricOf(row.b, "faithfulness")) + '</dd><dt>Answer Relevance</dt><dd class="mono">' + fmtMetric(metricOf(row.b, "answer_relevance")) + "</dd></dl></div>" +
          "</div></td></tr>"
        : "";
      return main + detail;
    }).join("");
    return '<div class="rl-table"><table class="results-table eval-table" aria-label="逐查询对比">' +
      '<thead><tr><th>Query</th><th class="num">A Recall@K</th><th class="num">B Recall@K</th><th class="num">A MRR</th><th class="num">B MRR</th><th>胜出方</th><th></th></tr></thead>' +
      "<tbody>" + trs + "</tbody></table></div>" +
      '<p class="kb-docs-note">共 ' + rows.length + " 条查询；胜出方按 Recall@K → MRR → NDCG → Precision@K 依次比较，差异 ≤0.005 视为平手。点击行展开 A/B 生成答案与检索依据。</p>";
  }

  function comparisonHtml() {
    if (E.runsLoading) return runsLoadingHtml("正在加载评估实验…");
    if (E.runsError) return runsErrorHtml();
    if (E.runs.length < 2) {
      return '<div class="rl-state-card">' + ui.emptyState({
        icon: "evaluation",
        title: "需要至少两次评估实验才能对比",
        desc: "实验数据来自 GET /api/eval/runs；当前" + (E.runs.length ? "只有 1 条实验记录。" : "暂无实验记录（评估运行器待接入）。") + (store.state.demo ? "" : "可在演示模式查看示例对比。"),
        actionsHtml: store.state.demo ? '<button type="button" class="btn btn-sm" data-eval-action="go-datasets">前往 Datasets</button>' : '<button type="button" class="btn btn-sm" data-eval-action="try-demo">以演示模式体验</button>'
      }) + "</div>";
    }
    ensureRunSelections();
    var a = runById(E.compareA) || E.runs[0];
    var b = runById(E.compareB) || E.runs[1];
    var options = function (selectedId) {
      return E.runs.map(function (r) {
        return '<option value="' + esc(r.run_id) + '"' + (r.run_id === selectedId ? " selected" : "") + ">" + esc((r.name || r.run_id) + (r.demo ? "（DEMO）" : "")) + "</option>";
      }).join("");
    };
    var cfgRows = compareConfigRows(a, b).map(function (r) {
      return '<tr' + (r.diff ? ' class="diff"' : "") + "><td>" + esc(r.label) + '</td><td class="mono">' + esc(r.a) + '</td><td class="mono">' + esc(r.b) + "</td></tr>";
    }).join("");
    var metricRows = metricCompareRows(a, b).map(function (m) {
      var deltaText = m.delta == null ? "—" : (m.delta >= 0 ? "+" : "") + m.delta.toFixed(2);
      var tone = m.delta == null || Math.abs(m.delta) < 0.0001 ? "muted" : (m.delta > 0 ? "matrix-up" : "matrix-down");
      return "<tr>" +
        "<td>" + esc(m.label) + ' <span class="hint-dot" title="' + esc(m.desc) + '">?</span></td>' +
        '<td class="num mono">' + fmtMetric(m.a) + "</td>" +
        '<td class="num mono">' + fmtMetric(m.b) + "</td>" +
        '<td class="num mono ' + tone + '">' + esc(deltaText) + "</td>" +
        '<td class="muted small">↑ 越高越好</td>' +
      "</tr>";
    }).join("");
    return '<div class="eval-main-head">' +
        '<div class="eval-main-title-row">' +
          "<div><h2 class=\"eval-main-title\">A/B 实验对比</h2>" +
          '<div class="eval-main-meta"><span>配置差异、指标增量与逐查询明细均在浏览器端计算</span></div></div>' +
          '<div class="run-actions">' +
            '<button type="button" class="btn btn-sm" data-eval-action="export-compare-json">' + icon("download", 13) + "导出 JSON</button>" +
            '<button type="button" class="btn btn-sm" data-eval-action="export-compare-csv">' + icon("download", 13) + "导出 CSV</button>" +
          "</div>" +
        "</div>" +
        ((a.demo || b.demo) ? '<div class="eval-demo-banner">' + icon("info", 14) + "<span><b>演示示例数据（DEMO）</b>：对比使用的实验指标为内置示例，评估运行器接入后将替换为真实评估结果。</span></div>" : "") +
      "</div>" +
      '<div class="toolbar eval-compare-toolbar">' +
        '<label class="eval-compare-label" for="evalCompareA">方案 A</label><select id="evalCompareA" class="select eval-compare-select">' + options(a.run_id) + "</select>" +
        '<span class="muted">vs</span>' +
        '<label class="eval-compare-label" for="evalCompareB">方案 B</label><select id="evalCompareB" class="select eval-compare-select">' + options(b.run_id) + "</select>" +
      "</div>" +
      '<div class="eval-section">' +
        '<div class="rl-section-head"><span class="rl-section-title">配置差异</span><span class="muted small">高亮行表示配置不同</span></div>' +
        '<div class="rl-table"><table class="rl-compare-table"><thead><tr><th>配置项</th><th>A · ' + esc(a.run_id) + "</th><th>B · " + esc(b.run_id) + "</th></tr></thead><tbody>" + cfgRows + "</tbody></table></div>" +
      "</div>" +
      '<div class="eval-section">' +
        '<div class="rl-section-head"><span class="rl-section-title">指标对比</span><span class="muted small">增量为 B − A · 全部指标越高越好</span></div>' +
        '<div class="rl-table"><table class="results-table eval-table"><thead><tr><th>指标</th><th class="num">A</th><th class="num">B</th><th class="num">增量 (B−A)</th><th>方向</th></tr></thead><tbody>' + metricRows + "</tbody></table></div>" +
      "</div>" +
      '<div class="eval-section">' +
        '<div class="rl-section-head"><span class="rl-section-title">逐查询明细</span><span class="muted small">点击行展开 A/B 生成答案与检索依据</span></div>' +
        compareTableHtml(a, b) +
      "</div>";
  }

  /* 导出 */
  function csvCell(value) {
    var s = String(value == null ? "" : value);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }
  function downloadFile(filename, content, mime) {
    try {
      var blob = new Blob([content], { type: mime || "text/plain;charset=utf-8" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
      ui.toast("已导出 " + filename, "ok");
    } catch (err) {
      ui.toast("导出失败：" + ((err && err.message) || "浏览器不支持下载"), "err");
    }
  }
  function exportCompareJson() {
    var a = runById(E.compareA);
    var b = runById(E.compareB);
    if (!a || !b) return;
    var payload = {
      exported_at: nowStr(),
      demo: !!(a.demo || b.demo),
      run_a: { run_id: a.run_id, name: a.name, dataset: a.dataset, kb: a.kb, config: a.config, metrics: a.metrics },
      run_b: { run_id: b.run_id, name: b.name, dataset: b.dataset, kb: b.kb, config: b.config, metrics: b.metrics },
      config_diff: compareConfigRows(a, b),
      metrics: metricCompareRows(a, b).map(function (m) { return { key: m.key, label: m.label, a: m.a, b: m.b, delta: m.delta, direction: "higher_is_better" }; }),
      queries: mergeQueryRows(a, b).map(function (row) {
        var w = queryWinner(row.a, row.b);
        return { query: row.a ? row.a.query : row.b.query, winner: w.label, a: row.a || null, b: row.b || null };
      })
    };
    downloadFile("eval-compare-" + a.run_id + "-vs-" + b.run_id + ".json", JSON.stringify(payload, null, 2), "application/json");
  }
  function exportCompareCsv() {
    var a = runById(E.compareA);
    var b = runById(E.compareB);
    if (!a || !b) return;
    var lines = [];
    lines.push(["section", "metric", "A", "B", "delta"].map(csvCell).join(","));
    metricCompareRows(a, b).forEach(function (m) {
      lines.push(["metrics", m.label, fmtMetric(m.a), fmtMetric(m.b), m.delta == null ? "—" : m.delta.toFixed(2)].map(csvCell).join(","));
    });
    lines.push("");
    lines.push(["section", "query", "A_recall_at_k", "B_recall_at_k", "A_mrr", "B_mrr", "winner", "A_answer", "B_answer"].map(csvCell).join(","));
    mergeQueryRows(a, b).forEach(function (row) {
      var w = queryWinner(row.a, row.b);
      lines.push(["queries", row.a ? row.a.query : row.b.query, fmtMetric(metricOf(row.a, "recall_at_k")), fmtMetric(metricOf(row.b, "recall_at_k")), fmtMetric(metricOf(row.a, "mrr")), fmtMetric(metricOf(row.b, "mrr")), w.label, (row.a && row.a.answer) || "", (row.b && row.b.answer) || ""].map(csvCell).join(","));
    });
    downloadFile("eval-compare-" + a.run_id + "-vs-" + b.run_id + ".csv", "﻿" + lines.join("\r\n"), "text/csv;charset=utf-8");
  }

  /* ========================================================================
     页面渲染与事件
     ======================================================================== */
  function tabsHtml() {
    var tabs = [
      ["datasets", "Datasets", E.datasets.length],
      ["experiments", "Experiments", E.runsLoaded && !E.runsError ? E.runs.length : ""],
      ["comparison", "Comparison", ""]
    ];
    return '<div class="tabs eval-tabs" role="tablist" aria-label="Evaluation 视图">' +
      tabs.map(function (t) {
        var active = E.tab === t[0];
        return '<button type="button" role="tab" aria-selected="' + (active ? "true" : "false") + '" class="tab' + (active ? " active" : "") + '" data-eval-tab="' + t[0] + '">' +
          esc(t[1]) + (t[2] !== "" ? '<span class="count">' + t[2] + "</span>" : "") + "</button>";
      }).join("") + "</div>";
  }

  function renderBody() {
    var body = document.getElementById("evalBody");
    if (!body) return;
    if (E.tab === "experiments") body.innerHTML = experimentsHtml();
    else if (E.tab === "comparison") body.innerHTML = comparisonHtml();
    else body.innerHTML = datasetsHtml();
  }

  function refreshRunnerBadge() {
    if (!pageEl) return;
    var host = pageEl.querySelector(".page-actions");
    if (!host) return;
    host.innerHTML = runnerBadgeHtml() +
      (E.tab === "datasets" && !store.state.demo
        ? '<button type="button" class="btn btn-sm btn-primary" data-eval-action="new-run">新建实验</button>'
        : "");
  }

  function runnerBadgeHtml() {
    if (store.state.demo) {
      return '<span class="badge-status warn" title="演示模式展示内置示例实验"><span class="dot"></span>演示模式（DEMO 实验）</span>';
    }
    if (E.runsError) {
      return '<span class="badge-status muted" title="' + esc(E.runsError) + '"><span class="dot"></span>评估服务未接入</span>';
    }
    if (E.runsLoaded) {
      return '<span class="badge-status ok" title="GET/POST /api/eval/runs 已连接"><span class="dot"></span>评估运行器已接入</span>';
    }
    return '<span class="badge-status muted"><span class="dot"></span>正在检查评估服务…</span>';
  }

  function renderPage() {
    pageEl.innerHTML =
      '<div class="page-head">' +
        "<div>" +
          '<h1 class="page-title">Evaluation</h1>' +
          '<p class="page-desc">效果评估 · 本地数据集管理、服务端评估实验与 A/B 对比。</p>' +
        "</div>" +
        '<div class="page-actions">' + runnerBadgeHtml() +
          (E.tab === "datasets" && !store.state.demo
            ? '<button type="button" class="btn btn-sm btn-primary" data-eval-action="new-run">新建实验</button>'
            : "") +
        "</div>" +
      "</div>" +
      tabsHtml() +
      '<div id="evalBody" class="eval-body"></div>';
    renderBody();
  }

  function handleAction(action, el) {
    if (action === "new-run") { openRunDialog(); return; }
    if (action === "new-dataset") { openDatasetDialog(""); return; }
    if (action === "edit-dataset") {
      if (!E.selectedDatasetId) return;
      openDatasetDialog(E.selectedDatasetId);
      return;
    }
    if (action === "add-item") {
      if (!E.selectedDatasetId) return;
      openItemDialog(E.selectedDatasetId, "");
      return;
    }
    if (action === "edit-item") {
      openItemDialog(E.selectedDatasetId, el.getAttribute("data-item-id"));
      return;
    }
    if (action === "delete-item") {
      var ds = findDataset(E.selectedDatasetId);
      if (!ds) return;
      var itemId = el.getAttribute("data-item-id");
      var target = null;
      ds.items.forEach(function (it) { if (it.id === itemId) target = it; });
      if (!target) return;
      ui.confirm({
        title: "删除条目",
        message: "将删除条目「" + target.query + "」。此操作不可恢复。",
        confirmLabel: "删除",
        danger: true
      }).then(function (ok) {
        if (!ok) return;
        ds.items = ds.items.filter(function (it) { return it.id !== itemId; });
        if (useServerDatasets()) {
          syncDatasetItemsToServer(ds).then(function () {
            renderBody();
            ui.toast("条目已删除", "ok");
          }, function (err) {
            ui.toast("删除失败：" + ((err && err.message) || "未知错误"), "err");
          });
        } else {
          saveDatasets();
          renderBody();
          ui.toast("条目已删除", "ok");
        }
      });
      return;
    }
    if (action === "delete-dataset") {
      var d = findDataset(E.selectedDatasetId);
      if (!d) return;
      ui.confirm({
        title: "删除数据集",
        message: "将删除数据集「" + d.name + "」及其 " + d.items.length + " 条条目。此操作不可恢复。",
        confirmLabel: "删除数据集",
        danger: true
      }).then(function (ok) {
        if (!ok) return;
        function removed() {
          E.datasets = E.datasets.filter(function (x) { return x.id !== d.id; });
          E.selectedDatasetId = E.datasets[0] ? E.datasets[0].id : "";
          renderBody();
          ui.toast("数据集「" + d.name + "」已删除", "ok");
        }
        if (useServerDatasets() && store.state.api && typeof store.state.api.deleteEvalDataset === "function") {
          store.state.api.deleteEvalDataset(d.id).then(removed, function (err) {
            ui.toast("删除失败：" + ((err && err.message) || "未知错误"), "err");
          });
        } else {
          removed();
          saveDatasets();
        }
      });
      return;
    }
    if (action === "toggle-server-datasets") {
      if (store.state.demo) return;
      setUseServerDatasets(!useServerDatasets());
      E.datasets = [];
      E.datasetsError = "";
      loadServerDatasets().then(function () {
        renderPage();
        ui.toast(useServerDatasets() ? "已切换为服务端数据集（logs/evaluation.db）" : "已切换为浏览器本地数据集", "ok");
      });
      return;
    }
    if (action === "import-file") {
      E.importTargetId = E.selectedDatasetId || "";
      var input = document.getElementById("evalImportInput");
      if (input) { input.value = ""; input.click(); }
      return;
    }
    if (action === "retry-runs") {
      E.runsLoaded = false;
      E.runsError = "";
      loadRuns(true);
      return;
    }
    if (action === "try-demo") {
      el.disabled = true;
      store.enableDemo().then(function () {
        E.runsLoaded = false;
        E.runsError = "";
        E.runs = [];
        E.selectedRunId = "";
        E.compareA = "";
        E.compareB = "";
        E.selectedDatasetId = "";
        ensureDatasets();
        renderPage();
        if (E.tab !== "datasets") loadRuns(true);
      }, function () { el.disabled = false; });
      return;
    }
    if (action === "go-datasets") {
      router.replace("evaluation", { tab: "datasets" });
      return;
    }
    if (action === "copy-run-config") {
      var rid = el.getAttribute("data-run-id");
      var run = null;
      E.runs.forEach(function (r) { if (r.run_id === rid) run = r; });
      if (!run) return;
      ui.copyWithToast(JSON.stringify({ run_id: run.run_id, name: run.name, dataset: run.dataset, kb: run.kb, config: run.config }, null, 2), "实验配置已复制");
      return;
    }
    if (action === "export-compare-json") { exportCompareJson(); return; }
    if (action === "export-compare-csv") { exportCompareCsv(); return; }
  }

  function onClick(event) {
    var tabBtn = event.target.closest("[data-eval-tab]");
    if (tabBtn) {
      router.replace("evaluation", { tab: tabBtn.getAttribute("data-eval-tab") });
      return;
    }
    var dsBtn = event.target.closest("[data-eval-dataset]");
    if (dsBtn) {
      E.selectedDatasetId = dsBtn.getAttribute("data-eval-dataset");
      renderBody();
      return;
    }
    var runBtn = event.target.closest("[data-eval-run]");
    if (runBtn) {
      E.selectedRunId = runBtn.getAttribute("data-eval-run");
      renderBody();
      return;
    }
    var actionEl = event.target.closest("[data-eval-action]");
    if (actionEl) {
      handleAction(actionEl.getAttribute("data-eval-action"), actionEl);
      return;
    }
    var qToggle = event.target.closest("[data-eval-query-toggle]");
    if (qToggle) {
      var key = qToggle.getAttribute("data-eval-query-toggle");
      E.expandedDetail[key] = !E.expandedDetail[key];
      renderBody();
      return;
    }
    var cToggle = event.target.closest("[data-eval-compare-toggle]");
    if (cToggle) {
      var ckey = cToggle.getAttribute("data-eval-compare-toggle");
      E.compareExpanded[ckey] = !E.compareExpanded[ckey];
      renderBody();
    }
  }

  function onChange(event) {
    var t = event.target;
    if (t.id === "evalImportInput") {
      var file = t.files && t.files[0];
      handleImportFile(file);
      return;
    }
    if (t.id === "evalCompareA") {
      var newA = t.value;
      if (newA === E.compareB) E.compareB = E.compareA;
      E.compareA = newA;
      ensureRunSelections();
      renderBody();
      return;
    }
    if (t.id === "evalCompareB") {
      var newB = t.value;
      if (newB === E.compareA) E.compareA = E.compareB;
      E.compareB = newB;
      ensureRunSelections();
      renderBody();
    }
  }

  function onKeydown(event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    var t = event.target;
    if (!t || !t.closest || t.closest("button") || t.closest("input") || t.closest("select") || t.closest("textarea")) return;
    var row = t.closest("[data-eval-query-toggle], [data-eval-compare-toggle]");
    if (!row) return;
    event.preventDefault();
    row.click();
  }

  /* ========================================================================
     初始化 / 生命周期
     ======================================================================== */
  function init() {
    pageEl = document.getElementById("page-evaluation");
    if (!pageEl) return;
    pageEl.addEventListener("click", onClick);
    pageEl.addEventListener("change", onChange);
    pageEl.addEventListener("keydown", onKeydown);
  }

  function show(route) {
    if (!pageEl) return;
    route = route || { params: {} };
    var tab = route.params && route.params.tab ? String(route.params.tab) : "datasets";
    E.tab = ["datasets", "experiments", "comparison"].indexOf(tab) !== -1 ? tab : "datasets";
    ensureDatasets();
    var ready = useServerDatasets() ? loadServerDatasets() : Promise.resolve();
    ready.then(function () {
      if (E.tab !== "datasets") ensureRuns();
      renderPage();
      if (E.tab !== "datasets" && E.runsLoading) renderBody();
    });
  }

  RS.evaluationPage = {
    init: init,
    show: show
  };
})(typeof window !== "undefined" ? window : globalThis);
