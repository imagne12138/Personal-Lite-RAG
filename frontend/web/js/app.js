/* RAG Studio · 应用启动、外壳交互、主题与路由分发 */
(function (global) {
  "use strict";

  var cfg = global.RAG_CONFIG || {};
  var RS = global.RagStudio;
  var util = RS.util;
  var store = RS.store;
  var router = RS.router;

  var esc = util.escapeHtml;
  var icon = util.icon;

  var PAGE_LABELS = {
    kb: "Knowledge Bases",
    retrieval: "Retrieval Lab",
    chat: "Chat Playground",
    traces: "Observability",
    evaluation: "Evaluation"
  };

  var THEME_KEY = "ragStudio.theme";
  var els = {};
  var currentRoute = null;
  var lastPage = null;

  function cacheEls() {
    els.app = document.getElementById("app");
    els.sidebar = document.getElementById("sidebar");
    els.sidebarBackdrop = document.getElementById("sidebarBackdrop");
    els.globalKbSelect = document.getElementById("globalKbSelect");
    els.nav = document.getElementById("nav");
    els.menuBtn = document.getElementById("menuBtn");
    els.crumbs = document.getElementById("crumbs");
    els.themeBtn = document.getElementById("themeBtn");
    els.topbarDemoPill = document.getElementById("topbarDemoPill");
    els.sidebarDemoPill = document.getElementById("sidebarDemoPill");
    els.shellHealth = document.getElementById("shellHealth");
    els.shellHealthDot = document.getElementById("shellHealthDot");
    els.shellHealthText = document.getElementById("shellHealthText");
    els.banner = document.getElementById("appBanner");
    els.view = document.getElementById("view");
    els.pageKb = document.getElementById("page-kb");
    els.pageRetrieval = document.getElementById("page-retrieval");
    els.pageChat = document.getElementById("page-chat");
    els.pageObservability = document.getElementById("page-observability");
    els.pageEvaluation = document.getElementById("page-evaluation");
  }

  /* ------------------------------------------------------------------------
     主题：默认跟随系统，可手动切换并持久化到 localStorage
     ------------------------------------------------------------------------ */
  function getStoredTheme() {
    var value = util.storage.get(THEME_KEY, "");
    return value === "light" || value === "dark" ? value : "";
  }

  function systemDark() {
    try {
      return global.matchMedia("(prefers-color-scheme: dark)").matches;
    } catch (_) {
      return false;
    }
  }

  function effectiveTheme() {
    return getStoredTheme() || (systemDark() ? "dark" : "light");
  }

  function applyTheme() {
    var stored = getStoredTheme();
    if (stored) document.documentElement.setAttribute("data-theme", stored);
    else document.documentElement.removeAttribute("data-theme");
    if (!els.themeBtn) return;
    var eff = effectiveTheme();
    els.themeBtn.innerHTML = icon(eff === "dark" ? "sun" : "moon", 16);
    var label = eff === "dark" ? "切换到浅色主题" : "切换到深色主题";
    els.themeBtn.setAttribute("aria-label", label);
    els.themeBtn.title = label + (stored ? "" : "（当前跟随系统）");
  }

  function toggleTheme() {
    var next = effectiveTheme() === "dark" ? "light" : "dark";
    util.storage.set(THEME_KEY, next);
    applyTheme();
  }

  /* ------------------------------------------------------------------------
     外壳状态
     ------------------------------------------------------------------------ */
  function renderGlobalKbSelect() {
    if (!els.globalKbSelect) return;
    var st = store.state;
    if (!st.kbs.length) {
      els.globalKbSelect.innerHTML = '<option value="">' + (st.kbsLoaded ? "暂无知识库" : "加载中…") + "</option>";
      els.globalKbSelect.disabled = true;
      els.globalKbSelect.value = "";
      return;
    }
    els.globalKbSelect.disabled = false;
    els.globalKbSelect.innerHTML = st.kbs.map(function (name) {
      return '<option value="' + esc(name) + '"' + (name === st.selectedKb ? " selected" : "") + ">" + esc(name) + "</option>";
    }).join("");
    els.globalKbSelect.value = st.selectedKb;
    els.globalKbSelect.title = st.selectedKb || "";
  }

  function renderBanner() {
    if (!els.banner) return;
    var banner = store.state.banner;
    els.banner.innerHTML = "";
    if (!banner) {
      els.banner.hidden = true;
      return;
    }
    els.banner.hidden = false;
    els.banner.className = "banner" + (banner.kind ? " " + banner.kind : "");
    var text = document.createElement("span");
    text.textContent = banner.text || "";
    els.banner.appendChild(text);
    (banner.actions || []).forEach(function (action) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn";
      btn.textContent = action.label;
      btn.addEventListener("click", function () {
        if (action.id === "retry") store.bootstrap();
        else if (action.id === "demo") store.enableDemo();
      });
      els.banner.appendChild(btn);
    });
  }

  function renderStatus() {
    var st = store.state;
    var kind = st.status.kind;
    var dotClass = kind === "ok" ? "ok" : kind === "err" ? "err" : kind === "warn" ? "warn" : "processing";
    if (els.shellHealthDot) els.shellHealthDot.className = "dot " + dotClass;
    if (els.shellHealthText) els.shellHealthText.textContent = st.status.text;
    if (els.shellHealth) {
      els.shellHealth.className = "health" + (kind === "err" ? " err" : kind === "warn" ? " warn" : "");
    }
    var demo = !!st.demo;
    if (els.topbarDemoPill) els.topbarDemoPill.hidden = !demo;
    renderBanner();
  }

  function renderCrumbs(page) {
    if (!els.crumbs) return;
    var kb = store.state.selectedKb;
    var parts = ['<span class="crumb-root">RAG Studio</span>'];
    if (kb) {
      parts.push('<span class="sep">/</span><span class="kb" title="' + esc(kb) + '">' + esc(kb) + "</span>");
    }
    parts.push('<span class="sep">/</span><span class="current">' + esc(PAGE_LABELS[page] || PAGE_LABELS.kb) + "</span>");
    els.crumbs.innerHTML = parts.join("");
  }

  function setActiveNav(page) {
    if (!els.nav) return;
    Array.prototype.forEach.call(els.nav.querySelectorAll("a[data-nav]"), function (link) {
      var match = link.getAttribute("data-nav") === page;
      link.classList.toggle("active", match);
      if (match) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
  }

  function openMobileSidebar() {
    if (!els.sidebar) return;
    els.sidebar.classList.add("open");
    if (els.sidebarBackdrop) {
      els.sidebarBackdrop.hidden = false;
      els.sidebarBackdrop.classList.add("show");
    }
  }

  function closeMobileSidebar() {
    if (!els.sidebar) return;
    els.sidebar.classList.remove("open");
    if (els.sidebarBackdrop) {
      els.sidebarBackdrop.classList.remove("show");
      els.sidebarBackdrop.hidden = true;
    }
  }

  /* ------------------------------------------------------------------------
     路由分发
     ------------------------------------------------------------------------ */
  function handleRoute(route) {
    route = route || router.current();
    currentRoute = route;
    var page = route.page;

    if (page === "kb") {
      var tab = route.params.tab;
      if (["documents", "parsing", "embedding", "metadata"].indexOf(tab) === -1) tab = "documents";
      store.setKbTab(tab, route.params.file || "");
    }

    if (els.pageKb) els.pageKb.hidden = page !== "kb";
    if (els.pageRetrieval) els.pageRetrieval.hidden = page !== "retrieval";
    if (els.pageChat) els.pageChat.hidden = page !== "chat";
    if (els.pageObservability) els.pageObservability.hidden = page !== "traces";
    if (els.pageEvaluation) els.pageEvaluation.hidden = page !== "evaluation";

    setActiveNav(page);
    renderCrumbs(page);
    closeMobileSidebar();

    var changedPage = lastPage !== page;
    lastPage = page;

    if (page === "kb") {
      if (changedPage) RS.kbPage.show();
    } else if (page === "retrieval") {
      RS.retrievalPage.show(route);
    } else if (page === "chat") {
      RS.chatPage.show(route);
    } else if (page === "traces") {
      RS.observabilityPage.show(route);
    } else if (page === "evaluation") {
      RS.evaluationPage.show(route);
    }

    if (changedPage && els.view) els.view.scrollTop = 0;
  }

  /* ------------------------------------------------------------------------
     初始化
     ------------------------------------------------------------------------ */
  function bindShell() {
    if (els.menuBtn) els.menuBtn.addEventListener("click", openMobileSidebar);
    if (els.sidebarBackdrop) els.sidebarBackdrop.addEventListener("click", closeMobileSidebar);
    if (els.nav) {
      els.nav.addEventListener("click", function (event) {
        if (event.target.closest("a")) closeMobileSidebar();
      });
    }
    if (els.globalKbSelect) {
      els.globalKbSelect.addEventListener("change", function () {
        store.selectKb(els.globalKbSelect.value);
      });
    }
    if (els.themeBtn) els.themeBtn.addEventListener("click", toggleTheme);

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && els.sidebar && els.sidebar.classList.contains("open")) {
        closeMobileSidebar();
      }
    });

    try {
      var mq = global.matchMedia("(prefers-color-scheme: dark)");
      if (mq.addEventListener) {
        mq.addEventListener("change", function () {
          if (!getStoredTheme()) applyTheme();
        });
      }
    } catch (_) {
      /* ignore */
    }
  }

  function init() {
    cacheEls();
    store.configure({ demo: !!cfg.demo, gatewayBase: cfg.gatewayBase || "" });

    applyTheme();
    RS.kbPage.init();
    RS.retrievalPage.init();
    RS.chatPage.init();
    RS.observabilityPage.init();
    RS.evaluationPage.init();
    bindShell();

    store.on("kbs", renderGlobalKbSelect);
    store.on("kb", function () {
      renderGlobalKbSelect();
      if (currentRoute) renderCrumbs(currentRoute.page);
    });
    store.on("status", renderStatus);

    renderGlobalKbSelect();
    renderStatus();

    router.onChange(handleRoute);
    if (!global.location.hash) {
      try {
        global.history.replaceState(null, "", "#/kb");
      } catch (_) {
        global.location.hash = "#/kb";
      }
    }
    handleRoute(router.current());
    applyTheme();

    store.bootstrap();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})(typeof window !== "undefined" ? window : globalThis);
