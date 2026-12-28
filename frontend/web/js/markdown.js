/* 轻量 Markdown 渲染器：先转义 HTML，再生成安全的标签，避免 XSS */
(function (global) {
  "use strict";

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function renderInline(text) {
    var codeSpans = [];
    var s = escapeHtml(text);

    s = s.replace(/`([^`\n]+)`/g, function (_, code) {
      codeSpans.push(code);
      return "\u0000CODE" + (codeSpans.length - 1) + "\u0000";
    });

    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, function (_, label, url) {
      return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + "</a>";
    });

    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");

    s = s.replace(/\u0000CODE(\d+)\u0000/g, function (_, index) {
      return "<code>" + codeSpans[Number(index)] + "</code>";
    });

    return s;
  }

  function renderMarkdown(source) {
    var lines = String(source || "").replace(/\r\n?/g, "\n").split("\n");
    var html = [];
    var paragraph = [];
    var listType = null;
    var listItems = [];
    var i = 0;

    function flushParagraph() {
      if (paragraph.length) {
        html.push("<p>" + paragraph.map(renderInline).join("<br>") + "</p>");
        paragraph = [];
      }
    }

    function flushList() {
      if (listType && listItems.length) {
        html.push(
          "<" + listType + ">" +
            listItems.map(function (item) { return "<li>" + renderInline(item) + "</li>"; }).join("") +
            "</" + listType + ">"
        );
      }
      listType = null;
      listItems = [];
    }

    function flushAll() {
      flushParagraph();
      flushList();
    }

    while (i < lines.length) {
      var line = lines[i];

      // 代码块
      if (/^\s*```/.test(line)) {
        flushAll();
        var lang = line.replace(/^\s*```/, "").trim();
        var code = [];
        i += 1;
        while (i < lines.length && !/^\s*```/.test(lines[i])) {
          code.push(lines[i]);
          i += 1;
        }
        i += 1; // 跳过结束围栏
        html.push(
          '<pre><code' + (lang ? ' class="language-' + escapeHtml(lang) + '"' : "") + ">" +
            escapeHtml(code.join("\n")) +
            "</code></pre>"
        );
        continue;
      }

      // 空行
      if (/^\s*$/.test(line)) {
        flushAll();
        i += 1;
        continue;
      }

      // 标题（限制在 h3-h6，适配聊天气泡）
      var heading = line.match(/^\s*(#{1,6})\s+(.*)$/);
      if (heading) {
        flushAll();
        var level = Math.min(heading[1].length + 2, 6);
        html.push("<h" + level + ">" + renderInline(heading[2]) + "</h" + level + ">");
        i += 1;
        continue;
      }

      // 引用
      if (/^\s*>\s?/.test(line)) {
        flushAll();
        var quote = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quote.push(lines[i].replace(/^\s*>\s?/, ""));
          i += 1;
        }
        html.push("<blockquote>" + quote.map(renderInline).join("<br>") + "</blockquote>");
        continue;
      }

      // 有序 / 无序列表
      var ul = line.match(/^\s*[-*+]\s+(.*)$/);
      var ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (ul || ol) {
        flushParagraph();
        var type = ul ? "ul" : "ol";
        if (listType && listType !== type) flushList();
        listType = type;
        listItems.push((ul || ol)[1]);
        i += 1;
        continue;
      }

      // 分割线
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
        flushAll();
        html.push("<hr>");
        i += 1;
        continue;
      }

      flushList();
      paragraph.push(line);
      i += 1;
    }

    flushAll();
    return html.join("");
  }

  global.RagMarkdown = {
    render: renderMarkdown,
    escapeHtml: escapeHtml
  };
})(typeof window !== "undefined" ? window : globalThis);
