/* RAG Studio · Chat Playground
   三栏：会话列表（按知识库隔离、本地多会话） / 对话 / 上下文面板（来源、上下文、Prompt、Trace）。
   检索复用 Retrieval Lab 已保存配置与分路管线；来源来自 /api/chat/stream（return_docs=true）；Prompt 来自 GET /api/chat/config。 */
(function (global) {
  "use strict";

  var RS = global.RagStudio = global.RagStudio || {};
  var util = RS.util;
  var store = RS.store;
  var ui = RS.ui;
  var router = RS.router;
  var md = global.RagMarkdown;

  var esc = util.escapeHtml;
  var icon = util.icon;

  var MAX_STORED_MESSAGES = 40;
  var MAX_DOCS = 8;
  var MAX_CONTEXT_CHARS = 1500;
  var SAMPLE_QUERIES = [
    "RAG 的五种文本切分策略有哪些？",
    "《大学生创新创业三年行动计划》的主要内容是什么？",
    "什么是 GraphRAG？它和普通 RAG 有什么区别？"
  ];

  var pageEl = null;
  var els = {};
  var C = {
    sessionsByKb: {},
    activeByKb: {},
    sessions: [],
    activeId: "",
    currentKb: "",
    params: null,
    busy: false,
    abort: null,
    streamingMsg: null,
    frame: 0,
    token: 0,
    seq: 0,
    selectedMessageId: "",
    contextOpen: true,
    contextTab: "sources",
    chatConfig: null,
    chatConfigError: "",
    chatConfigLoading: false
  };

  /* ========================================================================
     工具 / 存储
     ======================================================================== */
  function nextMsgId() {
    C.seq += 1;
    return "m" + C.seq + "-" + Date.now().toString(36);
  }
  function uid(prefix) {
    return prefix + "-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e6).toString(36);
  }
  function nowStr() {
    var d = new Date();
    function p(n) { return String(n).padStart(2, "0"); }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  }
  function truncate(s, n) {
    s = String(s == null ? "" : s);
    return s.length > n ? s.slice(0, n) + "…" : s;
  }
  function collapseSpace(s) {
    return String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  }

  async function loadChatConfig() {
    if (!store.state.api || typeof store.state.api.getChatConfig !== "function") return;
    C.chatConfigLoading = true;
    if (C.contextTab === "prompt") updateContextPanel();
    try {
      C.chatConfig = await store.state.api.getChatConfig();
      C.chatConfigError = "";
    } catch (err) {
      C.chatConfig = null;
      C.chatConfigError = (err && err.message) || "加载 Prompt 配置失败";
    } finally {
      C.chatConfigLoading = false;
      if (C.contextTab === "prompt") updateContextPanel();
    }
  }
  function validKb() {
    var kb = store.state.selectedKb;
    return !!kb && store.state.kbs.indexOf(kb) !== -1;
  }
  function sessionsKey(kb) { return "ragStudio.chat.sessions." + kb; }
  function activeKey(kb) { return "ragStudio.chat.active." + kb; }
  function labFormKey(kb) { return "ragStudio.retrieval.form." + (kb || "default"); }
  function legacyKey(kb) { return "ragStudio.chat." + kb; }

  function defaultLabSettings() {
    return {
      strategy: "auto",
      hybridRoutes: { vector: true, bm25: false, graphrag: false, nebula: false },
      weights: { vector: 1, bm25: 1, graphrag: 1, nebula: 1 },
      rrf_k: 60,
      top_k: 10,
      score_threshold: 0,
      rerank: true,
      rerank_top_n: 5,
      multi_query: true,
      route_query_by_file: false,
      debug: true
    };
  }

  function loadLabSettings(kb) {
    var form = defaultLabSettings();
    var stored = kb ? util.storage.get(labFormKey(kb), null) : null;
    if (stored && typeof stored === "object") {
      if (stored.strategy) form.strategy = String(stored.strategy);
      if (stored.hybridRoutes && typeof stored.hybridRoutes === "object") {
        var oldDefault = stored.hybridRoutes.vector && !stored.hybridRoutes.bm25 &&
          stored.hybridRoutes.graphrag && stored.hybridRoutes.nebula;
        if (!oldDefault) form.hybridRoutes = stored.hybridRoutes;
      }
      if (stored.weights && typeof stored.weights === "object") form.weights = stored.weights;
      ["rrf_k", "top_k", "score_threshold", "rerank_top_n"].forEach(function (key) {
        if (stored[key] != null && isFinite(Number(stored[key]))) form[key] = Number(stored[key]);
      });
      if (stored.rerank !== undefined) form.rerank = !!stored.rerank;
      if (stored.multi_query !== undefined) form.multi_query = !!stored.multi_query;
      if (stored.route_query_by_file !== undefined) form.route_query_by_file = !!stored.route_query_by_file;
    }
    var routes = ["vector", "bm25", "graphrag", "nebula"].filter(function (rt) {
      return form.strategy !== "hybrid" || form.hybridRoutes[rt];
    });
    if (form.strategy !== "hybrid" && form.strategy !== "auto") routes = [form.strategy];
    if (form.strategy === "auto") routes = ["vector"];
    return {
      strategy: form.strategy,
      top_k: form.top_k,
      topk: form.top_k,
      score_threshold: form.score_threshold,
      rerank: form.rerank,
      rerank_top_n: form.rerank_top_n,
      rrf_k: form.rrf_k,
      multi_query: form.multi_query,
      route_query_by_file: form.route_query_by_file,
      routes: form.strategy === "hybrid" ? routes : null,
      weights: form.weights
    };
  }

  function labSettingsSummary(settings) {
    settings = settings || defaultLabSettings();
    var parts = [
      "策略 " + (settings.strategy || "auto"),
      "Top-K " + settings.top_k,
      "阈值 " + settings.score_threshold,
      settings.rerank ? ("Rerank Top-N " + settings.rerank_top_n) : "Rerank 关闭"
    ];
    if (settings.multi_query) parts.push("Multi-Query");
    return parts.join(" · ");
  }

  function formatScore(score) {
    if (score == null || isNaN(Number(score))) return "—";
    return Number(score).toFixed(2);
  }

  function sanitizeDocs(docs) {
    if (!Array.isArray(docs)) return [];
    return docs.slice(0, MAX_DOCS).map(function (d, idx) {
      if (!d || typeof d !== "object") return null;
      var sim = d.similarity_score;
      var rerank = d.rerank_score;
      return {
        filename: String(d.filename || "文档"),
        context: String(d.context || "").slice(0, MAX_CONTEXT_CHARS),
        chunk_id: d.chunk_id != null ? String(d.chunk_id) : null,
        similarity_score: sim == null || isNaN(Number(sim)) ? null : Number(sim),
        rerank_score: rerank == null || isNaN(Number(rerank)) ? null : Number(rerank),
        score_type: d.score_type ? String(d.score_type) : null,
        rank: d.rank != null && !isNaN(Number(d.rank)) ? Number(d.rank) : idx + 1
      };
    }).filter(Boolean);
  }

  function ensureIds(messages) {
    messages.forEach(function (msg) {
      if (!msg.id) msg.id = nextMsgId();
    });
  }

  function normalizeMessage(raw) {
    if (!raw || (raw.role !== "user" && raw.role !== "assistant")) return null;
    if (typeof raw.content !== "string") return null;
    return {
      id: raw.id && String(raw.id) || nextMsgId(),
      role: raw.role,
      content: raw.content,
      error: !!raw.error,
      docs: sanitizeDocs(raw.docs || []),
      meta: raw.meta && typeof raw.meta === "object" ? raw.meta : null
    };
  }

  function titleFromMessages(messages) {
    for (var i = 0; i < messages.length; i += 1) {
      if (messages[i].role === "user" && messages[i].content) {
        return truncate(collapseSpace(messages[i].content), 26) || "新对话";
      }
    }
    return "新对话";
  }

  function makeSession(messages) {
    var list = (messages || []).map(normalizeMessage).filter(Boolean);
    return {
      id: uid("sess"),
      title: titleFromMessages(list),
      messages: list,
      createdAt: nowStr(),
      updatedAt: nowStr()
    };
  }

  function normalizeSession(raw) {
    if (!raw || typeof raw !== "object" || !raw.id) return null;
    var messages = Array.isArray(raw.messages) ? raw.messages.map(normalizeMessage).filter(Boolean) : [];
    return {
      id: String(raw.id),
      title: raw.title ? String(raw.title) : titleFromMessages(messages),
      messages: messages,
      createdAt: raw.createdAt ? String(raw.createdAt) : nowStr(),
      updatedAt: raw.updatedAt ? String(raw.updatedAt) : nowStr()
    };
  }

  function findSession(sessions, id) {
    for (var i = 0; i < (sessions || []).length; i += 1) {
      if (sessions[i].id === id) return sessions[i];
    }
    return null;
  }

  function loadKbSessions(kb) {
    if (!kb || C.sessionsByKb[kb]) return;
    var rawSessions = null;
    try { rawSessions = global.localStorage.getItem(sessionsKey(kb)); } catch (_) { rawSessions = null; }
    var sessions = [];
    if (rawSessions !== null) {
      var parsed = util.storage.get(sessionsKey(kb), []);
      if (Array.isArray(parsed)) sessions = parsed.map(normalizeSession).filter(Boolean);
    }
    if (!sessions.length) {
      // 兼容旧版单会话存储 key
      var legacy = util.storage.get(legacyKey(kb), []);
      var legacyMsgs = Array.isArray(legacy) ? legacy.map(normalizeMessage).filter(Boolean) : [];
      sessions = [makeSession(legacyMsgs)];
      if (legacyMsgs.length) {
        util.storage.remove(legacyKey(kb));
      }
      C.sessionsByKb[kb] = sessions;
      C.activeByKb[kb] = sessions[0].id;
      saveKbSessions(kb);
    } else {
      C.sessionsByKb[kb] = sessions;
      var active = util.storage.get(activeKey(kb), "");
      if (!active || !findSession(sessions, active)) active = sessions[0].id;
      C.activeByKb[kb] = active;
    }
  }

  function saveKbSessions(kb) {
    if (!kb) return;
    var sessions = C.sessionsByKb[kb] || [];
    var serial = sessions.map(function (s) {
      return {
        id: s.id,
        title: s.title || "新对话",
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        messages: s.messages.slice(-MAX_STORED_MESSAGES).map(function (m) {
          return {
            role: m.role, content: m.content || "", error: !!m.error,
            docs: sanitizeDocs(m.docs || []),
            meta: m.meta || null
          };
        })
      };
    });
    util.storage.set(sessionsKey(kb), serial);
    util.storage.set(activeKey(kb), C.activeByKb[kb] || "");
  }

  function loadParams(kb) {
    return loadLabSettings(kb);
  }

  function syncKbState() {
    var kb = validKb() ? store.state.selectedKb : "";
    C.currentKb = kb;
    if (kb) {
      loadKbSessions(kb);
      C.sessions = C.sessionsByKb[kb];
      C.activeId = C.activeByKb[kb] || (C.sessions[0] && C.sessions[0].id) || "";
      if (!findSession(C.sessions, C.activeId) && C.sessions.length) {
        C.activeId = C.sessions[0].id;
        C.activeByKb[kb] = C.activeId;
      }
      C.params = loadParams(kb);
    } else {
      C.sessions = [];
      C.activeId = "";
      C.params = loadLabSettings("");
    }
  }

  function activeSession() {
    return findSession(C.sessions, C.activeId);
  }

  function scrollToBottom(force) {
    if (!els.scroll) return;
    var nearBottom = els.scroll.scrollHeight - els.scroll.scrollTop - els.scroll.clientHeight < 140;
    if (force || nearBottom) els.scroll.scrollTop = els.scroll.scrollHeight;
  }

  function autoResize() {
    if (!els.input) return;
    els.input.style.height = "auto";
    els.input.style.height = Math.min(els.input.scrollHeight, 150) + "px";
  }

  /* ========================================================================
     DOM 构建
     ======================================================================== */
  function buildPage() {
    var samplesHtml = SAMPLE_QUERIES.map(function (q) {
      return '<button type="button" class="chat-sample" data-sample="' + esc(q) + '">' + esc(q) + "</button>";
    }).join("");
    pageEl.innerHTML =
      '<div class="chat-page-wrap">' +
        '<div class="page-head">' +
          "<div>" +
            '<h1 class="page-title">Chat Playground</h1>' +
            '<p class="page-desc">对话测试 · 流式回答、检索来源引用与上下文面板；会话保存在浏览器本地并按知识库隔离。</p>' +
          "</div>" +
          '<div class="page-actions">' +
            '<span class="pill">KB <span class="mono" id="chatKbPill">—</span></span>' +
            '<button type="button" class="btn btn-sm btn-primary" id="chatNewBtn">' + icon("plus", 13) + "新对话</button>" +
          "</div>" +
        "</div>" +
        '<div class="chat-app" id="chatApp">' +
          '<aside class="chat-sessions" id="chatSessions" aria-label="会话列表">' +
            '<div class="cs-head"><span class="label">会话 <span class="count" id="chatSessionCount">0</span></span>' +
              '<button type="button" class="icon-btn" id="chatNewBtnSide" title="新对话" aria-label="新对话">' + icon("plus", 14) + "</button></div>" +
            '<div class="cs-list" id="chatSessionList"></div>' +
            '<div class="cs-note">会话与消息保存在浏览器本地，按知识库隔离（最多保留 40 条消息）。</div>' +
          "</aside>" +
          '<button type="button" class="chat-sessions-backdrop" id="chatSessionsBackdrop" aria-label="关闭会话列表"></button>' +
          '<section class="chat-main" aria-label="对话区域">' +
            '<div class="chat-toolbar">' +
              '<button type="button" class="icon-btn chat-sessions-btn" id="chatSessionsBtn" aria-label="打开会话列表">' + icon("menu", 15) + "</button>" +
              '<span class="chat-kb-pill" id="chatKbBar">知识库：—</span>' +
              '<span class="spacer"></span>' +
              '<button type="button" class="btn btn-sm btn-ghost" id="chatToggleContextBtn" aria-expanded="true">上下文面板</button>' +
            "</div>" +
            '<div class="chat-params-bar" id="chatParamsBar">' +
              '<span class="chat-param-note" id="chatLabSettings">检索沿用 Retrieval Lab 当前配置</span>' +
              '<button type="button" class="btn btn-sm" data-chat-action="go-retrieval">在 Retrieval Lab 中调整</button>' +
              '<span class="spacer"></span>' +
              '<span class="chat-param-error" id="chatParamError" role="alert" hidden></span>' +
            "</div>" +
            '<div class="chat-scroll" id="chatScroll">' +
              '<div class="chat-empty" id="chatEmpty">' +
                '<div class="ce-icon" aria-hidden="true">' + icon("chat", 18) + "</div>" +
                "<h2>开始和你的知识库对话</h2>" +
                "<p>提问后，系统会先检索当前知识库中的相关片段，再由大模型结合检索结果生成回答。</p>" +
                '<div class="chat-samples" id="chatSamples">' + samplesHtml + "</div>" +
                '<div class="welcome-note" id="chatWelcomeNote" style="margin-top:14px;font-size:12px;color:var(--text-muted)"></div>' +
              "</div>" +
              '<div class="chat-messages" id="chatMessages"></div>' +
            "</div>" +
            '<div class="chat-composer-wrap">' +
              '<div class="composer-box">' +
                '<textarea id="chatInput" rows="1" placeholder="请输入你的问题…" aria-label="输入问题"></textarea>' +
                '<button type="button" class="send-btn" id="chatSendBtn" aria-label="发送">' + icon("send", 16) + "</button>" +
                '<button type="button" class="send-btn stop" id="chatStopBtn" aria-label="停止生成" hidden>' + icon("stop", 16) + "</button>" +
              "</div>" +
              '<div class="chat-hint">Enter 发送 · Shift + Enter 换行 · 当前知识库：<span class="mono" id="chatKbHint">—</span></div>' +
            "</div>" +
          "</section>" +
          '<aside class="chat-context-panel" id="chatContextPanel" aria-label="上下文面板">' +
            '<div class="cc-head">' +
              '<div class="cc-tabs" role="tablist" aria-label="上下文面板标签">' +
                '<button type="button" class="cc-tab" role="tab" data-cc-tab="sources">来源</button>' +
                '<button type="button" class="cc-tab" role="tab" data-cc-tab="context">上下文</button>' +
                '<button type="button" class="cc-tab" role="tab" data-cc-tab="prompt">Prompt</button>' +
                '<button type="button" class="cc-tab" role="tab" data-cc-tab="trace">Trace</button>' +
              "</div>" +
              '<button type="button" class="icon-btn" id="chatCloseContextBtn" aria-label="关闭上下文面板" title="关闭">' + icon("close", 14) + "</button>" +
            "</div>" +
            '<div class="cc-answer-picker" id="ccAnswerPicker" hidden></div>' +
            '<div class="cc-body" id="chatContextBody"></div>' +
          "</aside>" +
          '<button type="button" class="chat-context-backdrop" id="chatContextBackdrop" aria-label="关闭上下文面板"></button>' +
        "</div>" +
      "</div>";

    els = {
      app: pageEl.querySelector("#chatApp"),
      kbPill: pageEl.querySelector("#chatKbPill"),
      kbBar: pageEl.querySelector("#chatKbBar"),
      kbHint: pageEl.querySelector("#chatKbHint"),
      newBtn: pageEl.querySelector("#chatNewBtn"),
      newBtnSide: pageEl.querySelector("#chatNewBtnSide"),
      sessionList: pageEl.querySelector("#chatSessionList"),
      sessionCount: pageEl.querySelector("#chatSessionCount"),
      sessionsBtn: pageEl.querySelector("#chatSessionsBtn"),
      sessionsBackdrop: pageEl.querySelector("#chatSessionsBackdrop"),
      labSettings: pageEl.querySelector("#chatLabSettings"),
      paramError: pageEl.querySelector("#chatParamError"),
      scroll: pageEl.querySelector("#chatScroll"),
      empty: pageEl.querySelector("#chatEmpty"),
      welcomeNote: pageEl.querySelector("#chatWelcomeNote"),
      samples: pageEl.querySelector("#chatSamples"),
      messages: pageEl.querySelector("#chatMessages"),
      input: pageEl.querySelector("#chatInput"),
      send: pageEl.querySelector("#chatSendBtn"),
      stop: pageEl.querySelector("#chatStopBtn"),
      toggleContextBtn: pageEl.querySelector("#chatToggleContextBtn"),
      closeContextBtn: pageEl.querySelector("#chatCloseContextBtn"),
      contextBackdrop: pageEl.querySelector("#chatContextBackdrop"),
      contextPicker: pageEl.querySelector("#ccAnswerPicker"),
      contextBody: pageEl.querySelector("#chatContextBody")
    };
  }

  /* ========================================================================
     渲染
     ======================================================================== */
  function updateKbLabels() {
    var kb = validKb() ? store.state.selectedKb : "";
    if (els.kbPill) els.kbPill.textContent = kb || "未选择";
    if (els.kbBar) els.kbBar.textContent = kb ? "知识库：" + kb : "未选择知识库 · 请先在 Knowledge Bases 中选择或创建";
    if (els.kbHint) els.kbHint.textContent = kb || "—";
    if (els.welcomeNote) {
      if (!kb) els.welcomeNote.textContent = "请先在 Knowledge Bases 中选择或创建知识库。";
      else els.welcomeNote.textContent = "检索使用 Retrieval Lab 中为当前知识库保存的策略与参数，无需在本页单独配置。";
    }
  }

  function updateControls() {
    if (!els.input) return;
    var has = validKb();
    var busy = C.busy;
    els.input.disabled = !has;
    els.input.placeholder = has ? "请输入你的问题…" : "请先在 Knowledge Bases 中选择或创建知识库";
    els.send.hidden = busy;
    els.stop.hidden = !busy;
    els.send.disabled = !has || busy || !els.input.value.trim();
    els.newBtn.disabled = !has || busy;
    els.newBtnSide.disabled = !has || busy;
    els.input.setAttribute("aria-label", has ? "输入问题" : "请先选择知识库");
  }

  function renderParams() {
    C.params = loadLabSettings(C.currentKb);
    if (els.labSettings) {
      els.labSettings.textContent = "检索沿用 Retrieval Lab：" + labSettingsSummary(C.params);
    }
    if (els.paramError) {
      els.paramError.hidden = true;
      els.paramError.textContent = "";
    }
  }

  function validateParams() {
    C.params = loadLabSettings(C.currentKb);
    var topk = Number(C.params.top_k);
    var th = Number(C.params.score_threshold);
    if (!Number.isInteger(topk) || topk < 1 || topk > 50) {
      if (els.paramError) {
        els.paramError.textContent = "Retrieval Lab 的 Top-K 无效，请先在实验室中修正";
        els.paramError.hidden = false;
      }
      return null;
    }
    if (!isFinite(th) || th < 0 || th > 1) {
      if (els.paramError) {
        els.paramError.textContent = "Retrieval Lab 的相似度阈值无效，请先在实验室中修正";
        els.paramError.hidden = false;
      }
      return null;
    }
    return C.params;
  }

  function lastPreview(session) {
    var msgs = session.messages || [];
    for (var i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i].content) return truncate(collapseSpace(msgs[i].content), 34);
    }
    return "";
  }

  function renderSessionList() {
    if (!els.sessionList) return;
    els.sessionCount.textContent = String(C.sessions.length);
    if (!validKb()) {
      els.sessionList.innerHTML = '<div class="cs-empty">请先选择知识库</div>';
      return;
    }
    els.sessionList.innerHTML = C.sessions.map(function (s) {
      var active = s.id === C.activeId;
      var preview = lastPreview(s);
      return '<div class="cs-row' + (active ? " active" : "") + '">' +
        '<button type="button" class="cs-item" data-session-id="' + esc(s.id) + '" title="' + esc(s.title || "新对话") + '">' +
          '<span class="cs-title">' + esc(s.title || "新对话") + "</span>" +
          '<span class="cs-preview">' + esc(preview || "暂无消息") + "</span>" +
        "</button>" +
        '<button type="button" class="icon-btn cs-menu-btn" data-session-menu="' + esc(s.id) + '" aria-label="会话操作" title="会话操作">' + icon("more", 14) + "</button>" +
      "</div>";
    }).join("");
  }

  function buildSourcesEl(msg) {
    var wrap = document.createElement("div");
    wrap.className = "msg-sources";
    var head = document.createElement("div");
    head.className = "msg-sources-head";
    var left = document.createElement("span");
    left.textContent = "检索来源 · " + msg.docs.length + " 条";
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-link";
    btn.textContent = "在上下文面板查看";
    btn.setAttribute("data-select-msg", msg.id);
    btn.setAttribute("data-cc-tab", "sources");
    head.appendChild(left);
    head.appendChild(btn);
    wrap.appendChild(head);

    var list = document.createElement("ol");
    list.className = "msg-sources-list";
    msg.docs.forEach(function (doc, idx) {
      var li = document.createElement("li");
      var b = document.createElement("button");
      b.type = "button";
      b.className = "msg-sources-item";
      b.setAttribute("data-select-msg", msg.id);
      b.setAttribute("data-cc-tab", "sources");
      b.innerHTML =
        '<span class="src-idx">[' + (idx + 1) + "]</span>" +
        '<span class="src-name" title="' + esc(doc.filename) + '">' + esc(doc.filename) + "</span>" +
        '<span class="src-score" title="Vector IP / Rerank logit">IP ' + formatScore(doc.similarity_score) +
          " · Rerank " + formatScore(doc.rerank_score) + "</span>" +
        '<span class="src-snippet">' + esc(truncate(collapseSpace(doc.context), 52)) + "</span>";
      li.appendChild(b);
      list.appendChild(li);
    });
    wrap.appendChild(list);

    var note = document.createElement("div");
    note.className = "msg-sources-note";
    note.textContent = "编号为送入生成的顺序；检索 IP 与 Rerank logit 量纲不同，不可直接比较。";
    wrap.appendChild(note);
    return wrap;
  }

  function buildMessageEl(msg, streaming) {
    var row = document.createElement("div");
    row.className = "msg msg-" + msg.role + (msg.error ? " msg-error" : "");
    row.dataset.id = msg.id;

    var avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.setAttribute("aria-hidden", "true");
    avatar.innerHTML = msg.role === "user" ? icon("user", 14) : icon("bot", 14);

    var body = document.createElement("div");
    body.className = "msg-body";
    var bubble = document.createElement("div");
    bubble.className = "bubble";

    if (msg.role === "assistant") {
      if (msg.content) {
        bubble.innerHTML = md.render(msg.content) + (streaming ? '<span class="cursor"></span>' : "");
      } else if (streaming) {
        bubble.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
      }
    } else {
      var plain = document.createElement("div");
      plain.className = "plain";
      plain.textContent = msg.content;
      bubble.appendChild(plain);
    }
    body.appendChild(bubble);
    if (msg.role === "assistant" && Array.isArray(msg.docs) && msg.docs.length) {
      body.appendChild(buildSourcesEl(msg));
    }
    row.appendChild(avatar);
    row.appendChild(body);
    return row;
  }

  function renderMessages() {
    if (!els.messages) return;
    var session = activeSession();
    var messages = validKb() && session ? session.messages : [];
    ensureIds(messages);
    els.messages.innerHTML = "";
    var frag = document.createDocumentFragment();
    messages.forEach(function (msg) {
      frag.appendChild(buildMessageEl(msg, msg === C.streamingMsg));
    });
    els.messages.appendChild(frag);
    els.empty.hidden = messages.length > 0;
    updateKbLabels();
    updateControls();
    scrollToBottom(true);
  }

  function updateStreamingBubble() {
    var msg = C.streamingMsg;
    if (!msg) return;
    var row = els.messages.querySelector('[data-id="' + msg.id + '"]');
    if (!row) return;
    var bubble = row.querySelector(".bubble");
    if (!bubble) return;
    if (msg.content) bubble.innerHTML = md.render(msg.content) + '<span class="cursor"></span>';
    else bubble.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
  }

  function scheduleStreamRender() {
    if (C.frame) return;
    C.frame = requestAnimationFrame(function () {
      C.frame = 0;
      updateStreamingBubble();
      scrollToBottom(false);
    });
  }

  /* ========================================================================
     上下文面板
     ======================================================================== */
  function applyContextOpen() {
    if (!els.app) return;
    els.app.classList.toggle("context-open", !!C.contextOpen);
    if (els.toggleContextBtn) {
      els.toggleContextBtn.setAttribute("aria-expanded", C.contextOpen ? "true" : "false");
      els.toggleContextBtn.textContent = C.contextOpen ? "收起上下文" : "上下文面板";
    }
    try { util.storage.set("ragStudio.chat.contextOpen", C.contextOpen ? "1" : "0"); } catch (_) { /* ignore */ }
  }

  function closeMobileSessions() {
    if (els.app) els.app.classList.remove("sessions-open");
  }

  function assistantDocMessages(session) {
    var out = [];
    if (!session) return out;
    var lastUser = "";
    session.messages.forEach(function (m, idx) {
      if (m.role === "user") lastUser = m.content || "";
      if (m.role === "assistant" && Array.isArray(m.docs) && m.docs.length) {
        out.push({ msg: m, idx: idx, question: lastUser });
      }
    });
    return out;
  }

  function currentContextMessage(session) {
    var msgs = session ? session.messages : [];
    if (C.selectedMessageId) {
      for (var i = 0; i < msgs.length; i += 1) {
        if (msgs[i].id === C.selectedMessageId) return msgs[i];
      }
    }
    for (var j = msgs.length - 1; j >= 0; j -= 1) {
      if (msgs[j].role === "assistant" && msgs[j].docs && msgs[j].docs.length) return msgs[j];
    }
    for (var k = msgs.length - 1; k >= 0; k -= 1) {
      if (msgs[k].role === "assistant") return msgs[k];
    }
    return null;
  }

  function renderContextTabs() {
    Array.prototype.forEach.call(pageEl.querySelectorAll("[data-cc-tab]"), function (btn) {
      var active = btn.getAttribute("data-cc-tab") === C.contextTab && btn.classList.contains("cc-tab");
      if (btn.classList.contains("cc-tab")) {
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-selected", active ? "true" : "false");
      }
    });
  }

  function contextEmptyHtml(title, desc, actionsHtml) {
    return '<div class="cc-empty">' + ui.emptyState({ small: true, icon: "layers", title: title, desc: desc, actionsHtml: actionsHtml || "" }) + "</div>";
  }

  function renderDebugBlock(debug) {
    if (!debug || typeof debug !== "object") return "";
    var prompt = debug.prompt || {};
    var retrieval = debug.retrieval || {};
    var timings = debug.timings_ms || {};
    var expanded = Array.isArray(retrieval.expanded_queries) ? retrieval.expanded_queries : [];
    return '<div class="cc-debug">' +
      '<div class="cc-note">同一次 Chat 请求的轻量 debug 快照（非 Langfuse 全链 <span class="mono">/api/trace</span>）。Token 用量未采集时为 null。</div>' +
      '<dl class="cc-debug-kv">' +
        "<dt>知识库</dt><dd class=\"mono\">" + esc(debug.knowledge_base || "—") + "</dd>" +
        "<dt>策略</dt><dd class=\"mono\">" + esc(debug.strategy || "auto") + "</dd>" +
        "<dt>Top-K / 阈值</dt><dd class=\"mono\">" + esc(String(debug.topk != null ? debug.topk : "—")) + " / " + esc(String(debug.score_threshold != null ? debug.score_threshold : "—")) + "</dd>" +
        "<dt>耗时 (ms)</dt><dd class=\"mono\">检索 " + esc(String(timings.retrieval != null ? timings.retrieval : "—")) +
          " · 生成 " + esc(String(timings.generate != null ? timings.generate : "—")) +
          " · 合计 " + esc(String(timings.total != null ? timings.total : "—")) + "</dd>" +
        "<dt>送入文档数</dt><dd>" + esc(String(retrieval.doc_count != null ? retrieval.doc_count : "—")) + "</dd>" +
      "</dl>" +
      (retrieval.route_notes ? '<p class="note">' + esc(retrieval.route_notes) + "</p>" : "") +
      (expanded.length ? '<details class="cc-debug-section"><summary>扩展问句</summary><ul class="cc-debug-list">' +
        expanded.map(function (q) { return "<li>" + esc(q) + "</li>"; }).join("") + "</ul></details>" : "") +
      (prompt.augmented_user_content ? '<details class="cc-debug-section" open><summary>送入最后一轮 user（augmented）</summary>' +
        '<div class="cc-context">' + esc(prompt.augmented_user_content) + "</div></details>" : "") +
    "</div>";
  }

  function updateContextPanel() {
    if (!els.contextBody) return;
    renderContextTabs();
    var session = activeSession();
    var msg = currentContextMessage(session);
    var docs = msg && Array.isArray(msg.docs) ? msg.docs : [];

    // 回答选择器
    var docMsgs = assistantDocMessages(session);
    if (C.contextTab === "sources" || C.contextTab === "context") {
      if (docMsgs.length && msg && msg.role === "assistant" && msg.docs && msg.docs.length) {
        els.contextPicker.hidden = false;
        els.contextPicker.innerHTML = '<label class="cc-picker-label" for="ccAnswerSelect">当前回答</label>' +
          '<select id="ccAnswerSelect" class="select select-sm" aria-label="选择回答">' +
          docMsgs.map(function (item) {
            return '<option value="' + esc(item.msg.id) + '"' + (item.msg.id === msg.id ? " selected" : "") + ">" +
              esc(truncate(collapseSpace(item.question || "（无问题）"), 30)) + " · " + item.msg.docs.length + " 条来源</option>";
          }).join("") + "</select>";
      } else {
        els.contextPicker.hidden = true;
        els.contextPicker.innerHTML = "";
      }
    } else {
      els.contextPicker.hidden = true;
      els.contextPicker.innerHTML = "";
    }

    var html = "";
    if (C.contextTab === "sources") {
      if (!validKb()) {
        html = contextEmptyHtml("未选择知识库", "请先在 Knowledge Bases 中选择或创建知识库。");
      } else if (!msg || msg.role !== "assistant") {
        html = contextEmptyHtml("暂无来源", "发送问题后，这里会展示本次回答命中的检索来源（编号、文件名、摘要与分数）。");
      } else if (!docs.length) {
        html = contextEmptyHtml("该回答未返回检索上下文", "后端未返回 docs（需要 return_docs=true）。真实模式下请确认 /api/chat/stream 的 docs 字段。");
      } else {
        var scoreNote = msg.meta && msg.meta.score_note ? String(msg.meta.score_note) : "检索 IP（similarity_score）与 Rerank logit（rerank_score）量纲不同，不可横向比较。";
        html = '<div class="cc-note">编号为送入生成的顺序（rank）；' + esc(scoreNote) + "</div>" +
          docs.map(function (doc, idx) {
            var full = String(doc.context || "");
            var snippet = truncate(collapseSpace(full), 120);
            var rank = doc.rank != null ? doc.rank : idx + 1;
            return '<div class="cc-source">' +
              '<div class="cc-source-head"><span class="mono muted">[' + rank + "]</span><b>" + esc(doc.filename) + "</b>" +
                (doc.chunk_id ? '<span class="mono muted cc-chunk" title="chunk_id">' + esc(truncate(doc.chunk_id, 18)) + "</span>" : "") +
              "</div>" +
              '<div class="cc-source-scores">' +
                '<span class="cc-score" title="Vector IP">检索 IP ' + formatScore(doc.similarity_score) + "</span>" +
                '<span class="cc-score" title="cross-encoder logit">Rerank ' + formatScore(doc.rerank_score) + "</span>" +
              "</div>" +
              '<div class="cc-snippet">' + esc(snippet || "（空上下文）") + "</div>" +
              (full.length > snippet.length ? '<details class="cc-source-more"><summary>查看原文</summary><div class="cc-full">' + esc(full) + "</div></details>" : "") +
            "</div>";
          }).join("");
      }
    } else if (C.contextTab === "context") {
      if (!validKb()) {
        html = contextEmptyHtml("未选择知识库", "请先在 Knowledge Bases 中选择或创建知识库。");
      } else if (!msg || msg.role !== "assistant") {
        html = contextEmptyHtml("暂无上下文", "发送问题后，这里会展示检索文档拼接成的上下文文本。");
      } else if (!docs.length) {
        html = contextEmptyHtml("该回答未返回检索上下文", "后端未返回 docs（需要 return_docs=true），无法展示检索上下文。");
      } else {
        var debugPrompt = msg.meta && msg.meta.debug && msg.meta.debug.prompt;
        var authority = debugPrompt && debugPrompt.augmented_user_content ? String(debugPrompt.augmented_user_content) : "";
        var ctxText = authority || docs.map(function (doc, idx) {
          var rank = doc.rank != null ? doc.rank : idx + 1;
          return "[" + rank + "] " + String(doc.filename || "文档") + "\n" + String(doc.context || "");
        }).join("\n\n");
        html = '<div class="cc-note">' + (authority
          ? "展示 debug 中送入最后一轮 user 的完整内容（与后端 GenerateChain.augment 一致）。"
          : "按 docs 拼接的近似上下文；在 Trace 标签下发送问题可获取权威 augmented_user_content。") + "</div>" +
          '<div class="cc-actions"><button type="button" class="btn btn-sm" data-chat-action="copy-context">' + icon("copy", 13) + "复制上下文</button></div>" +
          '<div class="cc-context">' + esc(ctxText) + "</div>";
      }
    } else if (C.contextTab === "prompt") {
      if (C.chatConfigLoading) {
        html = contextEmptyHtml("加载 Prompt 配置", "正在从 GET /api/chat/config 拉取脱敏模板…");
      } else if (C.chatConfigError) {
        html = contextEmptyHtml("无法加载 Prompt 配置", C.chatConfigError,
          '<button type="button" class="btn btn-sm" data-chat-action="reload-chat-config">重试</button>');
      } else if (C.chatConfig) {
        var cfg = C.chatConfig;
        var templates = cfg.templates || {};
        var assembly = cfg.assembly || {};
        var models = cfg.models || {};
        html = '<div class="cc-info-box"><div class="cc-info-head"><span class="badge-status ok"><span class="dot"></span>只读</span><b>Prompt 配置</b></div>' +
          '<p>来自 <span class="mono">GET /api/chat/config</span>；不含密钥与完整配置文件。</p>' +
          '<p class="note">' + esc(assembly.history || "") + " · " + esc(assembly.last_user || "") + "</p></div>" +
          '<dl class="cc-debug-kv">' +
            "<dt>LLM</dt><dd class=\"mono\">" + esc((models.llm && models.llm.name) || "—") + "</dd>" +
            "<dt>Embedding</dt><dd class=\"mono\">" + esc((models.embedding && models.embedding.name) || "—") +
              (models.embedding && models.embedding.dimensions != null ? " · " + esc(String(models.embedding.dimensions)) + "d" : "") + "</dd>" +
            "<dt>Rerank</dt><dd class=\"mono\">" + esc((models.rerank && models.rerank.name) || "—") + "</dd>" +
          "</dl>" +
          '<details class="cc-debug-section" open><summary>rag_template（生成链使用）</summary>' +
            '<div class="cc-context mono">' + esc(templates.rag || "（未返回）") + "</div></details>" +
          (templates.chat ? '<details class="cc-debug-section"><summary>chat_template（对照）</summary>' +
            '<p class="note">' + esc(templates.chat_note || "当前对话链未使用 chat 模板。") + "</p>" +
            '<div class="cc-context mono">' + esc(templates.chat) + "</div></details>" : "") +
          '<div class="cc-actions"><button type="button" class="btn btn-sm" disabled title="Prompt 编辑（Phase 2）">编辑 Prompt（Phase 2）</button></div>';
      } else {
        html = contextEmptyHtml("Prompt 配置未加载", "请点击加载或刷新页面。",
          '<button type="button" class="btn btn-sm" data-chat-action="reload-chat-config">加载配置</button>');
      }
    } else if (C.contextTab === "trace") {
      var dbg = msg && msg.meta && msg.meta.debug;
      html = '<div class="cc-info-box"><div class="cc-info-head"><span class="badge-status ' + (dbg ? "ok" : "muted") + '"><span class="dot"></span>' +
        (dbg ? "已采集" : "未采集") + "</span><b>Chat debug trace</b></div>" +
        '<p>在同一次 Chat 请求中附带 <span class="mono">return_debug=true</span>（本页在 <b>Trace</b> 标签激活时发送会自动带上）。不会自动调用 <span class="mono">POST /api/trace</span>。</p>' +
        '<p class="note">' + (store.state.traceEnabled ? "网关已开启 /api/trace，仍须人工触发。" : "网关默认关闭 /api/trace（RAG_ENABLE_TRACE=false）。") +
          (dbg ? "" : " 当前回答无 debug：请在 Trace 标签下重新提问。") + "</p></div>" +
        (dbg ? renderDebugBlock(dbg) : "") +
        '<div class="cc-actions"><button type="button" class="btn btn-sm btn-primary" data-chat-action="go-traces">' + icon("activity", 13) +
          ((msg && msg.meta && msg.meta.trace_id) ? "在 Observability 中查看 Trace" : "打开 Observability") + "</button>" +
        '<button type="button" class="btn btn-sm" data-chat-action="go-retrieval">' + icon("retrieval", 13) + "前往 Retrieval Lab</button></div>" +
        '<p class="note">真实模式对话默认落库 Chat Trace（末帧 SSE 返回 <span class="mono">trace_id</span>）。Token：generate.usage 为 null 时不估算。</p>';
    }
    els.contextBody.innerHTML = html;
  }

  function setContextTab(tab) {
    if (["sources", "context", "prompt", "trace"].indexOf(tab) === -1) return;
    C.contextTab = tab;
    if (tab === "prompt" && !C.chatConfig && !C.chatConfigLoading) loadChatConfig();
    updateContextPanel();
  }

  function selectContextMessage(msgId, tab) {
    if (msgId) C.selectedMessageId = msgId;
    if (tab) C.contextTab = tab;
    if (!C.contextOpen) {
      C.contextOpen = true;
      applyContextOpen();
    }
    updateContextPanel();
  }

  /* ========================================================================
     会话操作
     ======================================================================== */
  function handleNewSession() {
    if (!validKb() || C.busy) return;
    var kb = store.state.selectedKb;
    var session = makeSession([]);
    C.sessions.unshift(session);
    C.activeByKb[kb] = session.id;
    C.activeId = session.id;
    C.selectedMessageId = "";
    saveKbSessions(kb);
    closeMobileSessions();
    renderSessionList();
    renderMessages();
    updateContextPanel();
    updateControls();
    if (els.input) els.input.focus();
  }

  function selectSession(id) {
    if (!validKb()) return;
    if (C.busy) {
      ui.toast("请等待当前回答完成或先停止生成", "warn");
      return;
    }
    var session = findSession(C.sessions, id);
    if (!session) return;
    var kb = store.state.selectedKb;
    C.activeByKb[kb] = id;
    C.activeId = id;
    C.selectedMessageId = "";
    saveKbSessions(kb);
    closeMobileSessions();
    renderSessionList();
    renderMessages();
    updateContextPanel();
    updateControls();
  }

  function openRenameDialog(session) {
    var body = document.createElement("div");
    body.innerHTML = '<div class="field"><label class="field-label" for="chatRenameInput">会话名称</label>' +
      '<input id="chatRenameInput" class="input" type="text" maxlength="60" autocomplete="off" value="' + esc(session.title || "") + '"></div>' +
      '<div class="field-error" id="chatRenameError" role="alert" hidden></div>';
    ui.openDialog({
      title: "重命名会话",
      size: "sm",
      body: body,
      actions: [
        { label: "取消", onClick: function (close) { close("cancel"); return false; } },
        {
          label: "保存", tone: "primary", id: "chatRenameSave",
          onClick: function (close) {
            var input = body.querySelector("#chatRenameInput");
            var name = input.value.trim();
            var err = body.querySelector("#chatRenameError");
            if (!name) {
              err.textContent = "会话名称不能为空";
              err.hidden = false;
              input.focus();
              return false;
            }
            session.title = name;
            session.updatedAt = nowStr();
            saveKbSessions(C.currentKb);
            renderSessionList();
            ui.toast("会话已重命名", "ok");
            return true;
          }
        }
      ],
      initialFocus: "#chatRenameInput",
      onMount: function (bodyEl, close, api) {
        var btn = api.getButton("chatRenameSave");
        bodyEl.addEventListener("keydown", function (e) {
          if (e.key === "Enter" && !e.isComposing) {
            e.preventDefault();
            if (btn && !btn.disabled) btn.click();
          }
        });
      }
    });
  }

  function clearSession(session) {
    if (C.busy) return;
    ui.confirm({
      title: "清空会话消息",
      message: "将清空会话「" + (session.title || "新对话") + "」中的全部消息（保留会话本身）。此操作不可恢复。",
      confirmLabel: "清空",
      danger: true
    }).then(function (ok) {
      if (!ok) return;
      session.messages = [];
      session.title = "新对话";
      session.updatedAt = nowStr();
      if (C.selectedMessageId) C.selectedMessageId = "";
      saveKbSessions(C.currentKb);
      renderSessionList();
      renderMessages();
      updateContextPanel();
      ui.toast("会话消息已清空", "ok");
    });
  }

  function deleteSession(session) {
    if (C.busy) return;
    ui.confirm({
      title: "删除会话",
      message: "将删除会话「" + (session.title || "新对话") + "」及其全部消息。此操作不可恢复。",
      confirmLabel: "删除会话",
      danger: true
    }).then(function (ok) {
      if (!ok) return;
      var kb = store.state.selectedKb;
      C.sessions = C.sessions.filter(function (s) { return s.id !== session.id; });
      C.sessionsByKb[kb] = C.sessions;
      if (!C.sessions.length) {
        var fresh = makeSession([]);
        C.sessions.push(fresh);
        C.sessionsByKb[kb] = C.sessions;
      }
      if (C.activeId === session.id) {
        C.activeId = C.sessions[0].id;
        C.activeByKb[kb] = C.activeId;
        C.selectedMessageId = "";
      }
      saveKbSessions(kb);
      renderSessionList();
      renderMessages();
      updateContextPanel();
      updateControls();
      ui.toast("会话已删除", "ok");
    });
  }

  function openSessionMenu(anchor, sessionId) {
    var session = findSession(C.sessions, sessionId);
    if (!session) return;
    ui.openMenu(anchor, [
      { label: "重命名", onClick: function () { openRenameDialog(session); } },
      { label: "清空消息", onClick: function () { clearSession(session); } },
      { type: "separator" },
      { label: "删除会话", danger: true, onClick: function () { deleteSession(session); } }
    ]);
  }

  /* ========================================================================
     发送消息 / 流式接收
     ======================================================================== */
  function stopGeneration() {
    if (C.abort) C.abort.abort();
  }

  async function sendMessage(text) {
    var query = String(text || "").trim();
    if (!query) return;
    if (!validKb()) {
      ui.toast("请先选择一个知识库", "err");
      return;
    }
    if (C.busy) return;
    var params = validateParams();
    if (!params) return;
    var kb = store.state.selectedKb;
    var session = activeSession();
    if (!session) return;
    var messages = session.messages;
    var history = messages
      .filter(function (msg) { return msg.content && !msg.error; })
      .map(function (msg) { return [msg.role, msg.content]; });

    var userMsg = { id: nextMsgId(), role: "user", content: query, error: false, docs: [], meta: null };
    var assistantMsg = {
      id: nextMsgId(), role: "assistant", content: "", error: false, docs: [],
      meta: { topk: params.top_k, score_threshold: params.score_threshold, strategy: params.strategy }
    };
    messages.push(userMsg, assistantMsg);
    if (session.title === "新对话") session.title = titleFromMessages(messages);
    session.updatedAt = nowStr();

    C.token += 1;
    var token = C.token;
    C.busy = true;
    C.abort = new AbortController();
    C.streamingMsg = assistantMsg;
    C.selectedMessageId = assistantMsg.id;

    els.input.value = "";
    autoResize();
    renderSessionList();
    renderMessages();
    scrollToBottom(true);
    updateControls();
    updateContextPanel();

    try {
      var stream = store.state.api.chatStream({
        query: query,
        kb: kb,
        history: history,
        topk: params.top_k,
        top_k: params.top_k,
        score_threshold: params.score_threshold,
        strategy: params.strategy,
        rerank: params.rerank,
        rerank_top_n: params.rerank_top_n,
        rrf_k: params.rrf_k,
        multi_query: params.multi_query,
        route_query_by_file: params.route_query_by_file,
        routes: params.routes,
        weights: params.weights,
        return_docs: true,
        return_debug: C.contextTab === "trace",
        signal: C.abort.signal,
        onDocs: function (docs, scoreNote) {
          if (token !== C.token) return;
          assistantMsg.docs = sanitizeDocs(docs);
          if (scoreNote) {
            assistantMsg.meta = assistantMsg.meta || {};
            assistantMsg.meta.score_note = String(scoreNote);
          }
          if (C.selectedMessageId === assistantMsg.id) updateContextPanel();
        },
        onDebug: function (debug) {
          if (token !== C.token) return;
          assistantMsg.meta = assistantMsg.meta || {};
          assistantMsg.meta.debug = debug;
          if (C.selectedMessageId === assistantMsg.id) updateContextPanel();
        },
        onTraceId: function (traceId) {
          if (token !== C.token) return;
          assistantMsg.meta = assistantMsg.meta || {};
          assistantMsg.meta.trace_id = String(traceId || "");
          if (C.selectedMessageId === assistantMsg.id) updateContextPanel();
        }
      });

      for await (var chunk of stream) {
        if (token !== C.token) break;
        if (typeof chunk === "string") {
          assistantMsg.content = chunk;
          scheduleStreamRender();
        }
      }
      if (token === C.token && !assistantMsg.content) {
        assistantMsg.error = true;
        assistantMsg.content = "未收到模型输出，请稍后重试。";
      }
    } catch (err) {
      if (err && err.name === "AbortError") {
        if (!assistantMsg.content) assistantMsg.content = "（已停止生成）";
      } else if (token === C.token) {
        assistantMsg.error = true;
        var partial = assistantMsg.content ? assistantMsg.content + "\n\n---\n" : "";
        assistantMsg.content = partial + "⚠️ " + ((err && err.message) || "生成失败，请稍后重试");
      }
    } finally {
      session.updatedAt = nowStr();
      saveKbSessions(kb);
      if (token === C.token) {
        C.busy = false;
        C.abort = null;
        C.streamingMsg = null;
        if (C.frame) {
          cancelAnimationFrame(C.frame);
          C.frame = 0;
        }
        if (store.state.selectedKb === kb) {
          renderSessionList();
          renderMessages();
          scrollToBottom(false);
          updateContextPanel();
        }
        updateControls();
      }
    }
  }

  function onKbChange() {
    if (C.busy || C.abort) {
      C.token += 1;
      if (C.abort) C.abort.abort();
      C.busy = false;
      C.abort = null;
      C.streamingMsg = null;
      if (C.frame) {
        cancelAnimationFrame(C.frame);
        C.frame = 0;
      }
    }
    C.selectedMessageId = "";
    closeMobileSessions();
    syncKbState();
    renderAll();
  }

  /* ========================================================================
     事件绑定
     ======================================================================== */
  function renderAll() {
    updateKbLabels();
    renderParams();
    renderSessionList();
    renderMessages();
    updateContextPanel();
    applyContextOpen();
    updateControls();
  }

  function onClick(event) {
    var tabBtn = event.target.closest(".cc-tab[data-cc-tab]");
    if (tabBtn) {
      setContextTab(tabBtn.getAttribute("data-cc-tab"));
      return;
    }
    var selectMsg = event.target.closest("[data-select-msg]");
    if (selectMsg) {
      selectContextMessage(selectMsg.getAttribute("data-select-msg"), selectMsg.getAttribute("data-cc-tab") || "sources");
      return;
    }
    var sessionMenu = event.target.closest("[data-session-menu]");
    if (sessionMenu) {
      event.stopPropagation();
      openSessionMenu(sessionMenu, sessionMenu.getAttribute("data-session-menu"));
      return;
    }
    var sessionItem = event.target.closest("[data-session-id]");
    if (sessionItem) {
      selectSession(sessionItem.getAttribute("data-session-id"));
      return;
    }
    if (event.target.closest("#chatSessionsBtn")) {
      if (els.app) els.app.classList.toggle("sessions-open");
      return;
    }
    if (event.target.closest("#chatSessionsBackdrop")) {
      closeMobileSessions();
      return;
    }
    if (event.target.closest("#chatToggleContextBtn")) {
      C.contextOpen = !C.contextOpen;
      applyContextOpen();
      return;
    }
    if (event.target.closest("#chatCloseContextBtn")) {
      C.contextOpen = false;
      applyContextOpen();
      return;
    }
    if (event.target.closest("#chatContextBackdrop")) {
      C.contextOpen = false;
      applyContextOpen();
      return;
    }
    var chatAction = event.target.closest("[data-chat-action]");
    if (chatAction) {
      var act = chatAction.getAttribute("data-chat-action");
      if (act === "copy-context") {
        var session = activeSession();
        var msg = currentContextMessage(session);
        var docs = msg && msg.docs ? msg.docs : [];
        var dbgPrompt = msg && msg.meta && msg.meta.debug && msg.meta.debug.prompt;
        var text = dbgPrompt && dbgPrompt.augmented_user_content
          ? String(dbgPrompt.augmented_user_content)
          : docs.map(function (d, idx) {
            var rank = d.rank != null ? d.rank : idx + 1;
            return "[" + rank + "] " + String(d.filename || "文档") + "\n" + d.context;
          }).join("\n\n");
        ui.copyWithToast(text, "上下文已复制");
        return;
      }
      if (act === "reload-chat-config") {
        loadChatConfig();
        return;
      }
      if (act === "go-traces") {
        var sel = currentContextMessage(activeSession());
        var tid = sel && sel.meta && sel.meta.trace_id;
        if (tid) router.navigate("#/traces/" + encodeURIComponent(String(tid)));
        else router.go("traces", { tab: "traces" });
        return;
      }
      if (act === "go-retrieval") { router.go("retrieval", {}); return; }
    }
    var sample = event.target.closest("[data-sample]");
    if (sample) {
      if (!validKb()) { ui.toast("请先选择一个知识库", "err"); return; }
      if (!C.busy) sendMessage(sample.getAttribute("data-sample"));
      return;
    }
    if (event.target.closest("#chatNewBtn") || event.target.closest("#chatNewBtnSide")) {
      handleNewSession();
      return;
    }
    if (event.target.closest("#chatSendBtn")) {
      sendMessage(els.input.value);
      return;
    }
    if (event.target.closest("#chatStopBtn")) {
      stopGeneration();
      return;
    }
  }

  function onChange(event) {
    var t = event.target;
    if (t.id === "ccAnswerSelect") {
      C.selectedMessageId = t.value;
      updateContextPanel();
      return;
    }
  }

  function onInput(event) {
    var t = event.target;
    if (t.id === "chatInput") {
      autoResize();
      if (els.paramError) els.paramError.hidden = true;
      updateControls();
      return;
    }
  }

  function onKeydown(event) {
    if (event.key === "Escape") {
      if (els.app && els.app.classList.contains("sessions-open")) {
        closeMobileSessions();
        return;
      }
      if (!document.querySelector("#modalRoot .modal-backdrop") && !document.querySelector("#popoverRoot .menu-panel")) {
        if (C.contextOpen && global.innerWidth < 1280) {
          C.contextOpen = false;
          applyContextOpen();
        }
      }
      return;
    }
    if (event.target === els.input && event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!C.busy) sendMessage(els.input.value);
    }
  }

  function bindEvents() {
    pageEl.addEventListener("click", onClick);
    pageEl.addEventListener("change", onChange);
    pageEl.addEventListener("input", onInput);
    global.addEventListener("keydown", onKeydown);
    store.on("kb", onKbChange);
    store.on("kbs", function () {
      if (validKb()) {
        updateKbLabels();
        updateControls();
      } else if (C.currentKb) {
        onKbChange();
      }
    });
  }

  function init() {
    pageEl = document.getElementById("page-chat");
    if (!pageEl) return;
    buildPage();
    bindEvents();
    loadChatConfig();
    var storedCtx = util.storage.get("ragStudio.chat.contextOpen", null);
    if (global.innerWidth < 1280) C.contextOpen = false;
    else C.contextOpen = storedCtx === null ? true : (storedCtx === "1" || storedCtx === true);
    applyContextOpen();
    syncKbState();
    renderAll();
  }

  function show() {
    if (!pageEl) return;
    syncKbState();
    renderAll();
  }

  RS.chatPage = {
    init: init,
    show: show
  };
})(typeof window !== "undefined" ? window : globalThis);
