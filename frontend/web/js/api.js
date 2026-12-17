/* HTTP API 客户端：只通过前端网关 /api/* 与后端交互 */
(function (global) {
  "use strict";

  function createHttpApi(options) {
    var base = (options && options.baseUrl) || "";

    async function request(path, opts) {
      opts = opts || {};
      var headers = Object.assign({}, opts.headers || {});
      var init = { method: opts.method || "POST", headers: headers, signal: opts.signal };

      if (opts.body !== undefined) {
        if (typeof FormData !== "undefined" && opts.body instanceof FormData) {
          init.body = opts.body;
        } else {
          headers["Content-Type"] = "application/json";
          init.body = JSON.stringify(opts.body);
        }
      }

      var res;
      try {
        res = await fetch(base + path, init);
      } catch (err) {
        if (err && err.name === "AbortError") throw err;
        throw new Error("无法连接前端网关，请确认 gateway 已启动（默认 http://127.0.0.1:9003）");
      }

      var data = null;
      try {
        data = await res.json();
      } catch (_) {
        data = null;
      }

      if (!data || typeof data !== "object") {
        var parseErr = new Error("服务端返回了无法解析的响应（HTTP " + res.status + "）");
        parseErr.status = res.status;
        throw parseErr;
      }
      if (!res.ok || data.code !== 200) {
        var bizErr = new Error(data.msg || "请求失败（HTTP " + res.status + "）");
        bizErr.status = res.status;
        bizErr.code = data.code;
        throw bizErr;
      }
      return data;
    }

    function friendlyRetrievalError(err) {
      if (err && (err.status === 404 || /HTTP 404/.test(err.message || ""))) {
        return new Error("Retrieval 接口尚未接入网关或后端：需要 GET /api/retrieval/config 与 POST /api/retrieval/run。当前可在演示模式体验完整交互。");
      }
      return err;
    }

    return {
      async health() {
        var data = await request("/api/health", { method: "GET" });
        return data.data || {};
      },

      async listKbs() {
        var data = await request("/api/kb/list", {});
        return data.data || [];
      },

      async createKb(name) {
        return request("/api/kb/create", { body: { knowledge_base_name: name } });
      },

      async clearKb(name) {
        return request("/api/kb/clear", { body: { knowledge_base_name: name } });
      },

      async deleteKb(name) {
        return request("/api/kb/delete", { body: { knowledge_base_name: name } });
      },

      async uploadFiles(kb, files) {
        var form = new FormData();
        for (var i = 0; i < files.length; i += 1) {
          form.append("files", files[i], files[i].name);
        }
        form.append("knowledge_base_name", kb);
        form.append("override", "true");
        var data = await request("/api/kb/upload", { body: form });
        return data.data || { failed_files: {} };
      },

      async listFiles(kb) {
        var data = await request("/api/kb/files?kb=" + encodeURIComponent(kb), { method: "GET" });
        return data.data || [];
      },

      async trace(params) {
        return request("/api/trace", { body: params });
      },

      async getRetrievalConfig() {
        var data;
        try {
          data = await request("/api/retrieval/config", { method: "GET" });
        } catch (err) {
          throw friendlyRetrievalError(err);
        }
        return data.data || {};
      },

      async runRetrieval(params) {
        var data;
        try {
          data = await request("/api/retrieval/run", { body: params });
        } catch (err) {
          throw friendlyRetrievalError(err);
        }
        return data.data || {};
      },

      /* 流式对话：逐次产出累计回答文本（与后端 SSE 返回的 result 字段语义一致） */
      async *chatStream(params) {
        var res;
        try {
          res = await fetch(base + "/api/chat/stream", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              query: params.query,
              knowledge_base_name: params.kb,
              history: params.history || [],
              return_docs: !!params.return_docs
            }),
            signal: params.signal
          });
        } catch (err) {
          if (err && err.name === "AbortError") throw err;
          throw new Error("无法连接前端网关，请确认 gateway 已启动");
        }

        var contentType = res.headers.get("content-type") || "";
        if (!contentType.includes("text/event-stream")) {
          var data = null;
          try {
            data = await res.json();
          } catch (_) {
            data = null;
          }
          if (data && data.msg) throw new Error(data.msg);
          throw new Error("对话请求失败（HTTP " + res.status + "）");
        }
        if (!res.body) throw new Error("当前浏览器不支持流式读取响应");

        var reader = res.body.getReader();
        var decoder = new TextDecoder("utf-8");
        var buffer = "";
        var queue = [];
        var failure = null;

        function handleEvent(rawEvent) {
          var payload = rawEvent
            .split(/\r?\n/)
            .filter(function (line) { return line.indexOf("data:") === 0; })
            .map(function (line) { return line.slice(5).replace(/^ /, ""); })
            .join("\n");
          if (!payload || payload === "[DONE]") return;
          var obj;
          try {
            obj = JSON.parse(payload);
          } catch (_) {
            return;
          }
          if (obj && typeof obj.result === "string") {
            queue.push(obj.result);
          } else if (obj && obj.msg && obj.code && obj.code !== 200) {
            failure = new Error(obj.msg);
          }
        }

        try {
          while (true) {
            var chunk = await reader.read();
            if (chunk.done) break;
            buffer += decoder.decode(chunk.value, { stream: true });

            var match;
            while ((match = buffer.match(/\r?\n\r?\n/)) !== null) {
              var raw = buffer.slice(0, match.index);
              buffer = buffer.slice(match.index + match[0].length);
              handleEvent(raw);
              if (failure) throw failure;
              while (queue.length) yield queue.shift();
            }
          }
          if (buffer.trim()) handleEvent(buffer);
          if (failure) throw failure;
          while (queue.length) yield queue.shift();
        } finally {
          try {
            reader.releaseLock();
          } catch (_) {
            /* ignore */
          }
        }
      }
    };
  }

  global.RagHttpApi = { create: createHttpApi };
})(typeof window !== "undefined" ? window : globalThis);
