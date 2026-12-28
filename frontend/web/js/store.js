/* RAG Studio · 全局状态与领域操作（知识库 / 文件 / 健康状态 / 事件总线） */
(function (global) {
  "use strict";

  var RS = global.RagStudio = global.RagStudio || {};
  var util = RS.util;

  var listeners = {};

  var state = {
    demo: false,
    gatewayBase: "",
    api: null,
    health: {},
    traceEnabled: false,
    status: { kind: "processing", text: "连接中…" },
    banner: null,
    kbs: [],
    kbsLoaded: false,
    kbsError: "",
    kbCounts: {},
    selectedKb: "",
    kbDetail: null,
    kbDetailError: "",
    loadingDetail: false,
    files: [],
    filesKb: "",
    loadingFiles: false,
    filesError: "",
    selectedFile: "",
    kbTab: "documents",
    chunksFile: "",
    chunkPage: null,
    chunksError: "",
    loadingChunks: false,
    graphSync: null,
    latestTask: null,
    fileStages: [],
    fileLogs: [],
    fileTaskName: "",
    fileTaskLoading: false,
    parserConfig: null,
    mutating: false
  };

  function on(event, handler) {
    if (!listeners[event]) listeners[event] = [];
    listeners[event].push(handler);
    return function off() {
      var list = listeners[event] || [];
      var idx = list.indexOf(handler);
      if (idx >= 0) list.splice(idx, 1);
    };
  }

  function emit(event, payload) {
    var list = (listeners[event] || []).slice();
    for (var i = 0; i < list.length; i += 1) {
      try {
        list[i](payload);
      } catch (err) {
        /* 单个订阅者异常不应拖垮全局 */
        if (global.console) console.error("[RAG Studio] listener error on " + event, err);
      }
    }
  }

  function countFiles(files) {
    var list = files || [];
    var chunks = 0;
    list.forEach(function (item) {
      var n = Number(item && item.docs_count);
      if (!isNaN(n)) chunks += n;
    });
    return { files: list.length, chunks: chunks, loaded: true };
  }

  function configure(cfg) {
    cfg = cfg || {};
    state.demo = !!cfg.demo;
    state.gatewayBase = cfg.gatewayBase || "";
    state.api = state.demo
      ? global.RagMockApi.create()
      : global.RagHttpApi.create({ baseUrl: state.gatewayBase });
  }

  function setStatus(kind, text, banner) {
    state.status = { kind: kind, text: text };
    state.banner = banner || null;
    emit("status");
  }

  async function bootstrap() {
    setStatus("processing", state.demo ? "演示模式" : "连接中…", null);

    var health;
    try {
      health = await state.api.health();
    } catch (err) {
      if (!state.demo) {
        state.health = {};
        state.kbs = [];
        state.kbsLoaded = true;
        state.kbsError = "";
        state.kbCounts = {};
        state.selectedKb = "";
        state.selectedFile = "";
        state.chunksFile = "";
        state.files = [];
        state.filesKb = "";
        state.loadingFiles = false;
        state.filesError = "";
        emit("kbs");
        emit("kb");
        emit("file");
        emit("files");
        setStatus("err", "未连接网关", {
          kind: "warn",
          text: "无法连接前端网关。请先启动 gateway：python frontend/gateway/app.py（默认 http://127.0.0.1:9003）",
          actions: [
            { label: "以演示模式体验", id: "demo" },
            { label: "重试连接", id: "retry" }
          ]
        });
        return false;
      }
      health = {};
    }

    state.health = health || {};
    state.traceEnabled = !!state.health.trace_enabled;

    if (state.demo) {
      setStatus("warn", "演示模式 · 模拟数据", null);
    } else if (!state.health.backend_ok) {
      setStatus("err", "后端 API 未启动", {
        kind: "warn",
        text: "前端网关已连接，但后端 API Server（" +
          (state.health.backend_url || "http://127.0.0.1:7861") +
          "）未启动，知识库操作将失败。请先运行：python server/main.py",
        actions: [
          { label: "重试连接", id: "retry" },
          { label: "以演示模式体验", id: "demo" }
        ]
      });
    } else {
      setStatus("ok", "已连接后端", null);
    }

    await loadKbs();
    return true;
  }

  async function enableDemo() {
    state.demo = true;
    state.api = global.RagMockApi.create();
    state.health = {};
    state.selectedKb = "";
    state.selectedFile = "";
    state.chunksFile = "";
    state.kbTab = "documents";
    state.kbs = [];
    state.kbsLoaded = false;
    state.kbsError = "";
    state.kbCounts = {};
    state.files = [];
    state.filesKb = "";
    state.filesError = "";
    state.loadingFiles = false;
    emit("kb");
    emit("file");
    emit("files");
    emit("tab");
    return bootstrap();
  }

  async function loadKbs() {
    var names;
    try {
      names = (await state.api.listKbs()) || [];
    } catch (err) {
      state.kbs = [];
      state.kbsLoaded = true;
      state.kbsError = (err && err.message) || "加载知识库列表失败";
      state.kbCounts = {};
      state.selectedKb = "";
      state.files = [];
      state.filesKb = "";
      state.loadingFiles = false;
      state.filesError = "";
      emit("kbs");
      emit("kb");
      emit("files");
      return { ok: false, error: err };
    }

    state.kbs = names.slice().reverse();
    state.kbsLoaded = true;
    state.kbsError = "";

    var stored = util.storage.get("ragStudio.kb", "");
    if (!state.selectedKb || state.kbs.indexOf(state.selectedKb) === -1) {
      state.selectedKb = state.kbs.indexOf(stored) !== -1 ? stored : (state.kbs[0] || "");
    }

    emit("kbs");
    emit("kb");

    if (state.selectedKb) {
      util.storage.set("ragStudio.kb", state.selectedKb);
      state.loadingDetail = true;
      await loadFiles(state.selectedKb);
    } else {
      state.files = [];
      state.filesKb = "";
      state.loadingFiles = false;
      state.filesError = "";
      state.kbDetail = null;
      state.kbDetailError = "";
      state.loadingDetail = false;
      emit("files");
    }

    loadKbCounts();
    return { ok: true };
  }

  async function loadKbCounts() {
    var names = state.kbs.slice();
    await Promise.all(names.map(async function (name) {
      if (name === state.selectedKb && state.filesKb === name) {
        if (!state.loadingFiles && !state.filesError) state.kbCounts[name] = countFiles(state.files);
        return;
      }
      try {
        var files = await state.api.listFiles(name);
        state.kbCounts[name] = countFiles(files || []);
      } catch (err) {
        state.kbCounts[name] = { error: true };
      }
    }));
    emit("kbs");
  }

  async function loadFiles(kb) {
    kb = kb || state.selectedKb;
    if (!kb) {
      state.files = [];
      state.filesKb = "";
      state.loadingFiles = false;
      state.filesError = "";
      emit("files");
      return;
    }

    state.loadingFiles = true;
    state.filesError = "";
    state.filesKb = kb;
    var detailPromise = loadKbDetail(kb);
    emit("files");

    try {
      var files = (await state.api.listFiles(kb)) || [];
      if (state.selectedKb !== kb) return;
      state.files = files;
      try {
        state.graphSync = await state.api.getKbSync(kb);
      } catch (syncErr) {
        state.graphSync = null;
      }
      try {
        state.latestTask = await state.api.getKbTask(kb);
      } catch (taskErr) {
        state.latestTask = null;
      }
      try {
        state.parserConfig = await state.api.getParserConfig();
      } catch (parserErr) {
        state.parserConfig = null;
      }
      state.kbCounts[kb] = countFiles(files);
      if (state.selectedFile && !files.some(function (f) { return f.file_name === state.selectedFile; })) {
        state.selectedFile = "";
        emit("file");
      }
      state.loadingFiles = false;
      emit("files");
      emit("kbs");
    } catch (err) {
      if (state.selectedKb !== kb) return;
      state.files = [];
      state.filesError = (err && err.message) || "加载文件列表失败";
      state.loadingFiles = false;
      state.kbCounts[kb] = { error: true };
      emit("files");
      emit("kbs");
    }
    await detailPromise;
  }

  async function loadKbDetail(kb) {
    kb = kb || state.selectedKb;
    if (!kb) {
      state.kbDetail = null;
      state.kbDetailError = "";
      state.loadingDetail = false;
      emit("detail");
      return;
    }

    state.loadingDetail = true;
    state.kbDetailError = "";
    emit("detail");

    try {
      var detail = await state.api.getKbDetail(kb);
      if (state.selectedKb !== kb) return;
      state.kbDetail = detail || null;
      state.loadingDetail = false;
      emit("detail");
    } catch (err) {
      if (state.selectedKb !== kb) return;
      state.kbDetail = null;
      state.kbDetailError = (err && err.message) || "加载知识库详情失败";
      state.loadingDetail = false;
      emit("detail");
    }
  }

  async function selectKb(name) {
    name = name || "";
    if (name === state.selectedKb) return;
    if (name && state.kbs.indexOf(name) === -1) return;

    state.selectedKb = name;
    state.selectedFile = "";
    state.chunksFile = "";
    state.chunkPage = null;
    state.chunksError = "";
    state.loadingChunks = false;
    state.files = [];
    state.filesKb = "";
    state.filesError = "";
    state.loadingFiles = false;
    state.kbDetail = null;
    state.kbDetailError = "";
    state.loadingDetail = !!name;
    state.graphSync = null;

    if (name) util.storage.set("ragStudio.kb", name);
    else util.storage.remove("ragStudio.kb");

    emit("kb");
    emit("file");
    emit("files");

    if (name) await loadFiles(name);
  }

  async function createKb(name) {
    await state.api.createKb(name);
    state.selectedKb = name;
    util.storage.set("ragStudio.kb", name);
    await loadKbs();
  }

  async function clearKb(kb) {
    kb = kb || state.selectedKb;
    if (!kb) return;
    state.mutating = true;
    emit("kbs");
    try {
      await state.api.clearKb(kb);
      if (state.selectedKb === kb) {
        state.selectedFile = "";
        state.chunksFile = "";
        emit("file");
        await loadFiles(kb);
      } else {
        try {
          var files = (await state.api.listFiles(kb)) || [];
          state.kbCounts[kb] = countFiles(files);
        } catch (err) {
          state.kbCounts[kb] = { error: true };
        }
      }
    } finally {
      state.mutating = false;
      emit("kbs");
    }
  }

  async function deleteKb(kb) {
    kb = kb || state.selectedKb;
    if (!kb) return;
    state.mutating = true;
    emit("kbs");
    try {
      await state.api.deleteKb(kb);
      delete state.kbCounts[kb];
      [
        "ragStudio.chat." + kb,
        "ragStudio.chat.sessions." + kb,
        "ragStudio.chat.active." + kb,
        "ragStudio.chat.params." + kb,
        "ragStudio.runs." + kb
      ].forEach(function (key) { util.storage.remove(key); });
      if (state.selectedKb === kb) {
        state.selectedKb = "";
        state.selectedFile = "";
        state.chunksFile = "";
        state.files = [];
        state.filesKb = "";
        state.filesError = "";
        state.loadingFiles = false;
        emit("kb");
        emit("file");
        emit("files");
      }
      await loadKbs();
    } finally {
      state.mutating = false;
      emit("kbs");
    }
  }

  async function uploadFiles(kb, files) {
    var result = (await state.api.uploadFiles(kb, files)) || {};
    if (kb === state.selectedKb) await loadFiles(kb);
    return result;
  }

  function setSelectedFile(name) {
    name = name || "";
    if (name === state.selectedFile) return;
    state.selectedFile = name;
    state.fileStages = [];
    state.fileLogs = [];
    state.fileTaskName = name;
    state.fileTaskLoading = !!name;
    emit("file");
    if (name) loadFileTask(name);
  }

  async function setMineruEnabled(enabled) {
    state.parserConfig = await state.api.setMineruEnabled(enabled);
    emit("parser");
    return state.parserConfig;
  }

  async function loadFileTask(fileName) {
    var kb = state.selectedKb;
    fileName = fileName || state.selectedFile;
    if (!kb || !fileName) return;
    state.fileTaskLoading = true;
    try {
      var data = await state.api.getKbLogs(kb, fileName);
      if (state.selectedKb !== kb || state.selectedFile !== fileName) return;
      state.fileStages = (data && data.stages) || [];
      state.fileLogs = (data && data.logs) || [];
      state.fileTaskName = fileName;
      state.fileTaskLoading = false;
      emit("file");
    } catch (err) {
      if (state.selectedKb !== kb || state.selectedFile !== fileName) return;
      state.fileStages = [];
      state.fileLogs = [];
      state.fileTaskName = fileName;
      state.fileTaskLoading = false;
      emit("file");
    }
  }

  async function loadChunks(offset) {
    var kb = state.selectedKb;
    var file = state.chunksFile || "";
    offset = offset || 0;
    if (!kb) {
      state.chunkPage = null;
      state.chunksError = "";
      state.loadingChunks = false;
      emit("chunks");
      return;
    }
    state.loadingChunks = true;
    state.chunksError = "";
    emit("chunks");
    try {
      var page = await state.api.listChunks({ kb: kb, file: file, offset: offset, limit: 20 });
      if (state.selectedKb !== kb || (state.chunksFile || "") !== file) return;
      state.chunkPage = page || { total: 0, items: [], offset: offset, limit: 20 };
      state.loadingChunks = false;
      emit("chunks");
    } catch (err) {
      if (state.selectedKb !== kb || (state.chunksFile || "") !== file) return;
      state.chunkPage = null;
      state.chunksError = (err && err.message) || "加载文本块失败";
      state.loadingChunks = false;
      emit("chunks");
    }
  }

  async function deleteFile(kb, fileName) {
    kb = kb || state.selectedKb;
    state.mutating = true;
    emit("kbs");
    try {
      await state.api.deleteFile(kb, fileName);
      if (state.selectedFile === fileName) {
        state.selectedFile = "";
        emit("file");
      }
      if (state.chunksFile === fileName) state.chunksFile = "";
      if (state.selectedKb === kb) await loadFiles(kb);
    } finally {
      state.mutating = false;
      emit("kbs");
    }
  }

  async function syncGraph(kb, fileNames) {
    kb = kb || state.selectedKb;
    state.mutating = true;
    emit("kbs");
    try {
      var result = await state.api.syncGraph(kb, fileNames || []);
      if (state.selectedKb === kb) await loadFiles(kb);
      return result || { files: [] };
    } finally {
      state.mutating = false;
      emit("kbs");
    }
  }

  async function reindexFile(kb, fileName) {
    kb = kb || state.selectedKb;
    state.mutating = true;
    emit("kbs");
    try {
      var result = await state.api.reindexFile(kb, fileName);
      if (state.selectedKb === kb) await loadFiles(kb);
      return result || { failed_files: {}, succeeded_files: [] };
    } finally {
      state.mutating = false;
      emit("kbs");
    }
  }

  function setKbTab(tab, file) {
    tab = tab || "documents";
    var nextFile = file === undefined ? state.chunksFile : (file || "");
    var changed = state.kbTab !== tab || state.chunksFile !== nextFile;
    state.kbTab = tab;
    state.chunksFile = nextFile;
    if (changed) emit("tab");
  }

  RS.store = {
    state: state,
    on: on,
    emit: emit,
    configure: configure,
    bootstrap: bootstrap,
    enableDemo: enableDemo,
    loadKbs: loadKbs,
    loadFiles: loadFiles,
    loadKbDetail: loadKbDetail,
    loadChunks: loadChunks,
    deleteFile: deleteFile,
    reindexFile: reindexFile,
    syncGraph: syncGraph,
    loadFileTask: loadFileTask,
    setMineruEnabled: setMineruEnabled,
    loadKbCounts: loadKbCounts,
    selectKb: selectKb,
    createKb: createKb,
    clearKb: clearKb,
    deleteKb: deleteKb,
    uploadFiles: uploadFiles,
    setSelectedFile: setSelectedFile,
    setKbTab: setKbTab,
    setStatus: setStatus
  };
})(typeof window !== "undefined" ? window : globalThis);
