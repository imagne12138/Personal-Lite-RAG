/* RAG Studio · 通用工具（格式化、转义、存储、图标） */
(function (global) {
  "use strict";

  var RS = global.RagStudio = global.RagStudio || {};

  var ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return ESC_MAP[ch];
    });
  }

  function formatBytes(bytes) {
    if (bytes === null || bytes === undefined || isNaN(Number(bytes))) return "—";
    var n = Number(bytes);
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
    return (n / 1024 / 1024 / 1024).toFixed(2) + " GB";
  }

  function fileExt(item) {
    if (item && item.file_ext) return String(item.file_ext).replace(/^\./, "").toLowerCase();
    var match = /\.([^.]+)$/.exec((item && item.file_name) || "");
    return match ? match[1].toLowerCase() : "file";
  }

  function normalizeFile(item) {
    item = item || {};
    var chunks = item.docs_count === null || item.docs_count === undefined
      ? null
      : Number(item.docs_count);
    var version = item.file_version === null || item.file_version === undefined || item.file_version === ""
      ? null
      : Number(item.file_version);
    return {
      name: String(item.file_name || ""),
      ext: fileExt(item),
      size: item.file_size === null || item.file_size === undefined ? null : Number(item.file_size),
      chunks: chunks !== null && isNaN(chunks) ? 0 : chunks,
      created: item.create_time ? String(item.create_time) : "",
      loader: item.document_loader ? String(item.document_loader) : "",
      splitter: item.text_splitter ? String(item.text_splitter) : "",
      version: version !== null && isNaN(version) ? null : version,
      source: item.source ? String(item.source) : "",
      graphStatus: item.graphrag_status ? String(item.graphrag_status) : "",
      graphError: item.graphrag_error ? String(item.graphrag_error) : "",
      graphSyncedAt: item.graphrag_synced_at ? String(item.graphrag_synced_at) : "",
      raw: item
    };
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function nowTime() {
    var d = new Date();
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
  }

  function debounce(fn, wait) {
    var timer = null;
    return function () {
      var ctx = this;
      var args = arguments;
      clearTimeout(timer);
      timer = setTimeout(function () {
        fn.apply(ctx, args);
      }, wait);
    };
  }

  var storage = {
    get: function (key, fallback) {
      try {
        var raw = global.localStorage.getItem(key);
        if (raw === null || raw === undefined) return fallback;
        if (raw === "true") return true;
        if (raw === "false") return false;
        if (raw.charAt(0) === "{" || raw.charAt(0) === "[") {
          try {
            return JSON.parse(raw);
          } catch (_) {
            return raw;
          }
        }
        return raw;
      } catch (_) {
        return fallback;
      }
    },
    set: function (key, value) {
      try {
        if (value === null || value === undefined) {
          global.localStorage.removeItem(key);
        } else {
          global.localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
        }
        return true;
      } catch (_) {
        return false;
      }
    },
    remove: function (key) {
      try {
        global.localStorage.removeItem(key);
      } catch (_) {
        /* ignore */
      }
    }
  };

  function copyText(text) {
    var value = String(text == null ? "" : text);
    if (global.navigator && navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(value).then(function () { return true; }, function () {
        return fallbackCopy(value);
      });
    }
    return Promise.resolve(fallbackCopy(value));
  }

  function fallbackCopy(value) {
    try {
      var ta = document.createElement("textarea");
      ta.value = value;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (_) {
      return false;
    }
  }

  /* 线性图标（16x16 viewBox），仅存放静态可信 SVG 片段 */
  var ICON_PATHS = {
    database: '<ellipse cx="8" cy="3.5" rx="5" ry="2"/><path d="M3 3.5v4c0 1.1 2.2 2 5 2s5-.9 5-2v-4"/><path d="M3 7.5v4c0 1.1 2.2 2 5 2s5-.9 5-2v-4"/>',
    retrieval: '<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2 13.5 13.5"/><path d="M5.2 7h3.6M7 5.2v3.6"/>',
    chat: '<path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-2.6 2v-2H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z"/>',
    activity: '<path d="M2.5 8h2l1.4-4 2.2 8 1.4-4h4"/>',
    evaluation: '<path d="M3 13V8M8 13V3M13 13V6"/><path d="M2 13.5h12"/>',
    upload: '<path d="M8 10.5V2.8m0 0L5.2 5.6M8 2.8l2.8 2.8"/><path d="M2.8 10.5v2a.8.8 0 0 0 .8.8h8.8a.8.8 0 0 0 .8-.8v-2"/>',
    plus: '<path d="M8 3v10M3 8h10"/>',
    refresh: '<path d="M13 8a5 5 0 1 1-1.5-3.5"/><path d="M13 2.8v2.7h-2.7"/>',
    close: '<path d="M4 4l8 8M12 4l-8 8"/>',
    search: '<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2 13.5 13.5"/>',
    chevronRight: '<path d="m6 3.5 4.5 4.5L6 12.5"/>',
    chevronDown: '<path d="m3.5 6 4.5 4.5L12.5 6"/>',
    more: '<circle cx="3.4" cy="8" r="1"/><circle cx="8" cy="8" r="1"/><circle cx="12.6" cy="8" r="1"/>',
    trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8h5.8l.6-8"/>',
    check: '<path d="m3.2 8.3 3 3 6.6-6.8"/>',
    alert: '<path d="M8 2.2 14 13H2L8 2.2z"/><path d="M8 6.4v3.2M8 11.4v.2"/>',
    info: '<circle cx="8" cy="8" r="5.6"/><path d="M8 7.4v3.2M8 5.4v.2"/>',
    sun: '<circle cx="8" cy="8" r="2.8"/><path d="M8 1.6v1.4M8 13v1.4M1.6 8H3M13 8h1.4M3.5 3.5 4.5 4.5M11.5 11.5l1 1M12.5 3.5l-1 1M4.5 11.5l-1 1"/>',
    moon: '<path d="M13 9.6A5.6 5.6 0 0 1 6.4 3a5.6 5.6 0 1 0 6.6 6.6z"/>',
    menu: '<path d="M2.5 4h11M2.5 8h11M2.5 12h11"/>',
    arrowLeft: '<path d="M12.5 8h-9M7 3.5 2.5 8 7 12.5"/>',
    copy: '<rect x="5.2" y="5.2" width="7.6" height="7.6" rx="1.2"/><path d="M10.8 5.2V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v5.8a1 1 0 0 0 1 1h1.2"/>',
    file: '<path d="M4 2.2h5l3 3v8.6H4V2.2z"/><path d="M9 2.2v3h3"/>',
    folder: '<path d="M2.2 4.2a1 1 0 0 1 1-1h3l1.3 1.5h5.3a1 1 0 0 1 1 1v6.1a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V4.2z"/>',
    sliders: '<path d="M3 5h10M3 11h10"/><circle cx="6" cy="5" r="1.4"/><circle cx="10" cy="11" r="1.4"/>',
    external: '<path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9v3.5a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1H7"/>',
    clock: '<circle cx="8" cy="8" r="5.6"/><path d="M8 4.8V8l2.1 1.4"/>',
    download: '<path d="M8 2.8v7.7m0 0L5.2 7.7M8 10.5l2.8-2.8"/><path d="M2.8 11.8v1.4a.8.8 0 0 0 .8.8h8.8a.8.8 0 0 0 .8-.8v-1.4"/>',
    send: '<path d="M8 12.5v-9M4.8 6.5 8 3.2l3.2 3.3"/>',
    stop: '<rect x="4.5" y="4.5" width="7" height="7" rx="1.2" fill="currentColor" stroke="none"/>',
    user: '<path d="M8 7.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2z"/><path d="M3.2 13.4a4.8 4.8 0 0 1 9.6 0"/>',
    bot: '<path d="M8 2.4l1.6 4 4 1.6-4 1.6L8 13.6 6.4 9.6l-4-1.6 4-1.6L8 2.4z"/>',
    code: '<path d="m5.5 4.5-3 3.5 3 3.5M10.5 4.5l3 3.5-3 3.5M9.2 3.2 6.8 12.8"/>',
    layers: '<path d="M8 2.4 13.4 5.5 8 8.6 2.6 5.5 8 2.4z"/><path d="m2.6 8.3 5.4 3.1 5.4-3.1M2.6 10.9l5.4 3.1 5.4-3.1"/>'
  };

  function icon(name, size) {
    var inner = ICON_PATHS[name];
    if (!inner) return "";
    var s = size || 16;
    return '<svg viewBox="0 0 16 16" width="' + s + '" height="' + s + '" fill="none" stroke="currentColor" ' +
      'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + "</svg>";
  }

  RS.util = {
    escapeHtml: escapeHtml,
    formatBytes: formatBytes,
    fileExt: fileExt,
    normalizeFile: normalizeFile,
    nowTime: nowTime,
    pad2: pad2,
    debounce: debounce,
    storage: storage,
    copyText: copyText,
    icon: icon
  };
})(typeof window !== "undefined" ? window : globalThis);
