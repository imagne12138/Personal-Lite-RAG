/* RAG Studio · Hash 路由（兼容 file:// 与静态托管，无服务端重写） */
(function (global) {
  "use strict";

  var RS = global.RagStudio = global.RagStudio || {};

  var VALID_PAGES = ["kb", "retrieval", "chat", "traces", "evaluation"];
  var ALIASES = { observability: "traces" };
  var listeners = [];

  function safeDecode(value) {
    try {
      return decodeURIComponent(String(value || "").replace(/\+/g, " "));
    } catch (_) {
      return String(value || "");
    }
  }

  function parse(hash) {
    var raw = String(hash == null ? (global.location && global.location.hash) || "" : hash).replace(/^#\/?/, "");
    var qIndex = raw.indexOf("?");
    var path = qIndex >= 0 ? raw.slice(0, qIndex) : raw;
    var query = qIndex >= 0 ? raw.slice(qIndex + 1) : "";
    var segments = path.split("/").filter(Boolean);
    var page = segments[0] || "kb";
    if (ALIASES[page]) page = ALIASES[page];
    if (VALID_PAGES.indexOf(page) === -1) page = "kb";

    var params = {};
    query.split("&").forEach(function (pair) {
      if (!pair) return;
      var idx = pair.indexOf("=");
      var key = idx >= 0 ? pair.slice(0, idx) : pair;
      var value = idx >= 0 ? pair.slice(idx + 1) : "";
      params[safeDecode(key)] = safeDecode(value);
    });

    // 支持 hash 子路径，例如 #/traces/<run_id> → params.id
    if (segments.length > 1 && params.id === undefined) {
      params.id = safeDecode(segments.slice(1).join("/"));
    }

    return { page: page, params: params };
  }

  function build(page, params) {
    var pairs = [];
    Object.keys(params || {}).forEach(function (key) {
      var value = params[key];
      if (value === undefined || value === null || value === "") return;
      pairs.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(value)));
    });
    return "#/" + page + (pairs.length ? "?" + pairs.join("&") : "");
  }

  function current() {
    return parse(global.location ? global.location.hash : "");
  }

  function dispatch() {
    var route = current();
    listeners.slice().forEach(function (fn) {
      try {
        fn(route);
      } catch (err) {
        if (global.console) console.error("[RAG Studio] route handler error", err);
      }
    });
  }

  function go(page, params) {
    var hash = build(page, params || {});
    if (global.location.hash === hash) {
      dispatch();
      return;
    }
    global.location.hash = hash;
  }

  function navigate(hash) {
    var next = String(hash || "#/kb");
    if (next.charAt(0) !== "#") next = "#" + (next.charAt(0) === "/" ? next : "/" + next);
    if (global.location.hash === next) {
      dispatch();
      return;
    }
    global.location.hash = next;
  }

  function replace(page, params) {
    var hash = build(page, params || {});
    try {
      global.history.replaceState(null, "", hash);
      dispatch();
    } catch (_) {
      global.location.hash = hash;
    }
  }

  function onChange(fn) {
    listeners.push(fn);
    return function off() {
      var idx = listeners.indexOf(fn);
      if (idx >= 0) listeners.splice(idx, 1);
    };
  }

  global.addEventListener("hashchange", dispatch);

  RS.router = {
    parse: parse,
    build: build,
    current: current,
    go: go,
    navigate: navigate,
    replace: replace,
    onChange: onChange,
    dispatch: dispatch,
    VALID_PAGES: VALID_PAGES
  };
})(typeof window !== "undefined" ? window : globalThis);
