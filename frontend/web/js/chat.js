/* RAG Studio · Chat Playground（基础对话模式：保留流式对话，按知识库隔离会话） */
(function (global) {
  "use strict";

  var RS = global.RagStudio = global.RagStudio || {};
  var util = RS.util;
  var store = RS.store;
  var ui = RS.ui;
  var md = global.RagMarkdown;

  var esc = util.escapeHtml;
  var icon = util.icon;

  var SAMPLE_QUERIES = [
    "RAG 的五种文本切分策略有哪些？",
    "《大学生创新创业三年行动计划》的主要内容是什么？",
    "什么是 GraphRAG？它和普通 RAG 有什么区别？"
  ];

  var pageEl = null;
  var els = {};
  var chat = {
    conversations: {},
    busy: false,
    abort: null,
    streamingMsg: null,
    frame: 0,
    token: 0,
    seq: 0
  };

  function storageKey(kb) {
    return "ragStudio.chat." + kb;
  }

  function ensureIds(messages) {
    messages.forEach(function (msg) {
      if (!msg.id) {
        chat.seq += 1;
        msg.id = "m" + chat.seq;
      }
    });
  }

  function loadConversation(kb) {
    if (!kb) return [];
    if (chat.conversations[kb]) return chat.conversations[kb];
    var stored = util.storage.get(storageKey(kb), []);
    if (!Array.isArray(stored)) stored = [];
    var list = stored.filter(function (msg) {
      return msg && (msg.role === "user" || msg.role === "assistant") && typeof msg.content === "string";
    }).slice(-40).map(function (msg) {
      return { role: msg.role, content: msg.content, error: !!msg.error };
    });
    ensureIds(list);
    chat.conversations[kb] = list;
    return list;
  }

  function saveConversation(kb, messages) {
    if (!kb) return;
    var trimmed = messages.slice(-40).map(function (msg) {
      return { role: msg.role, content: msg.content || "", error: !!msg.error };
    });
    chat.conversations[kb] = messages;
    util.storage.set(storageKey(kb), trimmed);
  }

  function validKb() {
    var kb = store.state.selectedKb;
    return !!kb && store.state.kbs.indexOf(kb) !== -1;
  }

  function buildMessageEl(msg, streaming) {
    var row = document.createElement("div");
    row.className = "msg msg-" + msg.role + (msg.error ? " msg-error" : "");
    row.dataset.id = msg.id;

    var avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.setAttribute("aria-hidden", "true");
    avatar.innerHTML = msg.role === "user" ? icon("user", 14) : icon("bot", 14);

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

    row.appendChild(avatar);
    row.appendChild(bubble);
    return row;
  }

  function renderConversation() {
    if (!els.messages) return;
    var kb = store.state.selectedKb;
    var messages = validKb() ? loadConversation(kb) : [];
    ensureIds(messages);

    els.messages.innerHTML = "";
    var frag = document.createDocumentFragment();
    messages.forEach(function (msg) {
      frag.appendChild(buildMessageEl(msg, msg === chat.streamingMsg));
    });
    els.messages.appendChild(frag);
    els.empty.hidden = messages.length > 0;
    updateControls();
    scrollToBottom(true);
  }

  function updateStreamingBubble() {
    var msg = chat.streamingMsg;
    if (!msg) return;
    var row = els.messages.querySelector('[data-id="' + msg.id + '"]');
    if (!row) return;
    var bubble = row.querySelector(".bubble");
    if (!bubble) return;
    if (msg.content) {
      bubble.innerHTML = md.render(msg.content) + '<span class="cursor"></span>';
    } else {
      bubble.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    }
  }

  function scheduleStreamRender() {
    if (chat.frame) return;
    chat.frame = requestAnimationFrame(function () {
      chat.frame = 0;
      updateStreamingBubble();
      scrollToBottom(false);
    });
  }

  function scrollToBottom(force) {
    if (!els.scroll) return;
    var nearBottom = els.scroll.scrollHeight - els.scroll.scrollTop - els.scroll.clientHeight < 120;
    if (force || nearBottom) els.scroll.scrollTop = els.scroll.scrollHeight;
  }

  function autoResize() {
    if (!els.input) return;
    els.input.style.height = "auto";
    els.input.style.height = Math.min(els.input.scrollHeight, 150) + "px";
  }

  function updateLabels() {
    var kb = store.state.selectedKb;
    var has = validKb();
    if (els.kbPill) els.kbPill.textContent = has ? kb : "未选择";
    if (els.kbBar) {
      els.kbBar.textContent = has ? "知识库：" + kb : "未选择知识库 · 请先在 Knowledge Bases 中选择或创建";
    }
  }

  function updateControls() {
    var has = validKb();
    var busy = chat.busy;
    if (!els.input) return;
    els.input.disabled = !has;
    els.input.placeholder = has ? "请输入你的问题…" : "请先在 Knowledge Bases 中选择或创建知识库";
    els.send.hidden = busy;
    els.stop.hidden = !busy;
    els.send.disabled = !has || busy || !els.input.value.trim();
    els.newBtn.disabled = !has || busy;
    els.input.setAttribute("aria-label", has ? "输入问题" : "请先选择知识库");
  }

  function stopGeneration() {
    if (chat.abort) chat.abort.abort();
  }

  function handleNewChat() {
    var kb = store.state.selectedKb;
    if (!validKb() || chat.busy) return;
    chat.conversations[kb] = [];
    util.storage.remove(storageKey(kb));
    renderConversation();
    els.input.focus();
  }

  async function sendMessage(text) {
    var query = String(text || "").trim();
    var kb = store.state.selectedKb;
    if (!query) return;
    if (!validKb()) {
      ui.toast("请先选择一个知识库", "err");
      return;
    }
    if (chat.busy) return;

    var messages = loadConversation(kb);
    ensureIds(messages);
    var history = messages
      .filter(function (msg) { return msg.content && !msg.error; })
      .map(function (msg) { return [msg.role, msg.content]; });

    chat.seq += 1;
    var userMsg = { id: "m" + chat.seq, role: "user", content: query };
    chat.seq += 1;
    var assistantMsg = { id: "m" + chat.seq, role: "assistant", content: "", error: false };
    messages.push(userMsg, assistantMsg);

    chat.token += 1;
    var token = chat.token;
    chat.busy = true;
    chat.abort = new AbortController();
    chat.streamingMsg = assistantMsg;

    els.input.value = "";
    autoResize();
    renderConversation();
    scrollToBottom(true);
    updateControls();

    try {
      var stream = store.state.api.chatStream({
        query: query,
        kb: kb,
        history: history,
        return_docs: false,
        signal: chat.abort.signal
      });

      for await (var chunk of stream) {
        if (token !== chat.token) break;
        if (typeof chunk === "string") {
          assistantMsg.content = chunk;
          scheduleStreamRender();
        }
      }

      if (token === chat.token && !assistantMsg.content) {
        assistantMsg.error = true;
        assistantMsg.content = "未收到模型输出，请稍后重试。";
      }
    } catch (err) {
      if (err && err.name === "AbortError") {
        if (!assistantMsg.content) assistantMsg.content = "（已停止生成）";
      } else if (token === chat.token) {
        assistantMsg.error = true;
        var partial = assistantMsg.content ? assistantMsg.content + "\n\n---\n" : "";
        assistantMsg.content = partial + "⚠️ " + ((err && err.message) || "生成失败，请稍后重试");
      }
    } finally {
      saveConversation(kb, messages);
      if (token === chat.token) {
        chat.busy = false;
        chat.abort = null;
        chat.streamingMsg = null;
        if (chat.frame) {
          cancelAnimationFrame(chat.frame);
          chat.frame = 0;
        }
        if (store.state.selectedKb === kb) {
          renderConversation();
          scrollToBottom(false);
        }
        updateControls();
      }
    }
  }

  function onKbChange() {
    if (chat.busy) {
      // 切换知识库时中断旧流，旧请求的 finally 只保存旧会话，不再修改全局状态
      chat.token += 1;
      if (chat.abort) chat.abort.abort();
      chat.busy = false;
      chat.abort = null;
      chat.streamingMsg = null;
      if (chat.frame) {
        cancelAnimationFrame(chat.frame);
        chat.frame = 0;
      }
    }
    updateLabels();
    renderConversation();
    updateControls();
  }

  function bindEvents() {
    els.input.addEventListener("input", function () {
      autoResize();
      updateControls();
    });
    els.input.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (!chat.busy) sendMessage(els.input.value);
      }
    });
    els.send.addEventListener("click", function () { sendMessage(els.input.value); });
    els.stop.addEventListener("click", stopGeneration);
    els.newBtn.addEventListener("click", handleNewChat);
    els.samples.addEventListener("click", function (event) {
      var btn = event.target.closest("button[data-sample]");
      if (!btn) return;
      if (!validKb()) {
        ui.toast("请先选择一个知识库", "err");
        return;
      }
      sendMessage(btn.getAttribute("data-sample"));
    });
  }

  function init() {
    pageEl = document.getElementById("page-chat");
    if (!pageEl) return;

    var samplesHtml = SAMPLE_QUERIES.map(function (q) {
      return '<button type="button" class="chat-sample" data-sample="' + esc(q) + '">' + esc(q) + "</button>";
    }).join("");

    pageEl.innerHTML =
      '<div class="chat-wrap">' +
        '<div class="page-head">' +
          "<div>" +
            '<h1 class="page-title">Chat Playground</h1>' +
            '<p class="page-desc">基础对话模式 · 来源引用、上下文面板、Prompt 配置与检索策略待接入</p>' +
          "</div>" +
          '<div class="page-actions">' +
            '<span class="pill">KB <span class="mono" id="chatKbPill">—</span></span>' +
            '<button type="button" class="btn btn-sm" id="chatNewBtn">' + icon("plus", 13) + "新对话</button>" +
          "</div>" +
        "</div>" +
        '<div class="card chat-card">' +
          '<div class="chat-toolbar">' +
            '<span class="chat-kb-pill" id="chatKbBar">知识库：—</span>' +
            '<span class="note">当前仅展示最终回答；检索来源与 debug trace 将在后续阶段接入。</span>' +
          "</div>" +
          '<div class="chat-scroll" id="chatScroll">' +
            '<div class="chat-empty" id="chatEmpty">' +
              '<div class="ce-icon" aria-hidden="true">' + icon("chat", 18) + "</div>" +
              "<h2>开始和你的知识库对话</h2>" +
              "<p>提问后，系统会先检索当前知识库中的相关片段，再由大模型结合检索结果生成回答。</p>" +
              '<div class="chat-samples" id="chatSamples">' + samplesHtml + "</div>" +
            "</div>" +
            '<div class="chat-messages" id="chatMessages"></div>' +
          "</div>" +
          '<div class="chat-composer-wrap">' +
            '<div class="composer-box">' +
              '<textarea id="chatInput" rows="1" placeholder="请输入你的问题…" aria-label="输入问题"></textarea>' +
              '<button type="button" class="send-btn" id="chatSendBtn" aria-label="发送">' + icon("send", 16) + "</button>" +
              '<button type="button" class="send-btn stop" id="chatStopBtn" aria-label="停止生成" hidden>' + icon("stop", 16) + "</button>" +
            "</div>" +
            '<div class="chat-hint" id="chatHint">Enter 发送 · Shift + Enter 换行 · 按当前知识库隔离会话</div>' +
          "</div>" +
        "</div>" +
      "</div>";

    els = {
      input: pageEl.querySelector("#chatInput"),
      send: pageEl.querySelector("#chatSendBtn"),
      stop: pageEl.querySelector("#chatStopBtn"),
      newBtn: pageEl.querySelector("#chatNewBtn"),
      scroll: pageEl.querySelector("#chatScroll"),
      empty: pageEl.querySelector("#chatEmpty"),
      samples: pageEl.querySelector("#chatSamples"),
      messages: pageEl.querySelector("#chatMessages"),
      kbPill: pageEl.querySelector("#chatKbPill"),
      kbBar: pageEl.querySelector("#chatKbBar")
    };

    bindEvents();
    store.on("kb", onKbChange);
    store.on("kbs", function () {
      updateLabels();
      updateControls();
    });

    updateLabels();
    updateControls();
  }

  function show() {
    if (!pageEl) return;
    updateLabels();
    renderConversation();
    updateControls();
  }

  RS.chatPage = {
    init: init,
    show: show
  };
})(typeof window !== "undefined" ? window : globalThis);
