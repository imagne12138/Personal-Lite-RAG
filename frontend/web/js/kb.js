/* RAG Studio · Knowledge Bases 页面（三栏：知识库/数据源 · 文档/配置标签页 · 文档 Inspector） */
(function (global) {
  "use strict";

  var RS = global.RagStudio = global.RagStudio || {};
  var util = RS.util;
  var store = RS.store;
  var ui = RS.ui;
  var router = RS.router;

  var esc = util.escapeHtml;
  var icon = util.icon;
  var fmtBytes = util.formatBytes;

  var ALLOWED_EXT = ["pdf", "txt", "md", "markdown", "doc", "docx", "csv", "json", "html", "pptx"];
  var ACCEPT_ATTR = ".pdf,.txt,.md,.markdown,.doc,.docx,.csv,.json,.html,.pptx";

  var TABS = [
    { id: "documents", label: "Documents" },
    { id: "parsing", label: "Parsing & Chunking" },
    { id: "embedding", label: "Embedding & Indexing" },
    { id: "metadata", label: "Metadata" }
  ];

  /* 项目默认配置（conf/config.yaml）的静态说明；前端不直接读取后端配置 */
  var ARCH = {
    splitter: "ChineseRecursiveTextSplitter",
    chunkSize: 500,
    chunkOverlap: 50,
    smallerChunkSize: 0,
    summary: 0,
    embedding: "bge-large-zh",
    dims: 1024,
    vectorStore: "Milvus",
    index: "HNSW",
    indexParams: "M=8 · efConstruction=64",
    metric: "IP",
    reranker: "bge-reranker-large",
    graphragDefaultKb: "rag",
    nebulaSpace: "MedicaKG"
  };

  var pageEl = null;
  var lastRenderedKb = "";
  var uiState = {
    search: "",
    ext: "all",
    status: "all",
    railSearch: "",
    upload: null
  };

  /* ------------------------------------------------------------------------
     工具
     ------------------------------------------------------------------------ */
  function currentFiles() {
    return (store.state.files || []).map(util.normalizeFile);
  }

  function selectedFile() {
    var name = store.state.selectedFile;
    if (!name) return null;
    var files = currentFiles();
    for (var i = 0; i < files.length; i += 1) {
      if (files[i].name === name) return files[i];
    }
    return null;
  }

  function filterFiles(files) {
    var q = uiState.search.trim().toLowerCase();
    return files.filter(function (f) {
      var okExt = uiState.ext === "all" || f.ext === uiState.ext;
      var okStatus = uiState.status === "all" || uiState.status === "indexed";
      var okQ = !q || f.name.toLowerCase().indexOf(q) !== -1;
      return okExt && okStatus && okQ;
    });
  }

  function uniqueExts(files) {
    var seen = {};
    var list = [];
    files.forEach(function (f) {
      if (!seen[f.ext]) {
        seen[f.ext] = true;
        list.push(f.ext);
      }
    });
    return list.sort();
  }

  function graphStatusLabel(status) {
    if (status === "synced") return "已同步";
    if (status === "failed") return "失败";
    if (status === "skipped") return "已跳过";
    return "未记录";
  }

  function graphBadge(file) {
    var status = file.graphStatus || "";
    var kind = status === "synced" ? "ok" : status === "failed" ? "err" : status === "skipped" ? "warn" : "muted";
    var title = file.graphError || file.graphSyncedAt || "尚无同步记录";
    return ui.badge(kind, graphStatusLabel(status), { dot: true, title: title });
  }

  function graphRailText() {
    var sync = store.state.graphSync;
    if (!sync) return "状态未知";
    if (!sync.enabled) return "未启用";
    return sync.auto_sync ? "自动同步" : "手动同步";
  }

  function graphDotClass() {
    var sync = store.state.graphSync;
    if (!sync || !sync.enabled) return "";
    return " ok";
  }

  function statusDotClass() {
    var kind = store.state.status.kind;
    if (kind === "ok") return "ok";
    if (kind === "warn") return "warn";
    if (kind === "err") return "err";
    return "";
  }

  function parserLoaderHtml() {
    var cfg = store.state.parserConfig;
    if (cfg && cfg.mineru_enabled) {
      return 'PDF / Word 使用 <span class="mono">MinerULoader</span> <span class="muted small">' +
        esc(cfg.model_version || "vlm") + "</span>；其余类型仍按扩展名路由";
    }
    return '按扩展名自动路由 <span class="sep">·</span> PDF / Word / TXT / Markdown / CSV / JSON / HTML / PPTX';
  }

  function parserToggleHtml() {
    var cfg = store.state.parserConfig;
    if (!cfg) {
      return '<p class="note top">解析器状态暂时读不到。</p>';
    }
    var enabled = !!cfg.mineru_enabled;
    var configured = !!cfg.mineru_configured;
    var label = enabled ? "关闭 MinerU，恢复本地 PDF / Word 解析" : "启用 MinerU 解析 PDF / Word";
    var disabled = (!configured && !enabled) || store.state.mutating ? " disabled" : "";
    var hint = configured
      ? "只影响之后的解析和重新索引。已经入库的文件要重新索引后才会换解析器。Token 只留在后端配置里。"
      : "后端还没有配置 MinerU token。在 conf/config.yaml 填写 mineru.token 并重启后才能启用。";
    return '<div class="toolbar" style="margin-top:8px">' +
      '<button type="button" class="btn btn-sm" data-action="toggle-mineru"' + disabled + ">" + esc(label) + "</button>" +
      "</div>" +
      '<p class="note top">' + esc(hint) + "</p>";
  }

  function loaderName(ext) {
    var map = {
      pdf: "PDFLoader",
      doc: "DocxLoader",
      docx: "DocxLoader",
      md: "MDParser",
      markdown: "MDParser",
      txt: "TextParser",
      csv: "CSVLoader",
      json: "JSONLoader",
      html: "HTMLLoader",
      pptx: "PPTXLoader"
    };
    return map[ext] || "默认 Loader";
  }

  function specRow(label, valueHtml) {
    return '<div class="spec-row"><div class="spec-label">' + esc(label) + '</div>' +
      '<div class="spec-value">' + valueHtml + "</div></div>";
  }

  function totalChunks(files) {
    return files.reduce(function (sum, f) {
      return sum + (f.chunks === null || f.chunks === undefined ? 0 : Number(f.chunks) || 0);
    }, 0);
  }

  function extOptionsHtml(files) {
    var exts = uniqueExts(files);
    var html = '<option value="all"' + (uiState.ext === "all" ? " selected" : "") + ">全部类型</option>";
    if (uiState.ext !== "all" && exts.indexOf(uiState.ext) === -1) uiState.ext = "all";
    exts.forEach(function (ext) {
      html += '<option value="' + esc(ext) + '"' + (uiState.ext === ext ? " selected" : "") + ">" +
        esc(ext.toUpperCase()) + "</option>";
    });
    return html;
  }

  function countTextForKb(name) {
    var c = store.state.kbCounts[name];
    if (c && c.error) return "—";
    if (c && c.loaded) return String(c.files);
    if (name === store.state.selectedKb && store.state.filesKb === name && !store.state.loadingFiles && !store.state.filesError) {
      return String(store.state.files.length);
    }
    return "…";
  }

  /* ------------------------------------------------------------------------
     渲染 · 侧栏
     ------------------------------------------------------------------------ */
  function kbListHtml() {
    var kbs = store.state.kbs;
    if (!kbs.length) {
      return '<div class="note" style="padding:4px 8px">' +
        (store.state.kbsLoaded ? "暂无知识库" : "加载中…") + "</div>";
    }
    var q = uiState.railSearch.trim().toLowerCase();
    var list = kbs.filter(function (name) {
      return !q || name.toLowerCase().indexOf(q) !== -1;
    });
    if (!list.length) {
      return '<div class="note" style="padding:4px 8px">没有匹配的知识库</div>';
    }
    var dotClass = statusDotClass();
    return list.map(function (name) {
      var active = name === store.state.selectedKb;
      var dotTitle = store.state.status.kind === "ok" ? "后端就绪"
        : store.state.status.kind === "warn" ? (store.state.demo ? "演示模式" : "状态待确认")
          : store.state.status.kind === "err" ? "后端不可达" : "连接中";
      return '<button type="button" class="kb-item' + (active ? " active" : "") + '" data-kb="' + esc(name) + '" ' +
        'title="' + esc(name) + '" aria-current="' + (active ? "true" : "false") + '">' +
        '<span class="kb-dot ' + dotClass + '" title="' + esc(dotTitle) + '"></span>' +
        '<span class="name">' + esc(name) + "</span>" +
        '<span class="count">' + esc(countTextForKb(name)) + "</span></button>";
    }).join("");
  }

  function railHtml() {
    var st = store.state;
    var valid = !!st.selectedKb && st.kbs.indexOf(st.selectedKb) !== -1;
    var busy = st.mutating;
    return '' +
      '<div class="rail-group">' +
        '<div class="rail-label">知识库 <span class="count">' + esc(st.kbsLoaded ? st.kbs.length : "…") + "</span></div>" +
        '<div class="rail-search">' + icon("search", 12) +
          '<input id="kbRailSearch" type="search" class="input" placeholder="搜索知识库…" value="' + esc(uiState.railSearch) + '" aria-label="搜索知识库">' +
        "</div>" +
        '<div class="kb-list" id="kbList">' + kbListHtml() + "</div>" +
        '<button type="button" class="kb-add" data-action="new-kb">' + icon("plus", 13) + "新建知识库</button>" +
      "</div>" +
      '<div class="rail-group">' +
        '<div class="rail-label">数据源 <span class="info-dot" title="GraphRAG 与 NebulaGraph 为全局绑定，不按知识库隔离">i</span></div>' +
        '<div class="ds-list">' +
          '<div class="ds-row"><span class="ds-name">本地上传</span><span class="ds-state"><span class="ds-dot ok"></span>可用</span></div>' +
          '<div class="ds-row" title="全局服务（默认知识库 ' + esc((store.state.graphSync && store.state.graphSync.default_knowledge_base) || ARCH.graphragDefaultKb) + '），非按知识库隔离；此处显示配置状态，不是实时探活">' +
            '<span class="ds-name">GraphRAG <span class="mini-tag">全局</span></span>' +
            '<span class="ds-state"><span class="ds-dot' + graphDotClass() + '"></span>' + esc(graphRailText()) + "</span></div>" +
          '<div class="ds-row" title="全局 Space ' + ARCH.nebulaSpace + '，非按知识库隔离">' +
            '<span class="ds-name">NebulaGraph <span class="mini-tag">全局</span></span>' +
            '<span class="ds-state"><span class="ds-dot"></span>' + esc(ARCH.nebulaSpace) + "</span></div>" +
        "</div>" +
      "</div>" +
      '<div class="kb-rail-foot">' +
        '<div class="rail-label" style="margin-bottom:0">当前知识库操作</div>' +
        '<div class="kb-danger-row">' +
          '<button type="button" class="btn-link danger" data-action="clear-kb"' + (valid && !busy ? "" : " disabled") + '>清空知识库</button>' +
          '<button type="button" class="btn-link danger" data-action="delete-kb"' + (valid && !busy ? "" : " disabled") + '>删除知识库</button>' +
        "</div>" +
      "</div>";
  }

  /* ------------------------------------------------------------------------
     渲染 · 主区域
     ------------------------------------------------------------------------ */
  function skeletonTableHtml() {
    var rows = "";
    for (var i = 0; i < 5; i += 1) {
      rows += '<tr class="skeleton-row">' +
        '<td><span class="sk" style="width:' + (42 + i * 9) + '%"></span></td>' +
        '<td><span class="sk" style="width:32px"></span></td>' +
        '<td class="num"><span class="sk" style="width:48px"></span></td>' +
        '<td class="num"><span class="sk" style="width:28px"></span></td>' +
        '<td><span class="sk" style="width:64px"></span></td>' +
        '<td><span class="sk" style="width:96px"></span></td>' +
        "<td></td></tr>";
    }
    return '<div class="card"><div class="table-scroll"><table class="doc-table" aria-label="文档列表加载中">' +
      "<thead><tr><th>文件名</th><th>类型</th><th class=\"num\">大小</th><th class=\"num\">文本块数</th><th>状态</th><th>创建时间</th><th></th></tr></thead>" +
      "<tbody>" + rows + "</tbody></table></div></div>";
  }

  function docsTableHtml(files) {
    var st = store.state;
    if (st.filesError) {
      return '<div class="empty-card">' + ui.emptyState({
        icon: "alert",
        title: "文件列表加载失败",
        desc: st.filesError,
        actionsHtml: '<button type="button" class="btn btn-sm" data-action="refresh-files">重试</button>'
      }) + "</div>";
    }
    if (st.loadingFiles && !files.length) {
      return skeletonTableHtml();
    }
    if (!files.length) {
      return '<div class="empty-card">' + ui.emptyState({
        icon: "upload",
        title: "还没有文档",
        desc: "上传 PDF、Word、TXT、Markdown 等文件，系统会自动切分并写入向量库。",
        actionsHtml: '<button type="button" class="btn btn-primary btn-sm" data-action="open-upload">' + icon("upload", 13) + "上传文档</button>"
      }) + "</div>";
    }
    var rows = filterFiles(files);
    if (!rows.length) {
      return '<div class="empty-card">' + ui.emptyState({
        icon: "search",
        title: "没有匹配的文档",
        desc: "调整搜索或筛选条件后重试。",
        actionsHtml: '<button type="button" class="btn btn-sm" data-action="clear-filters">清除筛选</button>'
      }) + "</div>";
    }
    var selected = st.selectedFile;
    var body = rows.map(function (f) {
      var isSelected = f.name === selected;
      var chunkText = f.chunks === null || f.chunks === undefined ? "—" : esc(f.chunks);
      var sizeTitle = f.size === null || f.size === undefined ? "" : ' title="' + esc(String(f.size) + " bytes") + '"';
      return '<tr class="doc-row' + (isSelected ? " selected" : "") + '" data-file="' + esc(f.name) + '" tabindex="0" aria-label="文档 ' + esc(f.name) + '">' +
        '<td class="doc-name-cell"><div class="doc-name"><span class="ext" aria-hidden="true">' + esc(f.ext.toUpperCase().slice(0, 4)) + "</span>" +
          '<span class="n" title="' + esc(f.name) + '">' + esc(f.name) + "</span></div></td>" +
        '<td class="ext-cell" data-label="类型">' + esc(f.ext.toUpperCase()) + "</td>" +
        '<td class="num" data-label="大小"' + sizeTitle + ">" + fmtBytes(f.size) + "</td>" +
        '<td class="num" data-label="文本块数">' + chunkText + "</td>" +
        '<td class="cell-status" data-label="状态">' + ui.badge("ok", "Indexed", { icon: "check", title: "已切分并写入向量库" }) + "</td>" +
        '<td class="time" data-label="创建时间">' + esc(f.created || "—") + "</td>" +
        '<td class="doc-actions-cell"><button type="button" class="icon-btn row-menu-btn" data-action="file-menu" data-file="' + esc(f.name) + '" ' +
          'aria-label="更多操作：' + esc(f.name) + '" aria-haspopup="menu">' + icon("more", 14) + "</button></td>" +
        "</tr>";
    }).join("");

    return '<div class="card"><div class="table-scroll"><table class="doc-table" aria-label="文档列表">' +
      "<thead><tr>" +
        '<th scope="col">文件名</th><th scope="col">类型</th>' +
        '<th scope="col" class="num">大小</th><th scope="col" class="num">文本块数</th>' +
        '<th scope="col">状态</th><th scope="col">创建时间</th>' +
        '<th scope="col"><span class="sr-only">操作</span></th>' +
      "</tr></thead><tbody>" + body + "</tbody></table></div></div>";
  }

  function docsCountText(files) {
    var filtered = filterFiles(files);
    if (store.state.loadingFiles && !files.length) return "加载中…";
    if (!files.length) return "0 个文档";
    return filtered.length === files.length
      ? files.length + " 个文档"
      : filtered.length + " / " + files.length + " 个文档";
  }

  function documentsTabHtml(files) {
    var st = store.state;
    var uploadDisabled = !st.selectedKb || st.mutating;
    return '' +
      '<div class="toolbar">' +
        '<div class="search-wrap">' + icon("search", 14) +
          '<input id="kbDocSearch" type="search" class="input" placeholder="搜索文件名…" value="' + esc(uiState.search) + '" aria-label="搜索文档">' +
        "</div>" +
        '<select id="kbExtFilter" class="select filter-select" aria-label="按类型筛选">' + extOptionsHtml(files) + "</select>" +
        '<select id="kbStatusFilter" class="select filter-select" aria-label="按状态筛选">' +
          '<option value="all"' + (uiState.status === "all" ? " selected" : "") + ">全部状态</option>" +
          '<option value="indexed"' + (uiState.status === "indexed" ? " selected" : "") + ">Indexed</option>" +
        "</select>" +
        '<span class="spacer"></span>' +
        '<span class="toolbar-count" id="kbDocsCount">' + esc(docsCountText(files)) + "</span>" +
        '<button type="button" class="icon-btn toolbar-icon" data-action="refresh-files" title="刷新文件列表" aria-label="刷新文件列表">' + icon("refresh", 14) + "</button>" +
        '<button type="button" class="btn btn-primary" data-action="open-upload"' + (uploadDisabled ? " disabled" : "") + ">" + icon("upload", 14) + "上传文档</button>" +
      "</div>" +
      '<div id="kbDocsTableWrap">' + docsTableHtml(files) + "</div>" +
      '<p class="kb-docs-note">列表仅包含已成功入库的文件（Indexed）；失败文件会在上传结果中逐项展示。上传仍在一次请求里完成，阶段耗时和日志来自任务记录。</p>';
  }

  function chunkPreviewHtml(files) {
    var st = store.state;
    if (!files.length) {
      return '<div class="empty-card">' + ui.emptyState({
        icon: "file",
        title: "暂无文档",
        desc: "上传文档并完成向量化后，可在此查看切分后的 Chunk。"
      }) + "</div>";
    }
    if (st.chunksError) {
      return '<div class="empty-card">' + ui.emptyState({
        icon: "alert",
        title: "文本块加载失败",
        desc: st.chunksError,
        actionsHtml: '<button type="button" class="btn btn-sm" data-action="refresh-chunks">重试</button>'
      }) + "</div>";
    }
    if (st.loadingChunks || !st.chunkPage) {
      return '<div class="empty-card">' + ui.emptyState({
        icon: "code",
        title: "正在读取文本块…",
        desc: "从向量库分页加载原文、metadata 与 chunk id。"
      }) + "</div>";
    }
    var page = st.chunkPage || { total: 0, items: [], offset: 0, limit: 20 };
    if (!page.items || !page.items.length) {
      return '<div class="empty-card">' + ui.emptyState({
        icon: "code",
        title: "没有文本块",
        desc: st.chunksFile ? "该文件在向量库中没有可展示的文本块。" : "当前知识库还没有可展示的文本块。"
      }) + "</div>";
    }
    var offset = Number(page.offset) || 0;
    var limit = Number(page.limit) || 20;
    var total = Number(page.total) || 0;
    var cards = page.items.map(function (item, index) {
      var meta = "";
      try { meta = JSON.stringify(item.metadata || {}); } catch (_) { meta = ""; }
      return '<article class="card chunk-card">' +
        '<div class="chunk-card-head"><span class="mono">' + esc(item.id || "—") + "</span>" +
        '<span class="muted small">' + (offset + index + 1) + " / " + total + "</span></div>" +
        '<pre class="chunk-text">' + esc(item.text || "") + "</pre>" +
        (meta ? '<div class="chunk-meta mono">' + esc(meta) + "</div>" : "") +
        "</article>";
    }).join("");
    var prevDisabled = offset <= 0 ? " disabled" : "";
    var nextDisabled = offset + limit >= total ? " disabled" : "";
    return '<div class="chunk-list">' + cards + "</div>" +
      '<div class="toolbar chunk-pager">' +
        '<span class="toolbar-count">' + total + " 个文本块</span>" +
        '<span class="spacer"></span>' +
        '<button type="button" class="btn btn-sm" data-action="chunks-prev"' + prevDisabled + ">上一页</button>" +
        '<button type="button" class="btn btn-sm" data-action="chunks-next"' + nextDisabled + ">下一页</button>" +
      "</div>";
  }

  function parsingTabHtml(files) {
    var chunkFile = store.state.chunksFile || "";
    var fileOptions = '<option value="">全部文档</option>' + files.map(function (f) {
      return '<option value="' + esc(f.name) + '"' + (f.name === chunkFile ? " selected" : "") + ">" + esc(f.name) + "</option>";
    }).join("");

    return '<div class="kb-config">' +
      '<div class="notice-box">' + icon("info", 14) +
        "<div><b>静态默认配置说明</b> · 以下数值来自项目默认配置，前端不直接读取后端配置；实时配置接口 " +
        '<span class="mono-chip">GET /api/retrieval/config</span> 待接入。</div></div>' +
      '<div class="cfg-section">' +
        '<div class="cfg-section-title"><span>解析与切分</span><span class="section-meta">只读</span></div>' +
        '<div class="card"><div class="spec-list">' +
          specRow("Splitter", '<span class="mono">' + esc(ARCH.splitter) + "</span>") +
          specRow("Chunk Size / Overlap", '<span class="mono">' + ARCH.chunkSize + " / " + ARCH.chunkOverlap + "</span>") +
          specRow("smaller_chunk_size", '<span class="mono">' + ARCH.smallerChunkSize + '</span> <span class="muted small">关闭</span>') +
          specRow("summary", '<span class="mono">' + ARCH.summary + '</span> <span class="muted small">关闭</span>') +
          specRow("Loader", parserLoaderHtml()) +
        "</div></div>" +
        parserToggleHtml() +
      "</div>" +
      '<div class="cfg-section">' +
        '<div class="cfg-section-title"><span>Chunk 预览</span><span class="section-meta">' + (files.length ? esc(files.length + " 个文档") : "") + "</span></div>" +
        (files.length
          ? '<div class="toolbar" style="margin-top:0"><select id="kbChunkFile" class="select kb-file-select" aria-label="按文件筛选 Chunk">' + fileOptions + "</select></div>"
          : "") +
        chunkPreviewHtml(files) +
      "</div>" +
    "</div>";
  }

  function embeddingTabHtml(files) {
    var indexedCount = files.length;
    var chunks = totalChunks(files);
    var kb = store.state.selectedKb;
    var syncTable = files.length
      ? '<div class="card"><div class="table-scroll"><table class="cfg-table" aria-label="GraphRAG 同步状态">' +
          "<thead><tr><th>文件</th><th>向量索引</th><th>GraphRAG 同步</th></tr></thead><tbody>" +
          files.map(function (f) {
            return "<tr><td>" + esc(f.name) + "</td>" +
              "<td>" + ui.badge("ok", "Indexed", { icon: "check" }) + "</td>" +
              "<td>" + graphBadge(f) + "</td></tr>";
          }).join("") +
          "</tbody></table></div></div>"
      : '<div class="empty-card">' + ui.emptyState({ icon: "layers", title: "暂无同步记录", desc: "上传文档后，此处将展示逐文件 GraphRAG 同步状态。" }) + "</div>";

    return '<div class="kb-config">' +
      '<div class="notice-box">' + icon("info", 14) +
        "<div><b>静态默认配置说明</b> · 嵌入 / 索引 / 重排模型信息来自项目默认配置；实时配置接口 " +
        '<span class="mono-chip">GET /api/retrieval/config</span> 待接入。</div></div>' +
      '<div class="cfg-section">' +
        '<div class="cfg-section-title"><span>索引概况</span><span class="section-meta">来自 list_files 汇总</span></div>' +
        '<div class="card"><div class="stat-inline">' +
          '<div class="metric-item"><span class="metric-value">' + indexedCount + " / " + files.length + '</span><span class="metric-label">Indexed Files</span></div>' +
          '<div class="metric-item"><span class="metric-value">' + chunks + '</span><span class="metric-label">Chunks</span></div>' +
          '<div class="metric-item"><span class="metric-value">' + esc(latestTaskText()) + '</span><span class="metric-label">最近任务</span></div>' +
        "</div></div>" +
      "</div>" +
      '<div class="cfg-section">' +
        '<div class="cfg-section-title"><span>Embedding &amp; Indexing</span><span class="section-meta">只读</span></div>' +
        '<div class="card"><div class="spec-list">' +
          specRow("Embedding", esc(ARCH.embedding)) +
          specRow("Dimensions", '<span class="mono">' + ARCH.dims + "</span>") +
          specRow("Vector Store", esc(ARCH.vectorStore)) +
          specRow("Collection", '<span class="mono">' + esc(kb) + "</span>") +
          specRow("Index", esc(ARCH.index) + ' <span class="muted small">' + esc(ARCH.indexParams) + "</span>") +
          specRow("Metric", esc(ARCH.metric) + ' <span class="muted small">normalized · ≈ cosine</span>') +
          specRow("Reranker", esc(ARCH.reranker) + ' <span class="muted small">cross-encoder</span>') +
        "</div></div>" +
      "</div>" +
      '<div class="cfg-section">' +
        '<div class="cfg-section-title"><span>GraphRAG Sync</span><span class="info-dot" title="GraphRAG 与 NebulaGraph 为全局绑定，不按知识库隔离">i</span></div>' +
        '<div class="notice-box" style="margin-bottom:10px">' + icon("info", 14) +
          "<div>GraphRAG 为全局服务（默认知识库 <span class=\"mono-chip\">" + esc(ARCH.graphragDefaultKb) + "</span>），NebulaGraph 为全局空间 " +
          '<span class="mono-chip">' + esc(ARCH.nebulaSpace) + "</span>，均<b>非按知识库隔离</b>；同步失败不影响向量检索。没有记录的文件显示「未记录」，不会补成已同步。</div></div>" +
        syncTable +
      "</div>" +
    "</div>";
  }

  function filePipelineHtml(file) {
    var parts = [];
    if (file.loader) parts.push(esc(file.loader));
    if (file.splitter) parts.push(esc(file.splitter));
    if (file.version !== null && file.version !== undefined && !isNaN(file.version)) {
      parts.push("v" + esc(file.version));
    }
    if (!parts.length) return '<span class="muted">—</span>';
    return '<span class="mono small">' + parts.join(" · ") + "</span>";
  }

  function currentDetail() {
    var detail = store.state.kbDetail;
    if (!detail || detail.knowledge_base_name !== store.state.selectedKb) return null;
    return detail;
  }

  function detailField(key) {
    var st = store.state;
    if (st.loadingDetail && !currentDetail()) return '<span class="muted">加载中…</span>';
    if (st.kbDetailError && !currentDetail()) return '<span class="muted">' + esc(st.kbDetailError) + "</span>";
    var detail = currentDetail();
    if (!detail) return '<span class="muted">—</span>';
    var value = detail[key];
    if (value === null || value === undefined || value === "") return '<span class="muted">—</span>';
    return '<span class="mono">' + esc(value) + "</span>";
  }

  function detailEmbeddingHtml() {
    var st = store.state;
    if (st.loadingDetail && !currentDetail()) return '<span class="muted">加载中…</span>';
    if (st.kbDetailError && !currentDetail()) return '<span class="muted">' + esc(st.kbDetailError) + "</span>";
    var detail = currentDetail();
    var name = detail && detail.embed_model ? String(detail.embed_model) : "";
    if (!name) return '<span class="muted">—</span>';
    return esc(name) + ' <span class="muted small">' + ARCH.dims + " 维 · 维度来自默认配置</span>";
  }

  function metadataTabHtml(files) {
    var kb = store.state.selectedKb;
    var chunks = totalChunks(files);
    var filesCard;
    if (!files.length) {
      filesCard = '<div class="empty-card">' + ui.emptyState({ icon: "file", title: "暂无文件元数据", desc: "上传文档后可在此查看文件名、类型、大小、块数与创建时间。" }) + "</div>";
    } else {
      filesCard = '<div class="card"><div class="table-scroll"><table class="cfg-table" aria-label="文件元数据">' +
        "<thead><tr><th>文件名</th><th>类型</th><th class=\"num\">大小</th><th class=\"num\">文本块数</th><th>创建时间</th><th>Loader / Splitter / 版本</th></tr></thead><tbody>" +
        files.map(function (f) {
          return "<tr><td>" + esc(f.name) + "</td>" +
            '<td class="mono">' + esc(f.ext) + "</td>" +
            '<td class="num mono" title="' + esc(f.size === null || f.size === undefined ? "" : String(f.size) + " bytes") + '">' + fmtBytes(f.size) + "</td>" +
            '<td class="num mono">' + (f.chunks === null || f.chunks === undefined ? "—" : esc(f.chunks)) + "</td>" +
            '<td class="mono muted">' + esc(f.created || "—") + "</td>" +
            "<td>" + filePipelineHtml(f) + "</td></tr>";
        }).join("") +
        "</tbody></table></div></div>";
    }

    return '<div class="kb-config">' +
      '<div class="cfg-section">' +
        '<div class="cfg-section-title"><span>Knowledge Base</span><span class="section-meta">GET /api/kb/detail</span></div>' +
        '<div class="card"><div class="spec-list">' +
          specRow("Name", '<span class="mono">' + esc(kb) + "</span>") +
          specRow("Vector Store", detailField("vector_store_type")) +
          specRow("Embedding", detailEmbeddingHtml()) +
          specRow("Documents", '<span class="mono">' + files.length + "</span>") +
          specRow("Chunks", '<span class="mono">' + chunks + "</span>") +
          specRow("Created", detailField("create_time")) +
        "</div></div>" +
      "</div>" +
      '<div class="cfg-section">' +
        '<div class="cfg-section-title"><span>Files Metadata</span><span class="section-meta">' + files.length + " 个文件</span></div>" +
        filesCard +
      "</div>" +
    "</div>";
  }

  function tabContentHtml(tab, files) {
    if (tab === "parsing") return parsingTabHtml(files);
    if (tab === "embedding") return embeddingTabHtml(files);
    if (tab === "metadata") return metadataTabHtml(files);
    return documentsTabHtml(files);
  }

  function mainHtml() {
    var st = store.state;
    if (!st.kbsLoaded) {
      return '<div class="card">' + ui.emptyState({ icon: "database", title: "加载知识库…", desc: "正在读取知识库列表。" }) + "</div>";
    }
    if (st.kbsError) {
      return '<div class="empty-card kb-empty-page">' + ui.emptyState({
        icon: "alert",
        title: "知识库列表加载失败",
        desc: st.kbsError,
        actionsHtml: '<button type="button" class="btn btn-sm" data-action="retry-kbs">重试连接</button>'
      }) + "</div>";
    }
    if (!st.kbs.length) {
      return '<div class="empty-card kb-empty-page">' + ui.emptyState({
        icon: "database",
        title: "还没有知识库",
        desc: "创建一个知识库，然后上传文档进行切分、向量化与检索。",
        actionsHtml: '<button type="button" class="btn btn-primary btn-sm" data-action="new-kb">' + icon("plus", 13) + "新建知识库</button>"
      }) + "</div>";
    }
    if (!st.selectedKb) {
      return '<div class="empty-card kb-empty-page">' + ui.emptyState({
        icon: "database",
        title: "请选择一个知识库",
        desc: "从左侧列表或全局切换器中选择知识库。",
        actionsHtml: '<button type="button" class="btn btn-sm" data-action="new-kb">' + icon("plus", 13) + "新建知识库</button>"
      }) + "</div>";
    }

    var files = currentFiles();
    var tab = TABS.some(function (t) { return t.id === st.kbTab; }) ? st.kbTab : "documents";
    var loading = st.loadingFiles && !files.length;
    var chunks = totalChunks(files);
    var metrics = loading
      ? { docs: "…", indexed: "…", chunks: "…" }
      : { docs: String(files.length), indexed: String(files.length), chunks: String(chunks) };

    var tabsHtml = TABS.map(function (t) {
      var active = t.id === tab;
      var count = t.id === "documents" && !loading ? '<span class="count">' + files.length + "</span>" : "";
      return '<button type="button" role="tab" aria-selected="' + (active ? "true" : "false") + '" aria-controls="kbPanel" class="tab' + (active ? " active" : "") + '" ' +
        'data-tab="' + t.id + '" id="kbTab-' + t.id + '" tabindex="' + (active ? "0" : "-1") + '">' + esc(t.label) + count + "</button>";
    }).join("");

    return '' +
      '<div class="kb-head">' +
        '<div class="kb-title-group"><h2 class="mono" title="' + esc(st.selectedKb) + '">' + esc(st.selectedKb) + '</h2><span class="kb-kind">Knowledge Base</span></div>' +
        '<div class="metrics-strip" aria-label="知识库统计">' +
          '<div class="metric-item"><span class="metric-value">' + metrics.docs + '</span><span class="metric-label">Documents</span></div>' +
          '<div class="metric-item"><span class="metric-value">' + metrics.indexed + '</span><span class="metric-label">Indexed</span></div>' +
          '<div class="metric-item"><span class="metric-value">' + metrics.chunks + '</span><span class="metric-label">Chunks</span></div>' +
        "</div>" +
      "</div>" +
      '<div class="tabs" role="tablist" aria-label="知识库视图">' + tabsHtml + "</div>" +
      '<div class="kb-tabpanel" id="kbPanel" role="tabpanel" aria-labelledby="kbTab-' + tab + '">' +
        tabContentHtml(tab, files) +
      "</div>";
  }

  /* ------------------------------------------------------------------------
     渲染 · Inspector
     ------------------------------------------------------------------------ */
  function stageRecord(name) {
    var stages = store.state.fileStages || [];
    for (var i = 0; i < stages.length; i += 1) {
      if (stages[i].stage === name) return stages[i];
    }
    return null;
  }

  function stageTitle(record, fallback) {
    if (!record) return fallback;
    var parts = [record.status || ""];
    if (record.duration_ms !== null && record.duration_ms !== undefined) parts.push(record.duration_ms + " ms");
    if (record.error) parts.push(record.error);
    return parts.join(" · ");
  }

  function pipelineHtml() {
    var uploaded = stageRecord("uploaded");
    var indexing = stageRecord("indexing");
    var graph = stageRecord("graphrag");
    var steps = [
      { key: "uploaded", label: "上传", record: uploaded, split: true },
      { key: "parsing", label: "解析", record: indexing, split: false },
      { key: "chunking", label: "切分", record: indexing, split: false },
      { key: "embedding", label: "向量化", record: indexing, split: false },
      { key: "indexed", label: "索引", record: indexing, split: true }
    ];
    var html = '<div class="pipeline">' + steps.map(function (step) {
      var cls = "";
      var title = "尚无任务记录";
      if (step.record && step.split) {
        cls = step.record.status === "failed" ? " failed" : (step.record.status === "done" ? " done" : "");
        title = stageTitle(step.record, step.key);
      } else if (step.record && !step.split) {
        cls = step.record.status === "failed" ? " failed" : "";
        title = "索引链路未单独计时" + (step.record.duration_ms != null ? " · 整段 " + step.record.duration_ms + " ms" : "");
      }
      return '<div class="pipeline-step' + cls + '" title="' + esc(title) + '"><span class="pipeline-dot"></span><span>' + esc(step.label) + "</span></div>";
    }).join("") + "</div>";
    if (graph) {
      html += '<p class="pipeline-note">GraphRAG：' + esc(graph.status || "") +
        (graph.duration_ms != null ? " · " + esc(String(graph.duration_ms)) + " ms" : "") +
        (graph.error ? " · " + esc(graph.error) : "") + "</p>";
    }
    return html;
  }

  function taskLogsHtml() {
    var logs = store.state.fileLogs || [];
    if (store.state.fileTaskLoading) {
      return '<span class="note">正在读取处理日志…</span>';
    }
    if (!logs.length) {
      return '<span class="note">还没有这个文件的处理日志。上传、重新索引、删除或图谱同步之后会写在这里。</span>';
    }
    return '<ul class="task-log">' + logs.map(function (item) {
      return "<li><span class=\"mono muted\">" + esc(item.created_at || "") + "</span> " +
        esc(item.message || "") + "</li>";
    }).join("") + "</ul>";
  }

  function latestTaskText() {
    var task = store.state.latestTask;
    if (!task) return "尚无记录";
    var kind = { upload: "上传", reindex: "重新索引", delete: "删除", sync: "图谱同步" }[task.kind] || task.kind;
    var status = task.status === "done" ? "完成" : task.status === "failed" ? "失败" : task.status;
    return kind + " · " + status;
  }

  function inspectorHtml(file) {
    var kb = store.state.selectedKb;
    return '' +
      '<div class="kb-inspector-head">' +
        '<div class="ih-main">' +
          '<div class="kb-inspector-kicker">Document Inspector</div>' +
          '<h3 class="kb-inspector-title" title="' + esc(file.name) + '">' + esc(file.name) + "</h3>" +
          '<div class="kb-inspector-meta">' +
            '<span class="mono muted small">' + esc(file.ext.toUpperCase()) + "</span>" +
            ui.badge("ok", "Indexed", { icon: "check", title: "已切分并写入向量库" }) +
          "</div>" +
        "</div>" +
        '<button type="button" class="icon-btn" data-action="close-inspector" aria-label="关闭文档详情">' + icon("close") + "</button>" +
      "</div>" +
      '<div class="kb-inspector-body">' +
        '<div class="actions-row">' +
          '<button type="button" class="btn btn-sm" data-action="view-chunks">查看 Chunks</button>' +
          '<button type="button" class="btn btn-sm btn-ghost" data-action="open-retrieval">在 Retrieval Lab 中打开</button>' +
        "</div>" +
        '<section class="insp-section first">' +
          '<div class="insp-label">处理流程</div>' +
          pipelineHtml() +
          '<p class="pipeline-note">上传和索引只记录实际测到的耗时。解析、切分、向量化在索引链路里一次完成，没有单独计时。</p>' +
        "</section>" +
        '<section class="insp-section">' +
          '<div class="insp-label">基础信息</div>' +
          '<div class="meta-grid">' +
            '<div class="mg-item"><span class="mg-label">类型</span><span class="mg-value mono">' + esc(file.ext.toUpperCase()) + "</span></div>" +
            '<div class="mg-item"><span class="mg-label">大小</span><span class="mg-value mono">' + fmtBytes(file.size) + "</span></div>" +
            '<div class="mg-item"><span class="mg-label">文本块数</span><span class="mg-value mono">' + (file.chunks === null || file.chunks === undefined ? "—" : esc(file.chunks)) + "</span></div>" +
            '<div class="mg-item"><span class="mg-label">创建时间</span><span class="mg-value mono">' + esc(file.created || "—") + "</span></div>" +
            '<div class="mg-item"><span class="mg-label">所属知识库</span><span class="mg-value mono">' + esc(kb) + "</span></div>" +
            '<div class="mg-item"><span class="mg-label">文件名 MD5</span><span class="mg-value mono"' + (file.source ? ' title="' + esc(file.source) + '"' : "") + ">" + esc(file.source || "—") + "</span></div>" +
          "</div>" +
        "</section>" +
        '<section class="insp-section">' +
          '<div class="insp-label">处理配置 <span class="section-meta">块大小为默认配置</span></div>' +
          '<div class="meta-grid">' +
            '<div class="mg-item wide"><span class="mg-label">切分器</span><span class="mg-value mono">' + esc(file.splitter || ARCH.splitter) + "</span></div>" +
            '<div class="mg-item"><span class="mg-label">Chunk Size / Overlap</span><span class="mg-value mono">' + ARCH.chunkSize + " / " + ARCH.chunkOverlap + "</span></div>" +
            '<div class="mg-item"><span class="mg-label">Loader</span><span class="mg-value mono">' + esc(file.loader || loaderName(file.ext)) + "</span></div>" +
            '<div class="mg-item"><span class="mg-label">Embedding</span><span class="mg-value">' + esc(ARCH.embedding) + ' <span class="muted mono">' + ARCH.dims + "d</span></span></div>" +
            '<div class="mg-item"><span class="mg-label">Vector Store</span><span class="mg-value">' + esc(ARCH.vectorStore) + " · " + esc(ARCH.index) + "/" + esc(ARCH.metric) + "</span></div>" +
            '<div class="mg-item"><span class="mg-label">GraphRAG</span><span class="mg-value">Global · <span class="mono">' + esc(ARCH.graphragDefaultKb) + "</span></span></div>" +
            '<div class="mg-item"><span class="mg-label">NebulaGraph</span><span class="mg-value">Global · <span class="mono">' + esc(ARCH.nebulaSpace) + "</span></span></div>" +
          "</div>" +
        "</section>" +
        '<section class="insp-section">' +
          '<div class="insp-label">文件级操作</div>' +
          '<div class="actions-row" style="margin:0;padding:0;border:none">' +
            '<button type="button" class="btn btn-sm" data-action="reindex-file" data-file="' + esc(file.name) + '"' + (store.state.mutating ? " disabled" : "") + ">重新索引</button>" +
            '<button type="button" class="btn btn-sm" data-action="sync-graph" data-file="' + esc(file.name) + '"' + (store.state.mutating ? " disabled" : "") + ">重试图谱同步</button>" +
            '<span class="spacer"></span>' +
            '<button type="button" class="btn btn-sm btn-ghost danger" data-action="delete-file" data-file="' + esc(file.name) + '"' + (store.state.mutating ? " disabled" : "") + ">" + icon("trash", 13) + "删除文件</button>" +
          "</div>" +
          '<p class="note top">重新索引会按当前配置重写该文件的向量。图谱同步' +
            (file.graphStatus ? "：" + esc(graphStatusLabel(file.graphStatus)) + (file.graphSyncedAt ? " · " + esc(file.graphSyncedAt) : "") : "：未记录") +
            (file.graphError ? "。 " + esc(file.graphError) : "") + "。</p>" +
        "</section>" +
        '<details class="collapse">' +
          '<summary><span class="chev">' + icon("chevRight", 12) + '</span>处理日志<span class="collapse-count">' + ((store.state.fileLogs || []).length) + "</span></summary>" +
          '<div class="collapse-body">' + taskLogsHtml() + "</div>" +
        "</details>" +
      "</div>";
  }

  function syncInspector() {
    if (!pageEl) return;
    var layout = pageEl.querySelector("#kbLayout");
    var insp = pageEl.querySelector("#kbInspector");
    var backdrop = pageEl.querySelector("#kbInspectorBackdrop");
    if (!layout || !insp) return;
    var file = selectedFile();
    if (!file) {
      layout.classList.remove("has-inspector");
      insp.hidden = true;
      insp.innerHTML = "";
      if (backdrop) backdrop.hidden = true;
      return;
    }
    layout.classList.add("has-inspector");
    insp.hidden = false;
    if (backdrop) backdrop.hidden = false;
    insp.innerHTML = inspectorHtml(file);
  }

  /* ------------------------------------------------------------------------
     渲染入口
     ------------------------------------------------------------------------ */
  function renderAll() {
    if (!pageEl) return;
    if (lastRenderedKb !== store.state.selectedKb) {
      lastRenderedKb = store.state.selectedKb;
      uiState.search = "";
      uiState.ext = "all";
      uiState.status = "all";
    }
    pageEl.innerHTML =
      '<div class="kb-layout" id="kbLayout">' +
        '<aside class="kb-rail" id="kbRail" aria-label="知识库与数据源">' + railHtml() + "</aside>" +
        '<section class="kb-main" id="kbMain" aria-label="知识库内容">' + mainHtml() + "</section>" +
        '<aside class="kb-inspector" id="kbInspector" aria-label="文档详情" hidden></aside>' +
      "</div>" +
      '<button type="button" class="sheet-backdrop" id="kbInspectorBackdrop" aria-label="关闭文档详情" hidden></button>';
    syncInspector();
  }

  function renderRailOnly() {
    if (!pageEl) return;
    var rail = pageEl.querySelector("#kbRail");
    if (rail) rail.innerHTML = railHtml();
  }

  function renderMainOnly() {
    if (!pageEl) return;
    var main = pageEl.querySelector("#kbMain");
    if (main) main.innerHTML = mainHtml();
  }

  function renderKbListOnly() {
    if (!pageEl) return;
    var list = pageEl.querySelector("#kbList");
    if (list) list.innerHTML = kbListHtml();
  }

  function renderDocsTableOnly() {
    if (!pageEl) return;
    var files = currentFiles();
    var wrap = pageEl.querySelector("#kbDocsTableWrap");
    if (wrap) wrap.innerHTML = docsTableHtml(files);
    var count = pageEl.querySelector("#kbDocsCount");
    if (count) count.textContent = docsCountText(files);
  }

  function onFileChange() {
    if (!pageEl) return;
    var files = currentFiles();
    var wrap = pageEl.querySelector("#kbDocsTableWrap");
    if (wrap) wrap.innerHTML = docsTableHtml(files);
    syncInspector();
  }

  /* ------------------------------------------------------------------------
     新建知识库
     ------------------------------------------------------------------------ */
  function validateKbName(raw) {
    var name = String(raw || "").trim();
    if (!name) return "请输入知识库名称";
    if (/[一-鿿]/.test(name)) return "知识库名称暂不支持中文，请使用字母、数字、下划线、连字符或点";
    if (name.length > 50) return "知识库名称长度不能超过 50 个字符";
    if (!/^[A-Za-z0-9]/.test(name)) return "知识库名称必须以字母或数字开头";
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,49}$/.test(name)) {
      return "知识库名称只能包含字母、数字、下划线、连字符和点，不能包含空格或特殊字符";
    }
    if (store.state.kbs.indexOf(name) !== -1) return "已存在同名知识库";
    return "";
  }

  function openCreateDialog() {
    var body = document.createElement("div");
    body.innerHTML =
      '<div class="field">' +
        '<label class="field-label" for="newKbName">知识库名称</label>' +
        '<input id="newKbName" class="input" type="text" maxlength="50" autocomplete="off" placeholder="例如 rag_docs" aria-describedby="newKbHint newKbError">' +
      "</div>" +
      '<p class="field-hint" id="newKbHint">支持字母、数字、下划线、连字符和点，必须以字母或数字开头，长度 1–50；暂不支持中文与空格。</p>' +
      '<div class="field-error" id="newKbError" role="alert" hidden></div>';

    var submitFn = null;
    ui.openDialog({
      title: "新建知识库",
      sub: "创建后可在其中上传文档并建立向量索引。",
      size: "sm",
      body: body,
      actions: [
        { label: "取消", id: "newKbCancel", onClick: function (close) { close("cancel"); return false; } },
        { label: "创建", tone: "primary", id: "newKbSubmit", onClick: function (close, btn) { return submitFn ? submitFn(close, btn) : false; } }
      ],
      onMount: function (bodyEl, close, api) {
        var input = bodyEl.querySelector("#newKbName");
        var errEl = bodyEl.querySelector("#newKbError");
        var submitBtn = api.getButton("newKbSubmit");

        function showError(message) {
          errEl.textContent = message;
          errEl.hidden = !message;
          if (message) input.setAttribute("aria-invalid", "true");
          else input.removeAttribute("aria-invalid");
        }

        submitFn = async function (closeFn, btn) {
          var name = input.value.trim();
          var error = validateKbName(name);
          if (error) {
            showError(error);
            input.focus();
            return false;
          }
          showError("");
          var prev = btn.textContent;
          btn.disabled = true;
          btn.textContent = "创建中…";
          try {
            await store.createKb(name);
            ui.toast("知识库「" + name + "」创建成功", "ok");
            closeFn("action");
            return false;
          } catch (err) {
            showError("创建失败：" + ((err && err.message) || "未知错误"));
            btn.disabled = false;
            btn.textContent = prev;
            return false;
          }
        };

        input.addEventListener("input", function () { showError(""); });
        input.addEventListener("keydown", function (event) {
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            if (submitBtn && !submitBtn.disabled) submitBtn.click();
          }
        });
      },
      initialFocus: "#newKbName"
    });
  }

  /* ------------------------------------------------------------------------
     上传文档对话框
     ------------------------------------------------------------------------ */
  function fileExtFromName(name) {
    var match = /\.([^.]+)$/.exec(String(name || ""));
    return match ? match[1].toLowerCase() : "";
  }

  function renderUploadState() {
    var up = uiState.upload;
    if (!up || !up.refs) return;

    var html = "";
    if (up.uploading) {
      html = (up.active || []).map(function (file) {
        return '<div class="upload-row">' +
          '<div class="ur-main"><div class="ur-name" title="' + esc(file.name) + '">' + esc(file.name) + "</div>" +
          '<div class="ur-sub">' + fmtBytes(file.size) + " · 正在保存、切分并向量化…</div></div>" +
          '<div class="ur-status">' + ui.badge("processing", "处理中", { dot: true }) + "</div></div>";
      }).join("");
    } else if (up.results) {
      html = up.results.map(function (r) {
        var isOk = r.status === "ok";
        var errMsg = String(r.message || "处理失败");
        return '<div class="upload-row' + (isOk ? "" : " err") + '">' +
          '<div class="ur-main"><div class="ur-name" title="' + esc(r.name) + '">' + esc(r.name) + "</div>" +
          '<div class="ur-sub">' + fmtBytes(r.size) + (isOk ? " · Indexed" : " · " + esc(errMsg)) + "</div></div>" +
          '<div class="ur-status">' + ui.badge(isOk ? "ok" : "err", isOk ? "Indexed" : "Failed", { icon: isOk ? "check" : "alert" }) + "</div>" +
          (isOk ? "" : '<button type="button" class="btn-link ur-copy" data-copy-error="' + esc(errMsg) + '">复制</button>') +
          "</div>";
      }).join("");
    } else {
      html = up.pending.map(function (file, idx) {
        return '<div class="upload-row">' +
          '<div class="ur-main"><div class="ur-name" title="' + esc(file.name) + '">' + esc(file.name) + "</div>" +
          '<div class="ur-sub">' + fmtBytes(file.size) + "</div></div>" +
          '<button type="button" class="icon-btn ur-remove" data-remove-index="' + idx + '" aria-label="移除 ' + esc(file.name) + '">' + icon("close", 13) + "</button>" +
          "</div>";
      }).join("");
    }

    up.refs.list.innerHTML = html;
    up.refs.list.hidden = !html;

    var dropDisabled = up.uploading || !!up.results;
    up.refs.dropzone.classList.toggle("disabled", dropDisabled);
    up.refs.input.disabled = dropDisabled;

    var submit = up.api.getButton("uploadSubmit");
    var cancel = up.api.getButton("uploadCancel");
    if (submit) {
      submit.textContent = up.uploading
        ? "处理中…"
        : (up.results
            ? (up.pending.length ? "重试失败文件" : "完成")
            : "上传并向量化");
      submit.disabled = up.uploading || (!up.results && up.pending.length === 0);
    }
    if (cancel) {
      cancel.textContent = up.results ? "关闭" : "取消";
      cancel.disabled = up.uploading;
    }
  }

  function openUploadDialog() {
    var kb = store.state.selectedKb;
    if (!kb || store.state.mutating) return;
    ui.closeMenu();

    var up = {
      pending: [],
      results: null,
      uploading: false,
      active: [],
      api: null,
      bodyEl: null,
      refs: null
    };
    uiState.upload = up;

    function addFiles(fileList) {
      if (up.uploading || up.results) return;
      var files = Array.prototype.slice.call(fileList || []);
      var existing = {};
      up.pending.forEach(function (f) { existing[f.name + ":" + f.size] = true; });
      var added = 0;
      var rejected = [];
      var duplicates = 0;
      files.forEach(function (file) {
        var ext = fileExtFromName(file.name);
        if (ALLOWED_EXT.indexOf(ext) === -1) {
          rejected.push(file.name);
          return;
        }
        var key = file.name + ":" + file.size;
        if (existing[key]) {
          duplicates += 1;
          return;
        }
        existing[key] = true;
        up.pending.push(file);
        added += 1;
      });
      if (rejected.length) {
        ui.toast("不支持的文件类型：" + rejected.slice(0, 2).join("、") + (rejected.length > 2 ? " 等" : ""), "warn");
      }
      if (!added && duplicates) ui.toast("文件已在待上传列表中", "info");
      renderUploadState();
    }

    async function startUpload() {
      if (up.uploading) return;
      var files = up.pending.slice();
      if (!files.length) return;
      up.uploading = true;
      up.results = null;
      up.active = files.slice();
      renderUploadState();

      try {
        var res = (await store.uploadFiles(store.state.selectedKb, files)) || {};
        var failed = res.failed_files || {};
        up.results = files.map(function (file) {
          if (failed[file.name]) {
            return { name: file.name, size: file.size, status: "err", message: String(failed[file.name]) };
          }
          return { name: file.name, size: file.size, status: "ok" };
        });
        up.pending = files.filter(function (file) { return !!failed[file.name]; });
        var okCount = up.results.filter(function (r) { return r.status === "ok"; }).length;
        var failCount = up.results.length - okCount;
        if (okCount) ui.toast("已上传 " + okCount + " 个文件", "ok");
        if (failCount) ui.toast("有 " + failCount + " 个文件处理失败，可查看原因并重试", "err");
      } catch (err) {
        var msg = (err && err.message) || "上传失败，请稍后重试";
        up.results = files.map(function (file) {
          return { name: file.name, size: file.size, status: "err", message: msg };
        });
        up.pending = files.slice();
        ui.toast("上传失败：" + msg, "err");
      } finally {
        up.uploading = false;
        up.active = [];
        renderUploadState();
      }
    }

    var body = document.createElement("div");
    body.innerHTML =
      '<label class="dropzone" id="kbDropzone" tabindex="0" role="button" aria-label="选择文件或拖拽上传">' +
        '<input type="file" id="kbUploadInput" multiple hidden accept="' + ACCEPT_ATTR + '">' +
        '<span class="dz-icon" aria-hidden="true">' + icon("upload", 16) + "</span>" +
        '<span class="drop-main"><strong>点击选择文件</strong>，或拖拽到这里</span>' +
        '<span class="drop-hint">支持 PDF / Word / TXT / Markdown / CSV / JSON / HTML / PPTX · 可多选</span>' +
      "</label>" +
      '<div class="notice-box" style="margin-top:10px">' + icon("info", 14) +
        "<div>当前上传为<b>同步模式</b>：后端一次性完成保存、切分与向量化，此处展示处理中与最终结果（Indexed / Failed）。完成后可在文档详情里查看任务日志和实际测到的阶段耗时。</div></div>" +
      '<div class="upload-list" id="kbUploadList" hidden></div>';

    var dlg = ui.openDialog({
      title: "上传文档到「" + kb + "」",
      sub: "上传后会立即切分并写入向量库；已存在的同名文件将被覆盖并重新索引。",
      size: "lg",
      body: body,
      beforeClose: function () { return !(uiState.upload && uiState.upload.uploading); },
      actions: [
        {
          label: "取消",
          id: "uploadCancel",
          onClick: function (close) {
            if (up.uploading) return false;
            close("cancel");
            return false;
          }
        },
        {
          label: "上传并向量化",
          tone: "primary",
          id: "uploadSubmit",
          onClick: function (close, btn) {
            if (up.uploading) return false;
            if (up.results && up.pending.length === 0) {
              close("action");
              return false;
            }
            startUpload();
            return false;
          }
        }
      ],
      onMount: function (bodyEl, close, api) {
        up.api = api;
        up.bodyEl = bodyEl;
        var dropzone = bodyEl.querySelector("#kbDropzone");
        var input = bodyEl.querySelector("#kbUploadInput");
        var list = bodyEl.querySelector("#kbUploadList");
        up.refs = { dropzone: dropzone, input: input, list: list };

        input.addEventListener("change", function () {
          addFiles(input.files);
          input.value = "";
        });
        dropzone.addEventListener("keydown", function (event) {
          if ((event.key === "Enter" || event.key === " ") && !up.uploading && !up.results) {
            event.preventDefault();
            input.click();
          }
        });
        ["dragenter", "dragover"].forEach(function (type) {
          dropzone.addEventListener(type, function (event) {
            event.preventDefault();
            if (!up.uploading && !up.results) dropzone.classList.add("dragover");
          });
        });
        ["dragleave", "dragend"].forEach(function (type) {
          dropzone.addEventListener(type, function () {
            dropzone.classList.remove("dragover");
          });
        });
        dropzone.addEventListener("drop", function (event) {
          event.preventDefault();
          dropzone.classList.remove("dragover");
          if (up.uploading || up.results) return;
          addFiles(event.dataTransfer ? event.dataTransfer.files : null);
        });
        list.addEventListener("click", function (event) {
          var removeBtn = event.target.closest("[data-remove-index]");
          if (removeBtn && !up.uploading && !up.results) {
            var idx = Number(removeBtn.getAttribute("data-remove-index"));
            if (!isNaN(idx)) {
              up.pending.splice(idx, 1);
              renderUploadState();
            }
            return;
          }
          var copyBtn = event.target.closest("[data-copy-error]");
          if (copyBtn) {
            ui.copyWithToast(copyBtn.getAttribute("data-copy-error") || "", "错误信息已复制");
          }
        });
        renderUploadState();
      },
      onClose: function () {
        if (uiState.upload === up) uiState.upload = null;
      },
      initialFocus: "#kbDropzone"
    });

    void dlg;
  }

  /* ------------------------------------------------------------------------
     知识库级危险操作
     ------------------------------------------------------------------------ */
  async function handleClearKb() {
    var kb = store.state.selectedKb;
    if (!kb || store.state.mutating) return;
    var ok = await ui.confirm({
      title: "清空知识库",
      message: "将删除「" + kb + "」中的全部向量与文件记录，并清理本地 content 目录；知识库本身会保留。此操作不可恢复。",
      confirmLabel: "清空知识库",
      cancelLabel: "取消",
      danger: true
    });
    if (!ok) return;
    try {
      await store.clearKb(kb);
      ui.toast("知识库「" + kb + "」已清空", "ok");
    } catch (err) {
      ui.toast("清空失败：" + ((err && err.message) || "未知错误"), "err");
    }
  }

  async function handleDeleteKb() {
    var kb = store.state.selectedKb;
    if (!kb || store.state.mutating) return;
    var ok = await ui.confirm({
      title: "删除知识库",
      message: "将删除知识库「" + kb + "」及其全部向量数据、文件记录与本地文件。此操作不可恢复。",
      confirmLabel: "删除知识库",
      cancelLabel: "取消",
      danger: true
    });
    if (!ok) return;
    try {
      await store.deleteKb(kb);
      ui.toast("知识库「" + kb + "」已删除", "ok");
    } catch (err) {
      ui.toast("删除失败：" + ((err && err.message) || "未知错误"), "err");
    }
  }

  async function handleDeleteFile(fileName) {
    var kb = store.state.selectedKb;
    if (!kb || !fileName || store.state.mutating) return;
    var ok = await ui.confirm({
      title: "删除文件",
      message: "将从知识库「" + kb + "」删除「" + fileName + "」的向量、数据库记录和本地文件。此操作不可恢复。",
      confirmLabel: "删除文件",
      cancelLabel: "取消",
      danger: true
    });
    if (!ok) return;
    try {
      await store.deleteFile(kb, fileName);
      ui.toast("已删除「" + fileName + "」", "ok");
    } catch (err) {
      ui.toast("删除失败：" + ((err && err.message) || "未知错误"), "err");
    }
  }

  async function handleToggleMineru() {
    var cfg = store.state.parserConfig || {};
    var next = !cfg.mineru_enabled;
    try {
      await store.setMineruEnabled(next);
      ui.toast(next ? "已启用 MinerU 解析" : "已恢复本地 PDF / Word 解析", "ok");
    } catch (err) {
      ui.toast("切换解析器失败：" + ((err && err.message) || "未知错误"), "err");
    }
  }

  async function handleSyncGraph(fileName) {
    var kb = store.state.selectedKb;
    if (!kb || !fileName || store.state.mutating) return;
    try {
      var result = await store.syncGraph(kb, [fileName]);
      var files = (result && result.files) || [];
      var item = files[0] || {};
      if (item.status === "failed") {
        ui.toast("图谱同步失败：" + (item.error || "未知错误"), "err");
      } else if (item.status === "skipped") {
        ui.toast("图谱同步已跳过：" + (item.error || "未执行"), "warn");
      } else {
        ui.toast("已同步「" + fileName + "」到 GraphRAG", "ok");
      }
    } catch (err) {
      ui.toast("图谱同步失败：" + ((err && err.message) || "未知错误"), "err");
    }
  }

  async function handleReindexFile(fileName) {
    var kb = store.state.selectedKb;
    if (!kb || !fileName || store.state.mutating) return;
    var ok = await ui.confirm({
      title: "重新索引",
      message: "将重新切分「" + fileName + "」并覆盖写入向量库。文件需仍在本地 content 目录中。",
      confirmLabel: "重新索引",
      cancelLabel: "取消"
    });
    if (!ok) return;
    try {
      var result = await store.reindexFile(kb, fileName);
      var failed = (result && result.failed_files) || {};
      if (failed[fileName]) {
        ui.toast("重新索引失败：" + failed[fileName], "err");
      } else {
        ui.toast("已重新索引「" + fileName + "」", "ok");
      }
    } catch (err) {
      ui.toast("重新索引失败：" + ((err && err.message) || "未知错误"), "err");
    }
  }

  async function handleRefresh() {
    var kb = store.state.selectedKb;
    if (!kb) return;
    await store.loadFiles(kb);
    if (store.state.selectedKb !== kb) return;
    if (store.state.filesError) {
      ui.toast("刷新失败：" + store.state.filesError, "err");
    } else {
      ui.toast("已刷新文件列表", "ok");
    }
  }

  /* ------------------------------------------------------------------------
     行操作菜单
     ------------------------------------------------------------------------ */
  function openRowMenu(anchor, fileName) {
    var kb = store.state.selectedKb;
    ui.openMenu(anchor, [
      {
        label: "查看详情",
        icon: "file",
        onClick: function () { store.setSelectedFile(fileName); }
      },
      {
        label: "查看 Chunks",
        icon: "layers",
        onClick: function () {
          store.setSelectedFile("");
          router.replace("kb", { tab: "parsing", file: fileName });
        }
      },
      {
        label: "在 Retrieval Lab 中打开",
        icon: "external",
        onClick: function () { router.go("retrieval", { kb: kb, file: fileName }); }
      },
      { type: "separator" },
      {
        label: "重新索引",
        icon: "refresh",
        disabled: store.state.mutating,
        onClick: function () { handleReindexFile(fileName); }
      },
      {
        label: "删除文件",
        icon: "trash",
        disabled: store.state.mutating,
        danger: true,
        onClick: function () { handleDeleteFile(fileName); }
      }
    ]);
  }

  /* ------------------------------------------------------------------------
     事件处理
     ------------------------------------------------------------------------ */
  function onClick(event) {
    if (event.target.closest("#kbInspectorBackdrop")) {
      store.setSelectedFile("");
      return;
    }

    var kbBtn = event.target.closest(".kb-item[data-kb]");
    if (kbBtn && pageEl.contains(kbBtn)) {
      store.selectKb(kbBtn.getAttribute("data-kb"));
      return;
    }

    var tabBtn = event.target.closest(".tab[data-tab]");
    if (tabBtn && pageEl.contains(tabBtn)) {
      var tab = tabBtn.getAttribute("data-tab");
      router.replace("kb", { tab: tab });
      return;
    }

    var actionEl = event.target.closest("[data-action]");
    if (actionEl && pageEl.contains(actionEl)) {
      var action = actionEl.getAttribute("data-action");
      if (action === "new-kb") {
        openCreateDialog();
        return;
      }
      if (action === "refresh-files") {
        handleRefresh();
        return;
      }
      if (action === "retry-kbs") {
        store.bootstrap();
        return;
      }
      if (action === "open-upload") {
        openUploadDialog();
        return;
      }
      if (action === "clear-filters") {
        uiState.search = "";
        uiState.ext = "all";
        uiState.status = "all";
        renderMainOnly();
        return;
      }
      if (action === "clear-kb") {
        handleClearKb();
        return;
      }
      if (action === "delete-kb") {
        handleDeleteKb();
        return;
      }
      if (action === "close-inspector") {
        store.setSelectedFile("");
        return;
      }
      if (action === "file-menu") {
        event.stopPropagation();
        var fileForMenu = actionEl.getAttribute("data-file");
        if (fileForMenu) openRowMenu(actionEl, fileForMenu);
        return;
      }
      if (action === "view-chunks") {
        var current = selectedFile();
        if (!current) return;
        store.setSelectedFile("");
        router.replace("kb", { tab: "parsing", file: current.name });
        return;
      }
      if (action === "refresh-chunks") {
        store.loadChunks(0);
        return;
      }
      if (action === "chunks-prev" || action === "chunks-next") {
        var page = store.state.chunkPage || {};
        var step = Number(page.limit) || 20;
        var nextOffset = (Number(page.offset) || 0) + (action === "chunks-next" ? step : -step);
        if (nextOffset < 0) nextOffset = 0;
        store.loadChunks(nextOffset);
        return;
      }
      if (action === "reindex-file") {
        handleReindexFile(actionEl.getAttribute("data-file"));
        return;
      }
      if (action === "sync-graph") {
        handleSyncGraph(actionEl.getAttribute("data-file"));
        return;
      }
      if (action === "toggle-mineru") {
        handleToggleMineru();
        return;
      }
      if (action === "delete-file") {
        handleDeleteFile(actionEl.getAttribute("data-file"));
        return;
      }
      if (action === "open-retrieval") {
        var currentFile = selectedFile();
        if (!currentFile) return;
        store.setSelectedFile("");
        router.go("retrieval", { kb: store.state.selectedKb, file: currentFile.name });
        return;
      }
    }

    var row = event.target.closest("tr.doc-row[data-file]");
    if (row && pageEl.contains(row) && !event.target.closest("button") && !event.target.closest("a")) {
      store.setSelectedFile(row.getAttribute("data-file"));
    }
  }

  function onChange(event) {
    var id = event.target.id;
    if (id === "kbExtFilter") {
      uiState.ext = event.target.value;
      renderDocsTableOnly();
      return;
    }
    if (id === "kbStatusFilter") {
      uiState.status = event.target.value;
      renderDocsTableOnly();
      return;
    }
    if (id === "kbChunkFile") {
      router.replace("kb", { tab: "parsing", file: event.target.value });
    }
  }

  function onInput(event) {
    var id = event.target.id;
    if (id === "kbDocSearch") {
      uiState.search = event.target.value;
      renderDocsTableOnly();
      return;
    }
    if (id === "kbRailSearch") {
      uiState.railSearch = event.target.value;
      renderKbListOnly();
    }
  }

  function onKeydown(event) {
    if (event.key === "Enter" && event.target && event.target.matches && event.target.matches("tr.doc-row[data-file]")) {
      event.preventDefault();
      store.setSelectedFile(event.target.getAttribute("data-file"));
    }
  }

  function onGlobalKeydown(event) {
    if (event.key !== "Escape") return;
    if (document.querySelector("#modalRoot .modal-backdrop")) return;
    if (document.querySelector("#popoverRoot .menu-panel")) return;
    if (store.state.selectedFile) {
      store.setSelectedFile("");
    }
  }

  /* ------------------------------------------------------------------------
     初始化
     ------------------------------------------------------------------------ */
  function init() {
    pageEl = document.getElementById("page-kb");
    if (!pageEl) return;
    pageEl.addEventListener("click", onClick);
    pageEl.addEventListener("change", onChange);
    pageEl.addEventListener("input", onInput);
    pageEl.addEventListener("keydown", onKeydown);
    document.addEventListener("keydown", onGlobalKeydown);

    store.on("kbs", function () { renderAll(); });
    store.on("kb", function () { renderAll(); });
    store.on("files", function () {
      renderAll();
      if (store.state.kbTab === "parsing" && !store.state.loadingFiles) store.loadChunks(0);
    });
    store.on("detail", function () {
      if (store.state.kbTab === "metadata") renderMainOnly();
    });
    store.on("file", onFileChange);
    store.on("tab", function () {
      renderMainOnly();
      if (store.state.kbTab === "parsing") store.loadChunks(0);
    });
    store.on("chunks", function () {
      if (store.state.kbTab === "parsing") renderMainOnly();
    });
    store.on("parser", function () {
      if (store.state.kbTab === "parsing") renderMainOnly();
    });
    store.on("status", renderRailOnly);
  }

  function show() {
    if (!pageEl) return;
    if (!pageEl.querySelector("#kbLayout")) renderAll();
    else {
      renderAll();
      ui.closeMenu();
    }
  }

  RS.kbPage = {
    init: init,
    show: show
  };
})(typeof window !== "undefined" ? window : globalThis);
