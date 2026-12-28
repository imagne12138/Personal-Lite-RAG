/* RAG Studio · 基础 UI 组件：Toast / Dialog / Confirm / Popover Menu / Badge / Empty */
(function (global) {
  "use strict";

  var RS = global.RagStudio = global.RagStudio || {};
  var util = RS.util;
  var esc = util.escapeHtml;
  var icon = util.icon;

  var dialogSeq = 0;

  function toast(message, tone) {
    var wrap = document.getElementById("toastWrap");
    if (!wrap) return;
    var el = document.createElement("div");
    el.className = "toast" + (tone ? " " + tone : "");
    el.setAttribute("role", tone === "err" ? "alert" : "status");
    el.textContent = String(message == null ? "" : message);
    wrap.appendChild(el);
    setTimeout(function () {
      el.classList.add("toast-out");
      setTimeout(function () { el.remove(); }, 220);
    }, 3600);
  }

  function badge(tone, text, opts) {
    opts = opts || {};
    var titleAttr = opts.title ? ' title="' + esc(opts.title) + '"' : "";
    var lead = opts.icon
      ? icon(opts.icon, 11)
      : (opts.dot === false ? "" : '<span class="dot"></span>');
    return '<span class="badge-status ' + esc(tone || "muted") + '"' + titleAttr + ">" +
      lead + "<span>" + esc(text) + "</span></span>";
  }

  function emptyState(opts) {
    opts = opts || {};
    var actions = opts.actionsHtml ? '<div class="e-actions">' + opts.actionsHtml + "</div>" : "";
    return '<div class="empty' + (opts.small ? " sm" : "") + '">' +
      (opts.icon ? '<div class="e-icon" aria-hidden="true">' + icon(opts.icon, 18) + "</div>" : "") +
      (opts.title ? '<div class="e-title">' + esc(opts.title) + "</div>" : "") +
      (opts.desc ? '<p class="e-desc">' + esc(opts.desc) + "</p>" : "") +
      actions + "</div>";
  }

  function spinnerHtml() {
    return '<span class="spinner" aria-hidden="true"></span>';
  }

  /* ------------------------------------------------------------------------
     通用对话框
     opts: { title, sub, body(Node|string), actions:[{label, tone, id, disabled, onClick(close, btn)}],
             size: "sm"|"lg", dismissible, beforeClose, onMount(bodyEl, close, api), onClose, initialFocus }
     ------------------------------------------------------------------------ */
  function openDialog(opts) {
    opts = opts || {};
    var root = document.getElementById("modalRoot");
    if (!root) return null;
    var lastFocus = document.activeElement;
    var closed = false;
    var titleId = "rs-dialog-title-" + (++dialogSeq);

    var backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    var modal = document.createElement("div");
    modal.className = "modal" + (opts.size === "sm" ? " modal-sm" : opts.size === "lg" ? " modal-lg" : "") +
      (opts.className ? " " + opts.className : "");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", titleId);

    var head = document.createElement("div");
    head.className = "modal-head";
    var headMain = document.createElement("div");
    headMain.className = "mh-main";
    var titleEl = document.createElement("h2");
    titleEl.className = "modal-title";
    titleEl.id = titleId;
    titleEl.textContent = opts.title || "";
    headMain.appendChild(titleEl);
    if (opts.sub) {
      var subEl = document.createElement("p");
      subEl.className = "modal-sub";
      subEl.textContent = opts.sub;
      headMain.appendChild(subEl);
    }
    head.appendChild(headMain);
    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "icon-btn modal-close";
    closeBtn.setAttribute("aria-label", "关闭对话框");
    closeBtn.innerHTML = icon("close");
    closeBtn.addEventListener("click", function () { close("close"); });
    head.appendChild(closeBtn);
    modal.appendChild(head);

    var bodyEl = document.createElement("div");
    bodyEl.className = "modal-body";
    if (opts.body instanceof Node) {
      bodyEl.appendChild(opts.body);
    } else if (typeof opts.body === "string") {
      bodyEl.innerHTML = opts.body;
    }
    modal.appendChild(bodyEl);

    var actionEls = {};
    var actionsWrap = null;
    if (opts.actions && opts.actions.length) {
      actionsWrap = document.createElement("div");
      actionsWrap.className = "modal-actions";
      opts.actions.forEach(function (action) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn" +
          (action.tone === "primary" ? " btn-primary" : action.tone === "danger" ? " btn-danger" : "") +
          (action.className ? " " + action.className : "");
        if (action.id) {
          btn.id = action.id;
          actionEls[action.id] = btn;
        }
        btn.textContent = action.label || "";
        if (action.disabled) btn.disabled = true;
        btn.addEventListener("click", function () {
          if (btn.disabled) return;
          var result;
          try {
            result = action.onClick ? action.onClick(close, btn) : undefined;
          } catch (err) {
            toast((err && err.message) || "操作失败", "err");
            return;
          }
          if (result === false) return;
          if (result && typeof result.then === "function") {
            var originalText = btn.textContent;
            btn.disabled = true;
            Promise.resolve(result).then(function (value) {
              btn.disabled = false;
              btn.textContent = originalText;
              if (value !== false) close("action");
            }, function (err) {
              btn.disabled = false;
              btn.textContent = originalText;
              toast((err && err.message) || "操作失败", "err");
            });
          } else {
            close("action");
          }
        });
        actionEls[action.label] = btn;
        actionsWrap.appendChild(btn);
      });
      modal.appendChild(actionsWrap);
    }

    function canClose() {
      if (typeof opts.beforeClose === "function") {
        try {
          return opts.beforeClose() !== false;
        } catch (_) {
          return true;
        }
      }
      return true;
    }

    function focusables() {
      return Array.prototype.slice.call(
        modal.querySelectorAll('button:not([disabled]), input:not([disabled]):not([hidden]):not([type="file"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
      ).filter(function (el) { return !el.hidden; });
    }

    function onKeydown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        close("escape");
        return;
      }
      if (event.key === "Tab") {
        var items = focusables();
        if (!items.length) return;
        var first = items[0];
        var last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }

    function close(reason) {
      if (closed) return;
      if (reason !== "action" && opts.dismissible === false) return;
      if (!canClose()) return;
      closed = true;
      document.removeEventListener("keydown", onKeydown, true);
      backdrop.remove();
      if (typeof opts.onClose === "function") {
        try { opts.onClose(reason); } catch (_) { /* ignore */ }
      }
      if (lastFocus && typeof lastFocus.focus === "function") {
        try { lastFocus.focus(); } catch (_) { /* ignore */ }
      }
    }

    backdrop.appendChild(modal);
    backdrop.addEventListener("mousedown", function (event) {
      if (event.target === backdrop) close("backdrop");
    });

    root.appendChild(backdrop);
    document.addEventListener("keydown", onKeydown, true);

    var api = {
      close: close,
      el: modal,
      bodyEl: bodyEl,
      getButton: function (idOrLabel) {
        if (idOrLabel == null) return null;
        if (actionEls[idOrLabel]) return actionEls[idOrLabel];
        if (actionsWrap) {
          var btns = actionsWrap.querySelectorAll("button");
          for (var i = 0; i < btns.length; i += 1) {
            if (btns[i].id === idOrLabel || btns[i].textContent === idOrLabel) return btns[i];
          }
        }
        return null;
      },
      setActionsDisabled: function (disabled) {
        if (!actionsWrap) return;
        Array.prototype.forEach.call(actionsWrap.querySelectorAll("button"), function (btn) {
          if (disabled) {
            btn.dataset.wasDisabled = btn.disabled ? "1" : "0";
            btn.disabled = true;
          } else if (btn.dataset.wasDisabled !== "1") {
            btn.disabled = false;
          }
        });
      }
    };

    if (typeof opts.onMount === "function") {
      try { opts.onMount(bodyEl, close, api); } catch (err) {
        if (global.console) console.error("[RAG Studio] dialog onMount error", err);
      }
    }

    // 初始焦点
    var focusTarget = null;
    if (typeof opts.initialFocus === "function") {
      try { focusTarget = opts.initialFocus(modal); } catch (_) { focusTarget = null; }
    } else if (typeof opts.initialFocus === "string") {
      focusTarget = modal.querySelector(opts.initialFocus);
    }
    if (!focusTarget) {
      // 默认落在第一个输入框；确认类弹窗聚焦第一个按钮（取消），避免误触危险操作
      focusTarget = modal.querySelector('input:not([disabled]):not([hidden]):not([type="file"]), select:not([disabled]), textarea:not([disabled])') ||
        modal.querySelector(".modal-actions .btn") ||
        modal.querySelector(".modal-close");
    }
    if (focusTarget && typeof focusTarget.focus === "function") {
      setTimeout(function () {
        try { focusTarget.focus(); } catch (_) { /* ignore */ }
      }, 0);
    }

    return api;
  }

  function confirm(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var settled = false;
      function finish(value) {
        if (settled) return;
        settled = true;
        resolve(value);
      }

      var body = document.createElement("div");
      var p = document.createElement("p");
      p.style.margin = "0";
      p.style.color = "var(--text-secondary)";
      p.textContent = opts.message || opts.body || "";
      body.appendChild(p);

      openDialog({
        title: opts.title || "确认操作",
        size: "sm",
        body: body,
        actions: [
          {
            label: opts.cancelLabel || "取消",
            id: "confirm-cancel",
            onClick: function (close) {
              finish(false);
              close("cancel");
              return false;
            }
          },
          {
            label: opts.confirmLabel || "确认",
            tone: opts.danger ? "danger" : "primary",
            id: "confirm-ok",
            onClick: function () {
              finish(true);
              return true;
            }
          }
        ],
        onClose: function () {
          finish(false);
        }
      });
    });
  }

  /* ------------------------------------------------------------------------
     Popover 操作菜单
     items: [{label, icon, hint, disabled, danger, onClick} | {type:"separator"}]
     ------------------------------------------------------------------------ */
  var activeMenu = null;

  function closeMenu() {
    if (activeMenu) {
      activeMenu.destroy();
      activeMenu = null;
    }
  }

  function openMenu(anchor, items) {
    closeMenu();
    var root = document.getElementById("popoverRoot");
    if (!root || !anchor) return null;

    var panel = document.createElement("div");
    panel.className = "menu-panel";
    panel.setAttribute("role", "menu");

    function destroy() {
      document.removeEventListener("mousedown", onDocDown, true);
      document.removeEventListener("keydown", onDocKey, true);
      global.removeEventListener("resize", destroy);
      global.removeEventListener("scroll", destroy, true);
      if (panel.parentNode) panel.parentNode.removeChild(panel);
    }

    function onDocDown(event) {
      if (!panel.contains(event.target) && event.target !== anchor && !anchor.contains(event.target)) {
        closeMenu();
      }
    }

    function onDocKey(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeMenu();
        anchor.focus();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        var enabled = Array.prototype.slice.call(panel.querySelectorAll(".menu-item:not([disabled])"));
        if (!enabled.length) return;
        var idx = enabled.indexOf(document.activeElement);
        var next = event.key === "ArrowDown"
          ? (idx + 1) % enabled.length
          : (idx <= 0 ? enabled.length - 1 : idx - 1);
        enabled[next].focus();
      }
    }

    (items || []).forEach(function (item) {
      if (!item) return;
      if (item.type === "separator") {
        var sep = document.createElement("div");
        sep.className = "menu-sep";
        sep.setAttribute("role", "separator");
        panel.appendChild(sep);
        return;
      }
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "menu-item" + (item.danger ? " danger" : "");
      btn.setAttribute("role", "menuitem");
      if (item.disabled) {
        btn.disabled = true;
        if (item.hint) btn.title = item.hint;
      }
      btn.innerHTML = (item.icon ? icon(item.icon, 14) : "") +
        "<span>" + esc(item.label) + "</span>" +
        (item.hint ? '<span class="mi-hint">' + esc(item.hint) + "</span>" : "");
      btn.addEventListener("click", function () {
        if (btn.disabled) return;
        closeMenu();
        if (typeof item.onClick === "function") item.onClick();
      });
      panel.appendChild(btn);
    });

    root.appendChild(panel);

    var rect = anchor.getBoundingClientRect();
    var panelRect = panel.getBoundingClientRect();
    var left = rect.right - panelRect.width;
    if (left < 8) left = Math.min(rect.left, global.innerWidth - panelRect.width - 8);
    left = Math.max(8, left);
    var top = rect.bottom + 4;
    if (top + panelRect.height > global.innerHeight - 8) {
      top = Math.max(8, rect.top - panelRect.height - 4);
    }
    panel.style.left = Math.round(left) + "px";
    panel.style.top = Math.round(top) + "px";

    document.addEventListener("mousedown", onDocDown, true);
    document.addEventListener("keydown", onDocKey, true);
    global.addEventListener("resize", destroy);
    global.addEventListener("scroll", destroy, true);

    activeMenu = { destroy: destroy };
    var first = panel.querySelector(".menu-item:not([disabled])");
    if (first) first.focus();

    return { close: closeMenu };
  }

  function copyWithToast(text, message) {
    return util.copyText(text).then(function (ok) {
      toast(ok ? (message || "已复制到剪贴板") : "复制失败，请手动选择文本", ok ? "ok" : "err");
      return ok;
    });
  }

  RS.ui = {
    toast: toast,
    badge: badge,
    emptyState: emptyState,
    spinnerHtml: spinnerHtml,
    openDialog: openDialog,
    confirm: confirm,
    openMenu: openMenu,
    closeMenu: closeMenu,
    copyWithToast: copyWithToast
  };
})(typeof window !== "undefined" ? window : globalThis);
