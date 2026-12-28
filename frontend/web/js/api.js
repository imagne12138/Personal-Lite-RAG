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

    function friendlyEvalError(err) {
      if (err && (err.status === 404 || /HTTP 404/.test(err.message || ""))) {
        return new Error("评估服务尚未接入网关或后端：需要 GET /api/eval/runs 与评估运行器（POST /api/eval/runs）。当前可在演示模式查看示例实验，或在 Datasets 标签管理本地数据集。");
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

      async getKbDetail(kb) {
        var data = await request("/api/kb/detail?kb=" + encodeURIComponent(kb), { method: "GET" });
        return data.data || null;
      },

      async listChunks(params) {
        params = params || {};
        var query = "/api/kb/chunks?kb=" + encodeURIComponent(params.kb || "") +
          "&file=" + encodeURIComponent(params.file || "") +
          "&offset=" + encodeURIComponent(params.offset || 0) +
          "&limit=" + encodeURIComponent(params.limit || 20);
        var data = await request(query, { method: "GET" });
        return data.data || { total: 0, items: [] };
      },

      async deleteFile(kb, fileName) {
        return request("/api/kb/delete_file", {
          body: { knowledge_base_name: kb, file_name: fileName }
        });
      },

      async reindexFile(kb, fileName) {
        var data = await request("/api/kb/reindex", {
          body: { knowledge_base_name: kb, file_name: fileName }
        });
        return data.data || { failed_files: {}, succeeded_files: [] };
      },

      async getKbSync(kb) {
        var data = await request("/api/kb/sync?kb=" + encodeURIComponent(kb), { method: "GET" });
        return data.data || { files: [] };
      },

      async syncGraph(kb, fileNames) {
        var data = await request("/api/kb/sync_graph", {
          body: { knowledge_base_name: kb, file_names: fileNames || [] }
        });
        return data.data || { files: [] };
      },

      async getParserConfig() {
        var data = await request("/api/parser/config", { method: "GET" });
        return data.data || {};
      },

      async setMineruEnabled(enabled) {
        var data = await request("/api/parser/mineru", { body: { enabled: !!enabled } });
        return data.data || {};
      },

      async getKbTask(kb) {
        var data = await request("/api/kb/tasks?kb=" + encodeURIComponent(kb), { method: "GET" });
        return data.data || null;
      },

      async getKbLogs(kb, fileName) {
        var query = "/api/kb/logs?kb=" + encodeURIComponent(kb) +
          "&file=" + encodeURIComponent(fileName || "") +
          "&limit=50";
        var data = await request(query, { method: "GET" });
        return data.data || { stages: [], logs: [] };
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

      async getChatConfig() {
        var data = await request("/api/chat/config", { method: "GET" });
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

      async listRetrievalRuns(params) {
        params = params || {};
        var kb = String(params.kb || "").trim();
        var limit = params.limit != null ? Number(params.limit) : 50;
        var qs = "limit=" + encodeURIComponent(String(limit));
        if (kb) {
          qs = "kb=" + encodeURIComponent(kb) + "&" + qs;
        } else {
          qs = "kb=all&" + qs;
        }
        var data;
        try {
          data = await request("/api/retrieval/runs?" + qs, { method: "GET" });
        } catch (err) {
          throw friendlyRetrievalError(err);
        }
        return data.data || { items: [] };
      },

      async getRetrievalRun(runId) {
        var id = String(runId || "").trim();
        var data;
        try {
          data = await request("/api/retrieval/runs/" + encodeURIComponent(id), { method: "GET" });
        } catch (err) {
          throw friendlyRetrievalError(err);
        }
        return data.data || {};
      },

      async listTraces(params) {
        params = params || {};
        var parts = this._traceQueryParts(params);
        var data = await request("/api/traces?" + parts.join("&"), { method: "GET" });
        return data.data || { items: [] };
      },

      async getTrace(traceId) {
        var id = String(traceId || "").trim();
        var data = await request("/api/traces/" + encodeURIComponent(id), { method: "GET" });
        return data.data || {};
      },

      _traceQueryParts(params) {
        params = params || {};
        var parts = ["kb=all", "limit=" + encodeURIComponent(String(params.limit != null ? params.limit : 200))];
        var kb = String(params.kb || "").trim();
        if (kb && kb !== "all") {
          parts[0] = "kb=" + encodeURIComponent(kb);
        }
        if (params.source) parts.push("source=" + encodeURIComponent(String(params.source)));
        if (params.strategy && params.strategy !== "all") {
          parts.push("strategy=" + encodeURIComponent(String(params.strategy)));
        }
        if (params.status && params.status !== "all") {
          parts.push("status=" + encodeURIComponent(String(params.status)));
        }
        if (params.q) parts.push("q=" + encodeURIComponent(String(params.q)));
        if (params.range && params.range !== "all") {
          parts.push("range=" + encodeURIComponent(String(params.range)));
        }
        return parts;
      },

      async getTraceMetrics(params) {
        var parts = this._traceQueryParts(params);
        var data = await request("/api/traces/metrics?" + parts.join("&"), { method: "GET" });
        return data.data || {};
      },

      async getTraceLogs(params) {
        params = params || {};
        var parts = this._traceQueryParts({
          kb: params.kb,
          range: params.range,
          limit: params.limit
        });
        if (params.route && params.route !== "all") {
          parts.push("route=" + encodeURIComponent(String(params.route)));
        }
        var logStatus = params.logStatus != null ? params.logStatus : params.routeStatus;
        if (logStatus && logStatus !== "all") {
          parts.push("status=" + encodeURIComponent(String(logStatus)));
        }
        var data = await request("/api/traces/logs?" + parts.join("&"), { method: "GET" });
        return data.data || { items: [] };
      },

      async getTraceErrors(params) {
        var parts = this._traceQueryParts(params);
        var data = await request("/api/traces/errors?" + parts.join("&"), { method: "GET" });
        return data.data || { items: [] };
      },

      async getEvalConfig() {
        var data;
        try {
          data = await request("/api/eval/config", { method: "GET" });
        } catch (err) {
          throw friendlyEvalError(err);
        }
        return data.data || {};
      },

      async getEvalRuns(params) {
        params = params || {};
        var parts = ["limit=" + encodeURIComponent(String(params.limit != null ? params.limit : 50))];
        if (params.kb) parts.push("kb=" + encodeURIComponent(String(params.kb)));
        if (params.dataset_id) parts.push("dataset_id=" + encodeURIComponent(String(params.dataset_id)));
        if (params.include_details === false) parts.push("include_details=0");
        var data;
        try {
          data = await request("/api/eval/runs?" + parts.join("&"), { method: "GET" });
        } catch (err) {
          throw friendlyEvalError(err);
        }
        return data.data || [];
      },

      async runEval(payload) {
        var data;
        try {
          data = await request("/api/eval/runs", { method: "POST", body: payload });
        } catch (err) {
          throw friendlyEvalError(err);
        }
        if (data.code !== 200) {
          throw new Error(data.msg || "评估运行失败");
        }
        return data.data;
      },

      async deleteEvalRun(runId) {
        var id = String(runId || "");
        var data = await request("/api/eval/runs/" + encodeURIComponent(id), { method: "DELETE" });
        if (data.code !== 200) throw new Error(data.msg || "删除失败");
        return data.data;
      },

      async listEvalDatasets(params) {
        params = params || {};
        var qs = "";
        if (params.kb) qs = "?kb=" + encodeURIComponent(String(params.kb));
        var data;
        try {
          data = await request("/api/eval/datasets" + qs, { method: "GET" });
        } catch (err) {
          throw friendlyEvalError(err);
        }
        return data.data || [];
      },

      async getEvalDataset(datasetId) {
        var data;
        try {
          data = await request("/api/eval/datasets/" + encodeURIComponent(String(datasetId)), { method: "GET" });
        } catch (err) {
          throw friendlyEvalError(err);
        }
        if (data.code !== 200) throw new Error(data.msg || "读取数据集失败");
        return data.data;
      },

      async createEvalDataset(payload) {
        var data;
        try {
          data = await request("/api/eval/datasets", { method: "POST", body: payload });
        } catch (err) {
          throw friendlyEvalError(err);
        }
        if (data.code !== 200) throw new Error(data.msg || "创建数据集失败");
        return data.data;
      },

      async updateEvalDataset(datasetId, payload) {
        var data;
        try {
          data = await request(
            "/api/eval/datasets/" + encodeURIComponent(String(datasetId)),
            { method: "PUT", body: payload }
          );
        } catch (err) {
          throw friendlyEvalError(err);
        }
        if (data.code !== 200) throw new Error(data.msg || "更新数据集失败");
        return data.data;
      },

      async deleteEvalDataset(datasetId) {
        var data;
        try {
          data = await request(
            "/api/eval/datasets/" + encodeURIComponent(String(datasetId)),
            { method: "DELETE" }
          );
        } catch (err) {
          throw friendlyEvalError(err);
        }
        if (data.code !== 200) throw new Error(data.msg || "删除数据集失败");
        return data.data;
      },

      async appendEvalDatasetItems(datasetId, items) {
        var data;
        try {
          data = await request(
            "/api/eval/datasets/" + encodeURIComponent(String(datasetId)) + "/items",
            { method: "POST", body: { items: items } }
          );
        } catch (err) {
          throw friendlyEvalError(err);
        }
        if (data.code !== 200) throw new Error(data.msg || "追加条目失败");
        return data.data;
      },

      async replaceEvalDatasetItems(datasetId, items) {
        var data;
        try {
          data = await request(
            "/api/eval/datasets/" + encodeURIComponent(String(datasetId)) + "/items",
            { method: "PUT", body: { items: items } }
          );
        } catch (err) {
          throw friendlyEvalError(err);
        }
        if (data.code !== 200) throw new Error(data.msg || "保存条目失败");
        return data.data;
      },

      async addEvalFromTrace(payload) {
        var data;
        try {
          data = await request("/api/eval/datasets/items/from-trace", { method: "POST", body: payload });
        } catch (err) {
          throw friendlyEvalError(err);
        }
        if (data.code !== 200) throw new Error(data.msg || "导入 Trace 失败");
        return data.data;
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
              topk: params.top_k != null ? Number(params.top_k) : (params.topk != null ? Number(params.topk) : 10),
              top_k: params.top_k != null ? Number(params.top_k) : (params.topk != null ? Number(params.topk) : 10),
              score_threshold: params.score_threshold != null ? Number(params.score_threshold) : 0,
              return_docs: !!params.return_docs,
              return_debug: !!params.return_debug,
              persist_trace: params.persist_trace !== false,
              strategy: params.strategy || "auto",
              rerank: params.rerank !== false,
              rerank_top_n: params.rerank_top_n != null ? Number(params.rerank_top_n) : 5,
              rrf_k: params.rrf_k != null ? Number(params.rrf_k) : 60,
              multi_query: params.multi_query !== false,
              route_query_by_file: !!params.route_query_by_file,
              probe_routes: !!params.probe_routes,
              routes: params.routes || null,
              weights: params.weights || null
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
        var onDocs = typeof params.onDocs === "function" ? params.onDocs : null;
        var onDebug = typeof params.onDebug === "function" ? params.onDebug : null;
        var onTraceId = typeof params.onTraceId === "function" ? params.onTraceId : null;
        var docsDelivered = false;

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
          if (obj && Array.isArray(obj.docs) && onDocs && !docsDelivered) {
            docsDelivered = true;
            try { onDocs(obj.docs, obj.score_note); } catch (_) { /* ignore callback error */ }
          }
          if (obj && obj.debug && onDebug) {
            try { onDebug(obj.debug); } catch (_) { /* ignore callback error */ }
          }
          if (obj && obj.trace_id && onTraceId) {
            try { onTraceId(obj.trace_id); } catch (_) { /* ignore callback error */ }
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
