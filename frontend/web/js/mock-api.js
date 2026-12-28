/* 演示模式 Mock API：不依赖后端即可体验完整界面与交互（直接打开 index.html 或 ?demo=1） */
(function (global) {
  "use strict";

  var DEMO_KB = "university_student_innovation";

  function createMockApi() {
    var store = {
      // 与后端 DB 一致：按创建顺序存放，前端展示时倒序（新知识库在前）
      kbs: [
        {
          name: "new",
          created_at: "2026-03-01 08:00:00",
          files: []
        },
        {
          name: "kaggle",
          created_at: "2026-01-30 09:00:00",
          files: [
            { file_name: "Discussions on Kaggle.txt", file_ext: ".txt", file_size: 18432, docs_count: 3, create_time: "2026-01-30 09:10:00" },
            { file_name: "自然语言处理实战-配套资源说明.txt", file_ext: ".txt", file_size: 9216, docs_count: 2, create_time: "2026-01-30 09:12:00" }
          ]
        },
        {
          name: "university_student_innovation",
          created_at: "2026-02-13 14:30:00",
          files: [
            { file_name: "大学生创新创业三年行动计划.pdf", file_ext: ".pdf", file_size: 271472, docs_count: 14, create_time: "2026-02-13 14:33:56" },
            { file_name: "RAG的五种切分策略.pdf", file_ext: ".pdf", file_size: 2632906, docs_count: 8, create_time: "2026-02-13 14:35:00" },
            { file_name: "book.pdf", file_ext: ".pdf", file_size: 299285, docs_count: 11, create_time: "2026-03-22 10:35:53" }
          ]
        }
      ]
    };

    function abortError() {
      var err = new Error("已停止生成");
      err.name = "AbortError";
      return err;
    }

    function delay(ms, signal) {
      return new Promise(function (resolve, reject) {
        if (signal && signal.aborted) {
          reject(abortError());
          return;
        }
        var timer = setTimeout(function () {
          cleanup();
          resolve();
        }, ms);
        function onAbort() {
          clearTimeout(timer);
          cleanup();
          reject(abortError());
        }
        function cleanup() {
          if (signal) signal.removeEventListener("abort", onAbort);
        }
        if (signal) signal.addEventListener("abort", onAbort);
      });
    }

    function findKb(name) {
      for (var i = 0; i < store.kbs.length; i += 1) {
        if (store.kbs[i].name === name) return store.kbs[i];
      }
      return null;
    }

    /* 与服务端 hashlib.md5(filename.encode("utf-8")) 一致 */
    function filenameMd5(value) {
      function add32(a, b) { return (a + b) & 0xffffffff; }
      function cmn(q, a, b, x, s, t) {
        a = add32(add32(a, q), add32(x, t));
        return add32((a << s) | (a >>> (32 - s)), b);
      }
      function ff(a, b, c, d, x, s, t) { return cmn((b & c) | (~b & d), a, b, x, s, t); }
      function gg(a, b, c, d, x, s, t) { return cmn((b & d) | (c & ~d), a, b, x, s, t); }
      function hh(a, b, c, d, x, s, t) { return cmn(b ^ c ^ d, a, b, x, s, t); }
      function ii(a, b, c, d, x, s, t) { return cmn(c ^ (b | ~d), a, b, x, s, t); }
      function cycle(x, k) {
        var a = x[0], b = x[1], c = x[2], d = x[3];
        a = ff(a, b, c, d, k[0], 7, -680876936); d = ff(d, a, b, c, k[1], 12, -389564586);
        c = ff(c, d, a, b, k[2], 17, 606105819); b = ff(b, c, d, a, k[3], 22, -1044525330);
        a = ff(a, b, c, d, k[4], 7, -176418897); d = ff(d, a, b, c, k[5], 12, 1200080426);
        c = ff(c, d, a, b, k[6], 17, -1473231341); b = ff(b, c, d, a, k[7], 22, -45705983);
        a = ff(a, b, c, d, k[8], 7, 1770035416); d = ff(d, a, b, c, k[9], 12, -1958414417);
        c = ff(c, d, a, b, k[10], 17, -42063); b = ff(b, c, d, a, k[11], 22, -1990404162);
        a = ff(a, b, c, d, k[12], 7, 1804603682); d = ff(d, a, b, c, k[13], 12, -40341101);
        c = ff(c, d, a, b, k[14], 17, -1502002290); b = ff(b, c, d, a, k[15], 22, 1236535329);
        a = gg(a, b, c, d, k[1], 5, -165796510); d = gg(d, a, b, c, k[6], 9, -1069501632);
        c = gg(c, d, a, b, k[11], 14, 643717713); b = gg(b, c, d, a, k[0], 20, -373897302);
        a = gg(a, b, c, d, k[5], 5, -701558691); d = gg(d, a, b, c, k[10], 9, 38016083);
        c = gg(c, d, a, b, k[15], 14, -660478335); b = gg(b, c, d, a, k[4], 20, -405537848);
        a = gg(a, b, c, d, k[9], 5, 568446438); d = gg(d, a, b, c, k[14], 9, -1019803690);
        c = gg(c, d, a, b, k[3], 14, -187363961); b = gg(b, c, d, a, k[8], 20, 1163531501);
        a = gg(a, b, c, d, k[13], 5, -1444681467); d = gg(d, a, b, c, k[2], 9, -51403784);
        c = gg(c, d, a, b, k[7], 14, 1735328473); b = gg(b, c, d, a, k[12], 20, -1926607734);
        a = hh(a, b, c, d, k[5], 4, -378558); d = hh(d, a, b, c, k[8], 11, -2022574463);
        c = hh(c, d, a, b, k[11], 16, 1839030562); b = hh(b, c, d, a, k[14], 23, -35309556);
        a = hh(a, b, c, d, k[1], 4, -1530992060); d = hh(d, a, b, c, k[4], 11, 1272893353);
        c = hh(c, d, a, b, k[7], 16, -155497632); b = hh(b, c, d, a, k[10], 23, -1094730640);
        a = hh(a, b, c, d, k[13], 4, 681279174); d = hh(d, a, b, c, k[0], 11, -358537222);
        c = hh(c, d, a, b, k[3], 16, -722521979); b = hh(b, c, d, a, k[6], 23, 76029189);
        a = hh(a, b, c, d, k[9], 4, -640364487); d = hh(d, a, b, c, k[12], 11, -421815835);
        c = hh(c, d, a, b, k[15], 16, 530742520); b = hh(b, c, d, a, k[2], 23, -995338651);
        a = ii(a, b, c, d, k[0], 6, -198630844); d = ii(d, a, b, c, k[7], 10, 1126891415);
        c = ii(c, d, a, b, k[14], 15, -1416354905); b = ii(b, c, d, a, k[5], 21, -57434055);
        a = ii(a, b, c, d, k[12], 6, 1700485571); d = ii(d, a, b, c, k[3], 10, -1894986606);
        c = ii(c, d, a, b, k[10], 15, -1051523); b = ii(b, c, d, a, k[1], 21, -2054922799);
        a = ii(a, b, c, d, k[8], 6, 1873313359); d = ii(d, a, b, c, k[15], 10, -30611744);
        c = ii(c, d, a, b, k[6], 15, -1560198380); b = ii(b, c, d, a, k[13], 21, 1309151649);
        a = ii(a, b, c, d, k[4], 6, -145523070); d = ii(d, a, b, c, k[11], 10, -1120210379);
        c = ii(c, d, a, b, k[2], 15, 718787259); b = ii(b, c, d, a, k[9], 21, -343485551);
        x[0] = add32(a, x[0]); x[1] = add32(b, x[1]); x[2] = add32(c, x[2]); x[3] = add32(d, x[3]);
      }
      var text = unescape(encodeURIComponent(String(value || "")));
      var n = text.length;
      var state = [1732584193, -271733879, -1732584194, 271733878];
      var i;
      for (i = 64; i <= n; i += 64) cycle(state, block(text.substring(i - 64, i)));
      text = text.substring(i - 64);
      var tail = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      for (i = 0; i < text.length; i += 1) tail[i >> 2] |= text.charCodeAt(i) << ((i % 4) << 3);
      tail[i >> 2] |= 0x80 << ((i % 4) << 3);
      if (i > 55) { cycle(state, tail); tail = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; }
      tail[14] = n * 8;
      cycle(state, tail);
      function block(s) {
        var words = [];
        for (var j = 0; j < 64; j += 4) {
          words[j >> 2] = s.charCodeAt(j) + (s.charCodeAt(j + 1) << 8) + (s.charCodeAt(j + 2) << 16) + (s.charCodeAt(j + 3) << 24);
        }
        return words;
      }
      function hex(num) {
        var out = "";
        for (var j = 0; j < 4; j += 1) out += ("0" + ((num >> (j * 8)) & 255).toString(16)).slice(-2);
        return out;
      }
      return hex(state[0]) + hex(state[1]) + hex(state[2]) + hex(state[3]);
    }

    var parserState = { mineru_enabled: false, mineru_configured: true, model_version: "vlm", language: "ch" };

    function loaderFor(fileName) {
      var match = /\.([^.]+)$/.exec(fileName || "");
      var ext = match ? match[1].toLowerCase() : "";
      if (parserState.mineru_enabled && (ext === "pdf" || ext === "doc" || ext === "docx")) return "MinerULoader";
      if (ext === "pdf") return "CustomizedOcrPdfLoader";
      if (ext === "doc" || ext === "docx") return "CustomizedOcrDocLoader";
      return "UnstructuredFileLoader";
    }

    function decorateFile(item) {
      var copy = Object.assign({}, item);
      if (!copy.document_loader) copy.document_loader = loaderFor(copy.file_name);
      if (!copy.text_splitter) copy.text_splitter = "ChineseRecursiveTextSplitter";
      if (copy.file_version === null || copy.file_version === undefined) copy.file_version = 1;
      if (copy.file_mtime === null || copy.file_mtime === undefined) copy.file_mtime = 0;
      if (!copy.source) copy.source = filenameMd5(copy.file_name || "");
      if (!copy.graphrag_status) copy.graphrag_status = "synced";
      if (copy.graphrag_error === undefined) copy.graphrag_error = "";
      if (!copy.graphrag_synced_at) copy.graphrag_synced_at = copy.create_time || "";
      return copy;
    }

    var ANSWERS = [
      {
        pattern: /切分|chunk|分割/i,
        text: [
          "根据知识库中的《RAG的五种切分策略.pdf》，常见的文本切分策略包括：",
          "",
          "1. **固定长度切分**：按字符或 token 数量切分，实现简单，但容易切断语义。",
          "2. **递归字符切分**：按段落、句子、词语逐级回退切分，尽量保持语义完整。",
          "3. **语义切分**：根据嵌入向量的相似度变化寻找切分点。",
          "4. **文档结构切分**：利用标题、章节等结构信息进行切分。",
          "5. **父子 / 多向量切分**：用小块做检索、大块做生成，或为每个块生成摘要用于召回。",
          "",
          "> 实践建议：中文场景下常用 `ChineseRecursiveTextSplitter`，并配合适当的 `chunk_overlap`。",
          "",
          "```python",
          "splitter = ChineseRecursiveTextSplitter(",
          "    chunk_size=500,",
          "    chunk_overlap=50,",
          ")",
          "```",
          "",
          "> 提示：这是演示模式下的模拟回答，接入真实后端后将基于检索结果生成。"
        ].join("\n")
      },
      {
        pattern: /创新创业|三年行动|行动计划/i,
        text: [
          "根据知识库中的《大学生创新创业三年行动计划.pdf》，其主要内容可以概括为：",
          "",
          "### 总体目标",
          "通过三年时间完善大学生创新创业教育体系，提升学生的创新精神、创业意识和实践能力。",
          "",
          "### 重点任务",
          "- **课程建设**：将创新创业教育融入人才培养全过程",
          "- **平台建设**：建设实践基地与孵化平台，提供项目孵化支持",
          "- **师资建设**：加强专兼结合的创新创业导师队伍",
          "- **成果转化**：鼓励优秀项目参加各类创新创业竞赛并推动落地",
          "",
          "### 保障措施",
          "明确责任分工、加大经费投入、健全考核评价机制。",
          "",
          "> 提示：这是演示模式下的模拟回答，接入真实后端后将基于检索结果生成。"
        ].join("\n")
      },
      {
        pattern: /graphrag|知识图谱|图谱/i,
        text: [
          "关于 **GraphRAG**：",
          "",
          "- GraphRAG 在传统向量检索的基础上引入**知识图谱**，抽取实体与关系并构建图结构。",
          "- 检索时既能做局部实体检索，也能做全局社区摘要，适合回答跨文档、总结类问题。",
          "- 与普通 RAG 的区别：普通 RAG 依赖相似度召回文本块，GraphRAG 多了图结构上的关联与聚合能力。",
          "",
          "本项目在向量检索之外接入了图检索器（NebulaGraph / GraphRAG 重排器），最终由重排序器统一融合结果。",
          "",
          "> 提示：这是演示模式下的模拟回答，接入真实后端后将基于检索结果生成。"
        ].join("\n")
      }
    ];

    function pickAnswer(query, kbName) {
      for (var i = 0; i < ANSWERS.length; i += 1) {
        if (ANSWERS[i].pattern.test(query)) return ANSWERS[i].text;
      }
      var kb = findKb(kbName);
      var fileCount = kb ? kb.files.length : 0;
      return [
        "关于你的问题：**" + query + "**",
        "",
        "以下是演示模式下的模拟回答：",
        "",
        "- 当前知识库 `" + kbName + "` 中共有 " + fileCount + " 个文档。",
        "- 真实模式下，系统会先从知识库检索相关片段，再交给大模型生成回答。",
        "- 本回答不包含真实检索内容，仅用于展示界面与流式输出效果。",
        "",
        "> 提示：启动 gateway 并连接后端 api server 后即可获得真实回答。"
      ].join("\n");
    }

    function enrichChatDoc(doc, rank) {
      var sim = doc.similarity_score == null ? 0.86 - rank * 0.04 : doc.similarity_score;
      var rerank = doc.rerank_score == null ? Number((sim * 2.1 - rank * 0.2).toFixed(2)) : doc.rerank_score;
      return {
        filename: doc.filename,
        context: doc.context,
        chunk_id: doc.chunk_id || "demo-chunk-" + rank,
        similarity_score: Number(Number(sim).toFixed(2)),
        rerank_score: Number(Number(rerank).toFixed(2)),
        score_type: "cross_encoder_logit",
        rank: rank
      };
    }

    function pickChatDocs(query, kbName) {
      var kb = findKb(kbName);
      var files = kb && kb.files ? kb.files.map(function (f) { return f.file_name; }) : [];
      var base;
      if (/切分|chunk|分割/i.test(query)) {
        base = [
          { filename: "RAG的五种切分策略.pdf", context: "常见的五种文本切分策略包括固定长度切分、递归字符切分、语义切分、文档结构切分以及父子/多向量切分。", similarity_score: 0.94 },
          { filename: "RAG的五种切分策略.pdf", context: "固定长度切分按字符或 token 数量切分，实现简单，但容易切断语义；递归字符切分按段落、句子、词语逐级回退切分，尽量保持语义完整。", similarity_score: 0.91 },
          { filename: "RAG的五种切分策略.pdf", context: "中文场景下常用 ChineseRecursiveTextSplitter，并配合适当的 chunk_overlap 减少切分边界的信息损失。", similarity_score: 0.87 }
        ];
      } else if (/创新创业|三年行动|行动计划/i.test(query)) {
        base = [
          { filename: "大学生创新创业三年行动计划.pdf", context: "通过三年时间完善大学生创新创业教育体系，提升学生的创新精神、创业意识和实践能力。", similarity_score: 0.93 },
          { filename: "大学生创新创业三年行动计划.pdf", context: "重点任务包括课程建设、平台建设、师资建设与成果转化，并明确责任分工、加大经费投入、健全考核评价机制。", similarity_score: 0.9 },
          { filename: "大学生创新创业三年行动计划.pdf", context: "鼓励优秀项目参加各类创新创业竞赛并推动落地转化。", similarity_score: 0.84 }
        ];
      } else if (/graphrag|知识图谱|图谱/i.test(query)) {
        base = [
          { filename: files[0] || "知识库文档.pdf", context: "GraphRAG 在传统向量检索的基础上引入知识图谱，抽取实体与关系并构建图结构。", similarity_score: 0.92 },
          { filename: files[0] || "知识库文档.pdf", context: "检索时既能做局部实体检索，也能做全局社区摘要，适合回答跨文档、总结类问题。", similarity_score: 0.88 },
          { filename: files[1] || files[0] || "知识库文档.pdf", context: "普通 RAG 依赖相似度召回文本块，GraphRAG 多了图结构上的关联与聚合能力。", similarity_score: 0.83 }
        ];
      } else {
        base = [
          { filename: files[0] || "知识库文档", context: "（演示模式检索片段）当前知识库 " + kbName + " 的示例上下文片段，用于展示来源引用与上下文面板。", similarity_score: 0.88 },
          { filename: files[1] || files[0] || "知识库文档", context: "（演示模式检索片段）真实模式下，这里会展示检索链路返回的 top-k 文档片段与双分数。", similarity_score: 0.82 }
        ];
      }
      return base.map(function (doc, idx) { return enrichChatDoc(doc, idx + 1); });
    }

    function pickChatDebug(query, kbName, docs, params) {
      var ctx = docs.map(function (d) { return d.context; }).join("\n");
      return {
        query: query,
        knowledge_base: kbName,
        topk: Math.max(1, Math.min(50, Number(params.top_k != null ? params.top_k : params.topk) || 10)),
        strategy: params.strategy || "auto",
        score_threshold: Number(params.score_threshold) || 0,
        timings_ms: { retrieval: 180, generate: 640, total: 820 },
        retrieval: {
          expanded_queries: ["（演示）" + query + " 的改写问句"],
          route_notes: "演示模式：模拟 Retrieval Lab 分路检索 debug。",
          doc_count: docs.length
        },
        prompt: {
          rag_template_id: "rag",
          augmented_user_content: "（演示）已知信息：\n" + ctx + "\n\n问题：" + query,
          message_count: (params.history || []).length + 1
        },
        generate: {
          stream: true,
          usage: { prompt_tokens: 420, completion_tokens: 186, total_tokens: 606 }
        }
      };
    }

    /* ====================== Retrieval Lab 模拟数据与算法 ====================== */
    var RETRIEVAL_ROUTES = ["vector", "bm25", "graphrag", "nebula"];
    var RETRIEVAL_LABELS = { vector: "Vector", bm25: "BM25", graphrag: "GraphRAG", nebula: "NebulaGraph" };
    var AUTO_ROUTES = ["vector"];
    var VECTOR_POOL = [
      { id: "v-01", file: "attention.pdf", page: 12, ip: 0.94, rerank: 4.21, content: "Bahdanau Attention 首先计算 Query 与每个 Encoder Hidden State 的匹配分数，再通过 Softmax 归一化为注意力权重，最后对 Value 加权求和得到上下文向量。" },
      { id: "v-02", file: "attention.pdf", page: 13, ip: 0.91, rerank: 3.87, content: "注意力分数 e_ij = a(s_{i-1}, h_j) 由一个前馈神经网络学习得到，其中 a(·) 是加性注意力打分函数，这是 Bahdanau 注意力区别于 Luong 乘性注意力的关键。" },
      { id: "v-03", file: "attention.pdf", page: 13, ip: 0.87, rerank: 2.94, content: "Attention Score 经 Softmax 转换为权重 α_ij = exp(e_ij) / Σ_k exp(e_ik)，权重越大表示解码第 i 步时对第 j 个编码器状态的关注越强。" },
      { id: "v-04", file: "attention.pdf", page: 14, ip: 0.82, rerank: 1.42, content: "解码器在每一步根据上一隐藏状态与上下文向量计算新的隐藏状态，并预测当前输出词的概率分布。" },
      { id: "v-05", file: "深度学习讲义.pdf", page: 8, ip: 0.79, rerank: 0.86, content: "Bahdanau Attention 解决了固定长度上下文向量在长句子上信息瓶颈的问题，使模型能够动态对齐源语言与目标语言。" },
      { id: "v-06", file: "深度学习讲义.pdf", page: 9, ip: 0.73, rerank: 0.11, content: "训练时注意力权重可以用直观的对齐矩阵可视化，用于分析源语言词与目标语言词之间的对应关系。" },
      { id: "v-07", file: "attention.pdf", page: 15, ip: 0.69, rerank: -0.68, content: "Transformer 中的 Scaled Dot-Product Attention 可以看作 Bahdanau 注意力的并行化形式，使用 Q、K、V 三个矩阵计算。" },
      { id: "v-08", file: "深度学习讲义.pdf", page: 6, ip: 0.64, rerank: -1.12, content: "Encoder 通常使用双向 RNN，每个位置的隐藏状态同时包含前向与后向上下文信息。" },
      { id: "v-09", file: "深度学习讲义.pdf", page: 11, ip: 0.58, rerank: -1.55, content: "Beam Search 在解码阶段维护多个候选序列，并通过长度惩罚缓解生成结果过短的问题。" },
      { id: "v-10", file: "深度学习讲义.pdf", page: 3, ip: 0.51, rerank: -2.05, content: "词嵌入层将离散词 ID 映射为稠密向量，并通过查找表方式实现高效索引。" }
    ];
    var GRAPH_DOC = {
      id: "g-01",
      rerank: 1.75,
      content: "GraphRAG 全局上下文（rag）：Attention 机制由 Query、Key、Value 三元组定义；Bahdanau Attention 属于加性注意力，与 Luong Attention、Scaled Dot-Product Attention 构成实体关系。相关实体：Encoder、Decoder、Softmax、Context Vector。"
    };
    var NEBULA_DOC = {
      id: "n-01",
      rerank: 2.31,
      content: "图数据库查询结果（space MedicaKG）：(Bahdanau Attention)-[IS_A]->(Additive Attention)；(Scaled Dot-Product Attention)-[VARIANT_OF]->(Attention Mechanism)；(Encoder)-[OUTPUTS]->(Hidden State)。",
      ngql: "MATCH (a:Algorithm)-[r]-(b:Algorithm)\nWHERE a.name CONTAINS \"Attention\"\nRETURN a.name, type(r), b.name\nLIMIT 10",
      schema: "TAG: Algorithm(name, description)\nTAG: Concept(name)\nEDGE: IS_A, VARIANT_OF, RELATED_TO, OUTPUTS",
      rows: [["Bahdanau Attention", "IS_A", "Additive Attention"], ["Scaled Dot-Product Attention", "VARIANT_OF", "Attention Mechanism"], ["Encoder", "OUTPUTS", "Hidden State"]]
    };
    var RERANK_SCORES = { "g-01": GRAPH_DOC.rerank, "n-01": NEBULA_DOC.rerank };
    VECTOR_POOL.forEach(function (c) { RERANK_SCORES[c.id] = c.rerank; });
    var NEBULA_DEBUG = { generated_ngql: NEBULA_DOC.ngql, schema_excerpt: NEBULA_DOC.schema, rows: NEBULA_DOC.rows };
    var retrievalRunSeq = 0;
    var retrievalPersistedRuns = {};
    var chatPersistedTraces = {};
    var chatTraceSeq = 0;

    function round5(value) {
      return Math.round(value * 100000) / 100000;
    }

    function retrievalVectorCandidates(threshold, topK) {
      var th = Number(threshold) || 0;
      var limit = Math.max(1, Math.min(50, Number(topK) || 10));
      return VECTOR_POOL.filter(function (c) { return c.ip >= th; }).slice(0, limit).map(function (c, idx) {
        return {
          candidate_id: "c-vec-" + (idx + 1),
          chunk_id: c.id,
          content: c.content,
          metadata: { filename: c.file, page: c.page, id: c.id },
          score: c.ip,
          score_type: "ip_similarity",
          rank: idx + 1,
          source_route: "vector"
        };
      });
    }

    function retrievalBm25Candidates(topK) {
      var limit = Math.max(1, Math.min(50, Number(topK) || 10));
      var scores = [8.42, 7.91, 7.15, 6.48, 5.73, 4.96, 4.21, 3.55, 2.88, 2.14];
      return VECTOR_POOL.slice(0, limit).map(function (c, idx) {
        return {
          candidate_id: "c-bm25-" + (idx + 1),
          chunk_id: c.id,
          content: c.content,
          metadata: { filename: c.file, page: c.page, id: c.id },
          score: scores[idx] != null ? scores[idx] : 1.2,
          score_type: "bm25",
          rank: idx + 1,
          source_route: "bm25"
        };
      });
    }

    function retrievalGraphCandidates() {
      return [{
        candidate_id: "c-graph-1",
        chunk_id: GRAPH_DOC.id,
        content: GRAPH_DOC.content,
        metadata: { source: "graphrag:rag" },
        score: null,
        score_type: "none",
        rank: 1,
        source_route: "graphrag"
      }];
    }

    function retrievalNebulaCandidates(includeDebug) {
      var candidate = {
        candidate_id: "c-neb-1",
        chunk_id: NEBULA_DOC.id,
        content: NEBULA_DOC.content,
        metadata: { space: "MedicaKG", source: "nebula" },
        score: null,
        score_type: "none",
        rank: 1,
        source_route: "nebula"
      };
      if (includeDebug) candidate.ngql = NEBULA_DOC.ngql;
      return [candidate];
    }

    function retrievalRouteVector(status, latency, candidates, kb, error) {
      return { status: status, latency_ms: latency, error: error || null, binding: { scope: "knowledge_base", name: kb }, file_filter: null, candidates: candidates || [] };
    }
    function retrievalRouteBm25(status, latency, candidates, kb, error) {
      return { status: status, latency_ms: latency, error: error || null, binding: { scope: "knowledge_base", name: kb }, file_filter: null, candidates: candidates || [] };
    }
    function retrievalRouteGraphrag(status, latency, candidates, error) {
      return { status: status, latency_ms: latency, error: error || null, binding: { scope: "global", name: "rag" }, candidates: candidates || [] };
    }
    function retrievalRouteNebula(status, latency, candidates, error, debug) {
      return { status: status, latency_ms: latency, error: error || null, binding: { scope: "global", space: "MedicaKG" }, debug: debug || null, candidates: candidates || [] };
    }

    function retrievalFuse(routes, config) {
      var k = Math.max(1, Number(config.rrf_k) || 60);
      var contributing = RETRIEVAL_ROUTES.filter(function (rt) {
        var r = routes[rt];
        var w = config.weights && config.weights[rt] != null ? Number(config.weights[rt]) : 1;
        return r && r.status === "ok" && (r.candidates || []).length > 0 && w > 0;
      });
      if (!contributing.length) return { fused: [], singleRoute: false, contributing: [] };
      if (contributing.length < 2) {
        var singleRoute = contributing[0];
        var singleFused = routes[singleRoute].candidates.map(function (c, idx) {
          return {
            chunk_id: c.chunk_id, candidate_id: c.candidate_id, content: c.content, metadata: c.metadata,
            rrf_score: null, rrf_rank: idx + 1, contributions: []
          };
        });
        return { fused: singleFused, singleRoute: true, contributing: contributing };
      }
      var map = new Map();
      var order = 0;
      contributing.forEach(function (rt) {
        var weight = Number(config.weights && config.weights[rt] != null ? config.weights[rt] : 1);
        routes[rt].candidates.forEach(function (c, idx) {
          var cid = c.chunk_id || c.candidate_id;
          var rank = idx + 1;
          var score = weight / (k + rank);
          if (!map.has(cid)) {
            map.set(cid, {
              chunk_id: c.chunk_id, candidate_id: c.candidate_id, content: c.content, metadata: c.metadata,
              rrf_score: 0, contributions: [], _order: order++, _route: rt
            });
          }
          var item = map.get(cid);
          item.contributions.push({ route: rt, rank: rank, weight: weight, score: round5(score) });
          item.rrf_score += score;
        });
      });
      var fused = Array.from(map.values()).sort(function (a, b) {
        return (b.rrf_score - a.rrf_score) || (a._order - b._order);
      });
      fused.forEach(function (item, idx) {
        delete item._order;
        delete item._route;
        item.rrf_rank = idx + 1;
        item.rrf_score = round5(item.rrf_score);
      });
      return { fused: fused, singleRoute: false, contributing: contributing };
    }

    function retrievalFinalize(routes, config, fusion) {
      var fused = fusion.fused;
      if (!fused.length) return { reranked: [], final: [] };
      var reranked = [];
      var finalItems = [];
      function rankMapFor(cid) {
        var out = {};
        RETRIEVAL_ROUTES.forEach(function (rt) {
          out[rt] = null;
          var r = routes[rt];
          if (r && r.status === "ok") {
            for (var i = 0; i < (r.candidates || []).length; i += 1) {
              var c = r.candidates[i];
              if ((c.chunk_id || c.candidate_id) === cid) {
                out[rt] = i + 1;
                break;
              }
            }
          }
        });
        return out;
      }
      function makeFinal(item, rank, rerankScore, rerankRank) {
        return {
          rank: rank,
          chunk_id: item.chunk_id,
          candidate_id: item.candidate_id,
          content: item.content,
          metadata: item.metadata,
          route_ranks: rankMapFor(item.chunk_id || item.candidate_id),
          rrf_rank: fusion.singleRoute ? null : item.rrf_rank,
          rrf_score: fusion.singleRoute ? null : item.rrf_score,
          rerank_rank: rerankRank,
          rerank_score: rerankScore
        };
      }
      if (config.rerank) {
        var ranked = fused.map(function (item, idx) {
          return {
            item: item,
            corpus_rank: idx + 1,
            rerank_score: RERANK_SCORES[item.chunk_id] != null ? RERANK_SCORES[item.chunk_id] : -1.25
          };
        }).sort(function (a, b) { return b.rerank_score - a.rerank_score; });
        var topN = Math.max(1, Math.min(Number(config.rerank_top_n) || 5, ranked.length));
        ranked.slice(0, topN).forEach(function (entry, idx) {
          reranked.push({
            chunk_id: entry.item.chunk_id,
            rerank_score: Number(entry.rerank_score.toFixed(2)),
            rerank_score_type: "cross_encoder_logit",
            rerank_rank: idx + 1,
            corpus_rank: entry.corpus_rank
          });
          finalItems.push(makeFinal(entry.item, idx + 1, Number(entry.rerank_score.toFixed(2)), idx + 1));
        });
      } else {
        var limit = Math.max(1, Math.min(fused.length, Number(config.top_k) || fused.length));
        finalItems = fused.slice(0, limit).map(function (item, idx) {
          return makeFinal(item, idx + 1, null, null);
        });
      }
      return { reranked: reranked, final: finalItems };
    }

    function retrievalSumTimings(timings) {
      var total = 0;
      Object.keys(timings).forEach(function (key) {
        if (key !== "total" && typeof timings[key] === "number") total += timings[key];
      });
      timings.total = total;
      return timings;
    }

    return {
      async getChatConfig() {
        await delay(80);
        return {
          templates: {
            rag: "请根据以下已知信息回答问题。\n\n已知信息：\n{context}\n\n问题：{query}",
            chat: "（演示）chat_template 仅供对照，当前对话链未使用。",
            chat_note: "当前对话链未使用 chat 模板，仅供对照。"
          },
          assembly: {
            history: "history 为 [user, assistant, ...] 消息列表",
            last_user: "最后一轮 user 使用 rag 模板拼装 context 与 query"
          },
          models: {
            llm: { name: "deepseek-chat" },
            embedding: { name: "bge-large-zh", dimensions: 1024 },
            rerank: { name: "bge-reranker-large" }
          },
          limits: { max_history_turns: null },
          sample_queries: [
            "Bahdanau Attention 如何计算？",
            "Attention 机制有哪些类型，Bahdanau 与 Luong 注意力有何区别？",
            "Attention 权重如何归一化？"
          ]
        };
      },

      async getRetrievalConfig() {
        await delay(120);
        return {
          routes: [
            { id: "vector", name: "Vector", scope: "knowledge_base", score_type: "ip_similarity", score_label: "Vector IP", healthy: true, description: "Embedding / Vector · Milvus 向量检索 · HNSW + IP · 按知识库隔离" },
            { id: "bm25", name: "BM25", scope: "knowledge_base", score_type: "bm25", score_label: "BM25", healthy: true, description: "BM25 词项检索 · 按知识库隔离 · 分数为 BM25，不与 Vector IP 比较" },
            { id: "graphrag", name: "GraphRAG", scope: "global", binding: { scope: "global", name: "rag" }, score_type: "none", healthy: true, description: "全局图谱上下文 · 1 个 Document · 无分数" },
            { id: "nebula", name: "NebulaGraph", scope: "global", binding: { scope: "global", space: "MedicaKG" }, score_type: "none", healthy: true, description: "全局 space MedicaKG · LLM 生成 nGQL · 无分数" }
          ],
          defaults: {
            strategy: "auto", top_k: 10, score_threshold: 0, rerank: true, rerank_top_n: 5,
            rrf_k: 60, weights: { vector: 1, bm25: 1, graphrag: 1, nebula: 1 },
            multi_query: true, route_query_by_file: false, debug: true,
            hybrid_routes: ["vector"]
          },
          models: {
            embedding: { name: "bge-large-zh", dimensions: 1024 },
            rerank: { name: "bge-reranker-large" }
          },
          splitter: { chunk_size: 500, chunk_overlap: 50, smaller_chunk_size: 0, summary: 0 },
          graphrag: { enabled: true, base_url: "mock://graphrag", default_knowledge_base: "rag", auto_sync: true },
          nebula: { space: "MedicaKG", healthy: true },
          bm25: { k1: 1.5, b: 0.75, tokenizer: "latin_cjk_bigram", note: "相似度阈值只作用于 Vector IP，不裁剪 BM25 分数。" },
          sample_queries: [
            "Bahdanau Attention 如何计算？",
            "Attention 机制有哪些类型，Bahdanau 与 Luong 注意力有何区别？",
            "Attention 权重如何归一化？"
          ]
        };
      },

      async runRetrieval(params) {
        params = params || {};
        var query = String(params.query || "").trim();
        if (!query) throw new Error("query 不能为空");
        var kb = String(params.kb || params.knowledge_base_name || "").trim();
        if (!kb) throw new Error("knowledge_base_name 不能为空");
        var strategy = String(params.strategy || "auto");
        var allowedStrategies = ["auto", "vector", "bm25", "graphrag", "nebula", "hybrid"];
        if (allowedStrategies.indexOf(strategy) === -1) throw new Error("不支持的检索策略：" + strategy);

        var topK = Number(params.top_k != null ? params.top_k : 10);
        if (!isFinite(topK) || Math.floor(topK) !== topK || topK < 1 || topK > 50) throw new Error("topk 需为 1–50 的整数");
        var threshold = Number(params.score_threshold != null ? params.score_threshold : 0);
        if (!isFinite(threshold) || threshold < 0 || threshold > 1) throw new Error("score_threshold 需在 0–1 之间");
        var rerank = params.rerank !== false;
        var rerankTopN = Number(params.rerank_top_n != null ? params.rerank_top_n : 5);
        if (rerank && (!isFinite(rerankTopN) || Math.floor(rerankTopN) !== rerankTopN || rerankTopN < 1)) {
          throw new Error("rerank_top_n 需为 ≥1 的整数");
        }
        var rrfK = Number(params.rrf_k != null ? params.rrf_k : 60);
        if (!isFinite(rrfK) || Math.floor(rrfK) !== rrfK || rrfK < 1) throw new Error("rrf_k 需为 ≥1 的整数");
        var multiQuery = params.multi_query !== false;
        var routeQueryByFile = !!params.route_query_by_file;
        var debug = params.debug !== false;

        var weights = { vector: 1, bm25: 1, graphrag: 1, nebula: 1 };
        if (strategy === "hybrid") {
          var weightsIn = params.weights || {};
          RETRIEVAL_ROUTES.forEach(function (rt) {
            if (weightsIn[rt] != null) weights[rt] = Number(weightsIn[rt]);
            if (!isFinite(weights[rt]) || weights[rt] < 0) throw new Error("weights 需为 ≥0 的数字");
          });
        }

        var selected;
        if (strategy === "hybrid") {
          var routesIn = Array.isArray(params.routes) ? params.routes : AUTO_ROUTES;
          selected = RETRIEVAL_ROUTES.filter(function (rt) { return routesIn.indexOf(rt) !== -1; });
          if (!selected.length) throw new Error("Hybrid 至少需要启用一条检索路线");
          if (!selected.some(function (rt) { return weights[rt] > 0; })) {
            throw new Error("Hybrid 权重不可全部为 0（至少一条参与融合的路线权重 > 0）");
          }
        } else if (strategy === "auto") {
          selected = AUTO_ROUTES.slice();
        } else {
          selected = [strategy];
        }

        var disabledRoute = function (rt) {
          if (rt === "vector") return retrievalRouteVector("disabled", 0, [], kb);
          if (rt === "bm25") return retrievalRouteBm25("disabled", 0, [], kb);
          if (rt === "graphrag") return retrievalRouteGraphrag("disabled", 0, []);
          return retrievalRouteNebula("disabled", 0, []);
        };
        var routes = {
          vector: disabledRoute("vector"),
          bm25: disabledRoute("bm25"),
          graphrag: disabledRoute("graphrag"),
          nebula: disabledRoute("nebula")
        };
        var timings = {
          pre_retrieval: multiQuery ? 240 : 0,
          embedding: 12,
          vector: 0, bm25: 0, graphrag: 0, nebula: 0,
          rrf: 0, rerank: rerank ? 210 : 0
        };
        var graphTimeout = "timeout after 60s：GraphRAG 服务未在超时内响应";
        var routerReason = "";
        var routerMode = strategy === "auto" ? "auto" : "manual";

        if (strategy === "auto") {
          var autoVector = retrievalVectorCandidates(threshold, topK);
          routes.vector = retrievalRouteVector(autoVector.length ? "ok" : "empty", 180, autoVector, kb);
          timings.vector = 180;
          routerReason = "Auto 默认仅 Vector。跳过 BM25、GraphRAG、NebulaGraph（未启用）。";
        } else if (strategy === "hybrid") {
          if (selected.indexOf("vector") !== -1) {
            var hybridVector = retrievalVectorCandidates(threshold, topK);
            routes.vector = retrievalRouteVector(hybridVector.length ? "ok" : "empty", 180, hybridVector, kb);
            timings.vector = 180;
          }
          if (selected.indexOf("bm25") !== -1) {
            var hybridBm25 = retrievalBm25Candidates(topK);
            routes.bm25 = retrievalRouteBm25(hybridBm25.length ? "ok" : "empty", 90, hybridBm25, kb);
            timings.bm25 = 90;
          }
          if (selected.indexOf("graphrag") !== -1) {
            routes.graphrag = retrievalRouteGraphrag("ok", 230, retrievalGraphCandidates());
            timings.graphrag = 230;
          }
          if (selected.indexOf("nebula") !== -1) {
            routes.nebula = retrievalRouteNebula("ok", 310, retrievalNebulaCandidates(debug), null, debug ? NEBULA_DEBUG : null);
            timings.nebula = 310;
          }
          var weightText = selected.map(function (rt) { return RETRIEVAL_LABELS[rt] + " " + Number(weights[rt]).toFixed(1); }).join(" / ");
          routerReason = "手动 Hybrid：" + selected.map(function (rt) { return RETRIEVAL_LABELS[rt]; }).join(" + ") +
            " · 权重 " + weightText + " · RRF k=" + rrfK;
        } else if (strategy === "vector") {
          var vectorCands = retrievalVectorCandidates(threshold, topK);
          routes.vector = retrievalRouteVector(vectorCands.length ? "ok" : "empty", 180, vectorCands, kb);
          timings.vector = 180;
          routerReason = "手动策略：仅向量检索" + (routeQueryByFile ? " · 按文件名路由开启" : "");
        } else if (strategy === "bm25") {
          var bm25Cands = retrievalBm25Candidates(topK);
          routes.bm25 = retrievalRouteBm25(bm25Cands.length ? "ok" : "empty", 90, bm25Cands, kb);
          timings.bm25 = 90;
          timings.embedding = 0;
          routerReason = "手动策略：仅 BM25 词项检索 · 分数为 BM25，不与 Vector IP 比较";
        } else if (strategy === "graphrag") {
          routes.graphrag = retrievalRouteGraphrag("ok", 230, retrievalGraphCandidates());
          timings.graphrag = 230;
          routerReason = "手动策略：仅 GraphRAG 检索 · 全局图谱上下文（无分数）";
        } else if (strategy === "nebula") {
          routes.nebula = retrievalRouteNebula("ok", 220, retrievalNebulaCandidates(debug), null, debug ? NEBULA_DEBUG : null);
          timings.nebula = 220;
          routerReason = "手动策略：仅 NebulaGraph 检索 · 全局 space MedicaKG（无分数）";
        }

        var skipped = RETRIEVAL_ROUTES.filter(function (rt) {
          return selected.indexOf(rt) === -1;
        }).map(function (rt) {
          return { route: rt, reason: strategy === "hybrid" ? "未勾选" : "未启用" };
        });

        var config = {
          routes: selected,
          weights: weights,
          rrf_k: rrfK,
          top_k: topK,
          score_threshold: threshold,
          rerank: rerank,
          rerank_top_n: rerankTopN,
          multi_query: multiQuery,
          route_query_by_file: routeQueryByFile,
          debug: debug
        };
        var fusion = retrievalFuse(routes, config);
        var fin = retrievalFinalize(routes, config, fusion);
        if (!fusion.fused.length) timings.rrf = 0;
        else if (!fusion.singleRoute) timings.rrf = 2;
        if (!config.rerank || !fusion.fused.length) timings.rerank = 0;
        retrievalSumTimings(timings);

        await delay(720);
        retrievalRunSeq += 1;
        var now = new Date();
        function p2(n) { return String(n).padStart(2, "0"); }
        var runId = "r-" + now.getFullYear() + p2(now.getMonth() + 1) + p2(now.getDate()) + "-" +
          p2(now.getHours()) + p2(now.getMinutes()) + p2(now.getSeconds()) + "-" + p2(retrievalRunSeq % 100);

        var createdAt = now.getFullYear() + "-" + p2(now.getMonth() + 1) + "-" + p2(now.getDate()) + " " +
          p2(now.getHours()) + ":" + p2(now.getMinutes()) + ":" + p2(now.getSeconds());
        var payload = {
          run_id: runId,
          created_at: createdAt,
          kb: kb,
          query: query,
          strategy: strategy,
          config: config,
          router_decision: {
            mode: routerMode,
            selected: selected,
            skipped: skipped,
            reason: routerReason,
            overridden: false
          },
          timings_ms: timings,
          expanded_queries: multiQuery ? [query, query + " 原理与计算步骤", "注意力机制 打分 softmax 加权求和"] : [],
          routes: routes,
          fused: fusion.fused,
          reranked: fin.reranked,
          final: fin.final,
          single_route_mode: fusion.singleRoute,
          contributing_routes: fusion.contributing
        };
        retrievalPersistedRuns[runId] = payload;
        return payload;
      },

      async listRetrievalRuns(params) {
        params = params || {};
        var kb = String(params.kb || "").trim();
        var crossKb = !kb || kb.toLowerCase() === "all";
        var cap = Math.max(1, Math.min(Number(params.limit) || 50, crossKb ? 200 : 100));
        await delay(80);
        function routeSummary(run, rt) {
          var r = run.routes && run.routes[rt];
          if (!r) {
            return { status: "disabled", latency_ms: 0, candidate_count: 0, error: null };
          }
          return {
            status: r.status || "disabled",
            latency_ms: r.latency_ms != null ? r.latency_ms : 0,
            candidate_count: Array.isArray(r.candidates) ? r.candidates.length : 0,
            error: r.error || null
          };
        }
        var items = Object.keys(retrievalPersistedRuns).map(function (id) {
          return retrievalPersistedRuns[id];
        }).filter(function (run) {
          return run && (crossKb || run.kb === kb);
        }).sort(function (a, b) {
          return String(b.created_at || "").localeCompare(String(a.created_at || ""));
        }).slice(0, cap).map(function (run) {
          var failed = RETRIEVAL_ROUTES.some(function (rt) {
            var r = run.routes && run.routes[rt];
            return r && (r.status === "failed" || r.status === "timeout");
          });
          var finalLen = (run.final || []).length;
          var status = !finalLen ? (failed ? "degraded" : "empty") : (failed ? "partial" : "completed");
          var routes = {};
          RETRIEVAL_ROUTES.forEach(function (rt) { routes[rt] = routeSummary(run, rt); });
          return {
            run_id: run.run_id,
            kb: run.kb,
            query: run.query,
            strategy: run.strategy,
            status: status,
            total_ms: run.timings_ms && run.timings_ms.total != null ? run.timings_ms.total : 0,
            final_count: finalLen,
            created_at: run.created_at || "",
            source: "retrieval",
            token_usage: null,
            timings_ms: run.timings_ms || {},
            routes: routes
          };
        });
        return { items: items, kb: crossKb ? "all" : kb, limit: cap };
      },

      async getRetrievalRun(runId) {
        await delay(60);
        var hit = retrievalPersistedRuns[String(runId || "")];
        if (!hit) throw new Error("未找到运行记录 " + runId);
        return hit;
      },

      async listTraces(params) {
        params = params || {};
        var retrieval = await this.listRetrievalRuns({ kb: params.kb || "", limit: params.limit || 200 });
        var items = (retrieval.items || []).map(function (item) {
          return Object.assign({}, item, { trace_id: item.run_id, source: item.source || "retrieval" });
        });
        Object.keys(chatPersistedTraces).forEach(function (id) {
          items.push(chatPersistedTraces[id]);
        });
        items.sort(function (a, b) {
          return String(b.created_at || "").localeCompare(String(a.created_at || ""));
        });
        return {
          items: items.slice(0, Number(params.limit) || 200),
          kb: params.kb || "all",
          retention: { retrieval_per_kb: 50, chat_global: 200, note: "演示模式保留策略说明" }
        };
      },

      async getTraceMetrics(params) {
        await delay(90);
        var listed = await this.listTraces(params || {});
        var items = listed.items || [];
        return {
          request_count: items.length,
          retrieval_count: items.filter(function (i) { return i.source !== "chat" && i.strategy !== "chat"; }).length,
          chat_count: items.filter(function (i) { return i.source === "chat" || i.strategy === "chat"; }).length,
          latency_p50_ms: 820,
          latency_p95_ms: 2400,
          token: {
            sample_count: items.filter(function (i) { return i.token_usage; }).length || 1,
            avg_total_tokens: 606,
            p50_total_tokens: 606,
            note: "演示 Chat usage"
          },
          retention: listed.retention
        };
      },

      async getTraceLogs(params) {
        await delay(80);
        params = params || {};
        return { items: [], kb: params.kb || "all", retention: { retrieval_per_kb: 50, chat_global: 200 } };
      },

      async getTraceErrors(params) {
        await delay(80);
        return { items: [], kb: (params && params.kb) || "all" };
      },

      async getTrace(traceId) {
        await delay(60);
        var id = String(traceId || "");
        if (chatPersistedTraces[id]) return chatPersistedTraces[id];
        return this.getRetrievalRun(id);
      },

      evalDatasetsStore: {},

      async listEvalDatasets() {
        await delay(100);
        var self = this;
        return Object.keys(self.evalDatasetsStore).map(function (id) {
          var d = self.evalDatasetsStore[id];
          return {
            id: d.id,
            name: d.name,
            kb: d.kb,
            description: d.description,
            source: d.source,
            createdAt: d.createdAt,
            updatedAt: d.updatedAt,
            item_count: (d.items || []).length
          };
        });
      },

      async getEvalDataset(datasetId) {
        await delay(80);
        var hit = this.evalDatasetsStore[String(datasetId || "")];
        if (!hit) throw new Error("未找到数据集 " + datasetId);
        return hit;
      },

      async createEvalDataset(payload) {
        await delay(160);
        payload = payload || {};
        var id = "ds-mock-" + Date.now().toString(36);
        var now = new Date().toISOString().slice(0, 19).replace("T", " ");
        var ds = {
          id: id,
          name: payload.name || "Mock 数据集",
          kb: payload.kb || "",
          description: payload.description || "",
          source: payload.source || "manual",
          createdAt: now,
          updatedAt: now,
          items: Array.isArray(payload.items) ? payload.items : []
        };
        this.evalDatasetsStore[id] = ds;
        return ds;
      },

      async updateEvalDataset(datasetId, payload) {
        await delay(120);
        var ds = this.evalDatasetsStore[String(datasetId || "")];
        if (!ds) throw new Error("未找到数据集");
        if (payload.name != null) ds.name = String(payload.name);
        if (payload.kb != null) ds.kb = String(payload.kb);
        if (payload.description != null) ds.description = String(payload.description);
        ds.updatedAt = new Date().toISOString().slice(0, 19).replace("T", " ");
        return ds;
      },

      async deleteEvalDataset(datasetId) {
        await delay(100);
        delete this.evalDatasetsStore[String(datasetId || "")];
        return { dataset_id: datasetId, deleted: true };
      },

      async appendEvalDatasetItems(datasetId, items) {
        await delay(120);
        var ds = this.evalDatasetsStore[String(datasetId || "")];
        if (!ds) throw new Error("未找到数据集");
        ds.items = (ds.items || []).concat(items || []);
        ds.updatedAt = new Date().toISOString().slice(0, 19).replace("T", " ");
        return ds;
      },

      async replaceEvalDatasetItems(datasetId, items) {
        await delay(120);
        var ds = this.evalDatasetsStore[String(datasetId || "")];
        if (!ds) throw new Error("未找到数据集");
        ds.items = Array.isArray(items) ? items : [];
        ds.updatedAt = new Date().toISOString().slice(0, 19).replace("T", " ");
        return ds;
      },

      async addEvalFromTrace(payload) {
        await delay(200);
        payload = payload || {};
        var item = {
          id: "itm-mock-" + Date.now().toString(36),
          query: payload.query || "（演示）Trace 导入 query",
          kb: "rag",
          ground_truth_answer: "",
          relevant_docs: "attention.pdf",
          relevant_chunks: "v-01, v-02",
          note: "演示模式 Mock from-trace"
        };
        if (payload.dataset_id && this.evalDatasetsStore[payload.dataset_id]) {
          var ds = this.evalDatasetsStore[payload.dataset_id];
          ds.items.push(item);
          return { dataset: ds, item: item, created_dataset: false };
        }
        var created = await this.createEvalDataset({
          name: payload.dataset_name || "Trace 导入（演示）",
          kb: "rag",
          source: "trace",
          items: [item]
        });
        return { dataset: created, item: item, created_dataset: true };
      },

      async deleteEvalRun() {
        await delay(80);
        return { deleted: true };
      },

      async getEvalConfig() {
        await delay(80);
        return {
          defaults: {
            pipeline: "retrieval_only",
            metrics: ["recall_at_k", "precision_at_k", "mrr", "ndcg"],
            top_k: 5,
            strategy: "auto",
            score_threshold: 0,
            rerank: true,
            rerank_top_n: 5
          },
          indexing: {
            chunk_size: 500,
            chunk_overlap: 50,
            embedding: "bge-large-zh-v1.5",
            note: "修改切分需对知识库重新索引后实验结果才可比"
          },
          generation: {
            prompt_version: "rag_template@v1",
            judge_available: true,
            judge_model: "demo-judge"
          },
          pipelines: [
            { id: "retrieval_only", label: "仅检索指标", metrics: ["recall_at_k", "precision_at_k", "mrr", "ndcg"] },
            { id: "rag_full", label: "检索 + 生成 + Judge", metrics: ["recall_at_k", "precision_at_k", "mrr", "ndcg", "faithfulness", "answer_relevance"] }
          ],
          limits: { max_items_per_run: 20 }
        };
      },

      async runEval(payload) {
        await delay(900);
        payload = payload || {};
        var ds = payload.dataset || {};
        var items = Array.isArray(ds.items) ? ds.items : [];
        var cfg = payload.config || {};
        var retrieval = cfg.retrieval || {};
        return {
          run_id: "eval-mock-" + Date.now().toString(36),
          name: payload.name || "Mock 实验",
          status: "completed",
          dataset_id: ds.id || "",
          dataset: ds.name || "Mock 数据集",
          kb: ds.kb || "rag",
          created_at: new Date().toISOString().slice(0, 19).replace("T", " "),
          counts: { queries: items.length, completed: items.length, failed: 0 },
          config: {
            retrieval: retrieval,
            indexing: { chunk_size: 500, chunk_overlap: 50, embedding: "bge-large-zh-v1.5" },
            generation: { prompt_version: "rag_template@v1", judge_model: "demo-judge" },
            pipeline: cfg.pipeline || "retrieval_only"
          },
          metrics: { recall_at_k: 0.5, precision_at_k: 0.4, mrr: 0.45, ndcg: 0.48, faithfulness: null, answer_relevance: null },
          details: items.map(function (it, idx) {
            return {
              query: it.query,
              retrieved: ["v-0" + (idx + 1)],
              relevant: String(it.relevant_chunks || "").split(",").map(function (s) { return s.trim(); }).filter(Boolean),
              recall_at_k: 0.5,
              precision_at_k: 0.4,
              mrr: 0.5,
              ndcg: 0.5,
              faithfulness: null,
              answer_relevance: null,
              answer: "",
              error: null
            };
          })
        };
      },

      async getEvalRuns() {
        await delay(220);
        function avg(details, key) {
          var vals = details.map(function (d) { return Number(d[key]); }).filter(function (v) { return isFinite(v); });
          if (!vals.length) return null;
          return Math.round((vals.reduce(function (a, b) { return a + b; }, 0) / vals.length) * 100) / 100;
        }
        function summarize(details, config) {
          var metrics = {};
          ["recall_at_k", "precision_at_k", "mrr", "ndcg", "faithfulness", "answer_relevance"].forEach(function (k) {
            metrics[k] = avg(details, k);
          });
          return metrics;
        }
        var q = [
          "Bahdanau Attention 如何计算？",
          "Attention 权重如何归一化？",
          "加性注意力与乘性注意力的区别？",
          "Attention 如何解决长句信息瓶颈？",
          "Transformer 注意力与 RNN 注意力的关系？"
        ];
        function mkDetails(rows) {
          return rows.map(function (r) {
            return {
              query: r[0], retrieved: r[1], relevant: r[2],
              recall_at_k: r[3], precision_at_k: r[4], mrr: r[5], ndcg: r[6],
              faithfulness: r[7], answer_relevance: r[8], answer: r[9]
            };
          });
        }
        var detailsA = mkDetails([
          [q[0], ["v-01", "v-02", "v-03"], ["v-01", "v-02"], 1.0, 0.8, 1.0, 0.92, 0.92, 0.90, "Bahdanau Attention 通过加性打分函数计算 Query 与各 Encoder Hidden State 的匹配分数，经 Softmax 归一化后对 Value 加权求和得到上下文向量。"],
          [q[1], ["v-03", "v-02"], ["v-03"], 0.8, 0.5, 0.75, 0.80, 0.88, 0.86, "Attention Score 经 Softmax 转换为权重 α_ij = exp(e_ij)/Σ_k exp(e_ik)。"],
          [q[2], ["v-02", "v-07"], ["v-02", "v-07"], 0.6, 0.4, 0.5, 0.58, 0.82, 0.80, "Bahdanau 使用加性注意力打分函数 a(s_{i-1}, h_j)，Luong 使用乘性注意力；两者均通过 Softmax 归一化权重。"],
          [q[3], ["v-05", "v-01"], ["v-05"], 0.8, 0.5, 0.75, 0.74, 0.86, 0.82, "Bahdanau Attention 让解码器在每一步动态对齐源语言与目标语言，缓解固定长度上下文向量的信息瓶颈。"],
          [q[4], ["v-07", "v-01"], ["v-07"], 0.8, 0.6, 0.6, 0.76, 0.82, 0.82, "Transformer 的 Scaled Dot-Product Attention 可看作 Bahdanau 注意力的并行化形式，使用 Q、K、V 矩阵计算。"]
        ]);
        var detailsB = mkDetails([
          [q[0], ["v-01", "v-02", "v-03", "v-04", "v-05"], ["v-01", "v-02"], 1.0, 0.8, 1.0, 0.96, 0.95, 0.94, "Bahdanau Attention 先由前馈网络计算 e_ij = a(s_{i-1}, h_j)，再经 Softmax 得到权重并对 Encoder Hidden State 加权求和。"],
          [q[1], ["v-03", "v-02", "v-06"], ["v-03"], 1.0, 0.7, 0.9, 0.93, 0.94, 0.92, "Attention Score 通过 Softmax 归一化：α_ij = exp(e_ij) / Σ_k exp(e_ik)，权重和为 1。"],
          [q[2], ["v-02", "v-07", "v-01"], ["v-02", "v-07"], 1.0, 0.6, 0.85, 0.88, 0.91, 0.89, "Bahdanau Attention 属于加性注意力（a(s,h) 前馈网络），Luong Attention 属于乘性注意力（点积形式）。"],
          [q[3], ["v-05", "v-01", "v-04"], ["v-05"], 1.0, 0.7, 0.9, 0.92, 0.93, 0.90, "动态注意力权重让解码器不再依赖单一固定向量，能够关注长句子中更相关的编码器状态。"],
          [q[4], ["v-07", "v-01", "v-02", "v-03"], ["v-07"], 0.95, 0.6, 0.83, 0.86, 0.92, 0.90, "Scaled Dot-Product Attention 与 Bahdanau 注意力思想一致，但通过矩阵并行计算提升效率。"]
        ]);
        var configA = {
          retrieval: { strategy: "vector", routes: ["vector"], top_k: 5, score_threshold: 0.3, rerank: true, rerank_top_n: 5, multi_query: false, route_query_by_file: false },
          indexing: { chunk_size: 500, chunk_overlap: 50, embedding: "bge-large-zh" },
          generation: { prompt_version: "rag_template@v1", judge_model: "llm-as-judge" }
        };
        var configB = {
          retrieval: { strategy: "hybrid", routes: ["vector", "graphrag", "nebula"], top_k: 5, score_threshold: 0.3, rerank: true, rerank_top_n: 5, multi_query: true, route_query_by_file: false },
          indexing: { chunk_size: 500, chunk_overlap: 50, embedding: "bge-large-zh" },
          generation: { prompt_version: "rag_template@v1", judge_model: "llm-as-judge" }
        };
        return [
          {
            run_id: "eval-demo-20261217-01", name: "Baseline · Vector · Top-5", demo: true, status: "completed",
            dataset_id: "ds-demo-attention", dataset: "Attention 机制问答评估集（演示）", kb: "rag",
            created_at: "2026-12-17 09:40:12", config: configA,
            counts: { queries: detailsA.length, completed: detailsA.length },
            metrics: summarize(detailsA, configA),
            details: detailsA
          },
          {
            run_id: "eval-demo-20261217-02", name: "Hybrid 三路 · Rerank Top-5", demo: true, status: "completed",
            dataset_id: "ds-demo-attention", dataset: "Attention 机制问答评估集（演示）", kb: "rag",
            created_at: "2026-12-17 09:52:30", config: configB,
            counts: { queries: detailsB.length, completed: detailsB.length },
            metrics: summarize(detailsB, configB),
            details: detailsB
          }
        ];
      },

      async health() {
        return {
          backend_ok: true,
          backend_url: "mock://demo",
          trace_enabled: false,
          files_source: "mock"
        };
      },

      async listKbs() {
        await delay(120);
        // 与后端 DB 查询顺序一致（按创建顺序返回，前端自行倒序展示）
        return store.kbs.map(function (kb) { return kb.name; });
      },

      async createKb(name) {
        await delay(260);
        if (!name) throw new Error("知识库名称不能为空");
        if (findKb(name)) throw new Error("已存在同名知识库 " + name);
        store.kbs.push({
          name: name,
          created_at: new Date().toISOString().slice(0, 19).replace("T", " "),
          files: []
        });
      },

      async clearKb(name) {
        await delay(320);
        var kb = findKb(name);
        if (!kb) throw new Error("未找到知识库 " + name);
        kb.files = [];
      },

      async deleteKb(name) {
        await delay(320);
        var index = -1;
        for (var i = 0; i < store.kbs.length; i += 1) {
          if (store.kbs[i].name === name) {
            index = i;
            break;
          }
        }
        if (index === -1) throw new Error("未找到知识库 " + name);
        store.kbs.splice(index, 1);
      },

      async uploadFiles(kbName, files) {
        var kb = findKb(kbName);
        if (!kb) throw new Error("未找到知识库 " + kbName);
        await delay(900);
        var failed = {};
        var succeeded = [];
        for (var i = 0; i < files.length; i += 1) {
          var file = files[i];
          // 演示模式：文件名包含 fail / corrupt / 损坏 / 失败 时模拟处理失败，便于验证失败态与重试
          if (/fail|corrupt|损坏|失败/i.test(file.name || "")) {
            failed[file.name] = "演示模式模拟的处理失败：文档解析或切分过程中断";
            continue;
          }
          var match = /\.([^.]+)$/.exec(file.name || "");
          var ext = match ? "." + match[1].toLowerCase() : "";
          var record = decorateFile({
            file_name: file.name,
            file_ext: ext,
            file_size: file.size || 0,
            docs_count: Math.max(1, Math.min(20, Math.round((file.size || 1024) / 15000))),
            create_time: new Date().toISOString().slice(0, 19).replace("T", " "),
            file_mtime: Date.now() / 1000
          });
          var existing = null;
          for (var j = 0; j < kb.files.length; j += 1) {
            if (kb.files[j].file_name === file.name) {
              existing = j;
              break;
            }
          }
          if (existing !== null) {
            kb.files[existing] = record;
          } else {
            kb.files.push(record);
          }
          record.graphrag_status = "synced";
          record.graphrag_error = "";
          record.graphrag_synced_at = record.create_time;
          succeeded.push(file.name);
        }
        return { failed_files: failed, succeeded_files: succeeded };
      },

      async listFiles(kbName) {
        await delay(140);
        if (!findKb(kbName)) throw new Error("未找到知识库 " + kbName);
        return findKb(kbName).files.map(decorateFile);
      },

      async listChunks(params) {
        params = params || {};
        await delay(120);
        var kb = findKb(params.kb);
        if (!kb) throw new Error("未找到知识库 " + params.kb);
        var fileName = String(params.file || "").trim();
        if (fileName && !kb.files.some(function (item) { return item.file_name === fileName; })) {
          throw new Error("未找到文件 " + fileName);
        }
        var items = [];
        kb.files.forEach(function (file) {
          if (fileName && file.file_name !== fileName) return;
          var record = decorateFile(file);
          var count = Math.max(1, Number(record.docs_count) || 1);
          for (var i = 0; i < count; i += 1) {
            items.push({
              id: record.source.slice(0, 8) + "-" + i,
              text: "（演示）" + record.file_name + " 的第 " + (i + 1) + " 段。这里展示切分后的原文、chunk id 与 metadata。",
              metadata: {
                filename: record.file_name,
                source: record.source,
                chunk_index: String(i)
              }
            });
          }
        });
        var offset = Math.max(0, Number(params.offset) || 0);
        var limit = Math.max(1, Math.min(50, Number(params.limit) || 20));
        return {
          knowledge_base_name: kb.name,
          file_name: fileName,
          total: items.length,
          offset: offset,
          limit: limit,
          items: items.slice(offset, offset + limit)
        };
      },

      async deleteFile(kbName, fileName) {
        await delay(200);
        var kb = findKb(kbName);
        if (!kb) throw new Error("未找到知识库 " + kbName);
        var next = kb.files.filter(function (item) { return item.file_name !== fileName; });
        if (next.length === kb.files.length) throw new Error("未找到文件 " + fileName);
        kb.files = next;
        return { knowledge_base_name: kbName, file_name: fileName };
      },

      async reindexFile(kbName, fileName) {
        await delay(280);
        var kb = findKb(kbName);
        if (!kb) throw new Error("未找到知识库 " + kbName);
        var file = null;
        for (var i = 0; i < kb.files.length; i += 1) {
          if (kb.files[i].file_name === fileName) file = kb.files[i];
        }
        if (!file) throw new Error("未找到文件 " + fileName);
        if (/fail|corrupt|损坏|失败/i.test(fileName)) {
          var failed = {};
          failed[fileName] = "演示模式模拟的重新索引失败";
          return { failed_files: failed, succeeded_files: [] };
        }
        file.file_version = (Number(file.file_version) || 1) + 1;
        file.graphrag_status = "synced";
        file.graphrag_error = "";
        file.graphrag_synced_at = new Date().toISOString().slice(0, 19).replace("T", " ");
        return { failed_files: {}, succeeded_files: [fileName] };
      },

      async getKbSync(kbName) {
        await delay(80);
        var kb = findKb(kbName);
        if (!kb) throw new Error("未找到知识库 " + kbName);
        return {
          knowledge_base_name: kbName,
          enabled: true,
          auto_sync: true,
          default_knowledge_base: "rag",
          files: kb.files.map(function (item) {
            var record = decorateFile(item);
            return {
              file_name: record.file_name,
              status: record.graphrag_status,
              error: record.graphrag_error || "",
              synced_at: record.graphrag_synced_at || ""
            };
          })
        };
      },

      async getParserConfig() {
        await delay(40);
        return {
          mineru_enabled: parserState.mineru_enabled,
          mineru_configured: parserState.mineru_configured,
          model_version: parserState.model_version,
          language: parserState.language,
          extensions: [".doc", ".docx", ".pdf"],
          fallback_pdf: "CustomizedOcrPdfLoader",
          fallback_word: "CustomizedOcrDocLoader"
        };
      },

      async setMineruEnabled(enabled) {
        await delay(40);
        parserState.mineru_enabled = !!enabled;
        return this.getParserConfig();
      },

      async getKbTask(kbName) {
        await delay(60);
        var kb = findKb(kbName);
        if (!kb) throw new Error("未找到知识库 " + kbName);
        if (!kb.files.length) return null;
        return {
          task_id: "demo-task",
          knowledge_base_name: kbName,
          kind: "upload",
          status: "done",
          error: "",
          started_at: kb.files[0].create_time || "",
          finished_at: kb.files[kb.files.length - 1].create_time || "",
          demo: true
        };
      },

      async getKbLogs(kbName, fileName) {
        await delay(60);
        var kb = findKb(kbName);
        if (!kb) throw new Error("未找到知识库 " + kbName);
        var file = null;
        for (var i = 0; i < kb.files.length; i += 1) {
          if (kb.files[i].file_name === fileName) file = kb.files[i];
        }
        if (fileName && !file) return { knowledge_base_name: kbName, file_name: fileName, stages: [], logs: [] };
        var when = (file && file.create_time) || "";
        return {
          knowledge_base_name: kbName,
          file_name: fileName || "",
          stages: fileName ? [
            { file_name: fileName, stage: "uploaded", status: "done", duration_ms: 40, error: "", finished_at: when },
            { file_name: fileName, stage: "indexing", status: "done", duration_ms: 860, error: "", finished_at: when },
            { file_name: fileName, stage: "graphrag", status: "done", duration_ms: 120, error: "", finished_at: when }
          ] : [],
          logs: fileName ? [
            { task_id: "demo-task", file_name: fileName, level: "info", message: "（演示）已保存到磁盘，本批保存耗时 40 ms", created_at: when },
            { task_id: "demo-task", file_name: fileName, level: "info", message: "（演示）索引完成，本批索引耗时 860 ms；解析、切分、向量化未单独计时", created_at: when },
            { task_id: "demo-task", file_name: fileName, level: "info", message: "（演示）GraphRAG synced，耗时 120 ms", created_at: when }
          ] : []
        };
      },

      async syncGraph(kbName, fileNames) {
        await delay(220);
        var kb = findKb(kbName);
        if (!kb) throw new Error("未找到知识库 " + kbName);
        var names = fileNames && fileNames.length ? fileNames : kb.files.map(function (item) { return item.file_name; });
        var now = new Date().toISOString().slice(0, 19).replace("T", " ");
        var results = [];
        for (var i = 0; i < names.length; i += 1) {
          var file = null;
          for (var j = 0; j < kb.files.length; j += 1) {
            if (kb.files[j].file_name === names[i]) file = kb.files[j];
          }
          if (!file) throw new Error("未找到文件 " + names[i]);
          var failed = /graphfail|同步失败/i.test(file.file_name);
          file.graphrag_status = failed ? "failed" : "synced";
          file.graphrag_error = failed ? "演示模式模拟的 GraphRAG 同步失败" : "";
          file.graphrag_synced_at = now;
          results.push({
            file_name: file.file_name,
            status: file.graphrag_status,
            error: file.graphrag_error,
            synced_at: now
          });
        }
        return {
          knowledge_base_name: kbName,
          enabled: true,
          auto_sync: true,
          default_knowledge_base: "rag",
          files: results
        };
      },

      async getKbDetail(name) {
        await delay(80);
        var kb = findKb(name);
        if (!kb) throw new Error("未找到知识库 " + name);
        return {
          knowledge_base_name: kb.name,
          vector_store_type: "milvus",
          embed_model: "bge-large-zh",
          file_count: kb.files.length,
          create_time: kb.created_at || "",
          kb_info: ""
        };
      },

      async trace() {
        return { code: 200, msg: "trace disabled in demo", data: null };
      },

      async *chatStream(params) {
        var query = params.query || "";
        var kbName = params.knowledge_base_name || params.kb || DEMO_KB;
        var signal = params.signal;

        if (!findKb(kbName)) throw new Error("未找到知识库 " + kbName);

        await delay(380, signal);
        var topk = Math.max(1, Math.min(50, Number(params.top_k != null ? params.top_k : params.topk) || 10));
        var docs = pickChatDocs(query, kbName).slice(0, topk);
        if (params.return_docs && typeof params.onDocs === "function") {
          params.onDocs(docs, "Vector IP 与 Rerank cross-encoder logit 量纲不可直接比较。（演示）");
        }
        var answer = pickAnswer(query, kbName);
        var cursor = 0;

        while (cursor < answer.length) {
          cursor = Math.min(answer.length, cursor + 3);
          yield answer.slice(0, cursor);
          await delay(16, signal);
        }
        var debug = pickChatDebug(query, kbName, docs, params);
        if (params.return_debug && typeof params.onDebug === "function") {
          params.onDebug(debug);
        }
        chatTraceSeq += 1;
        var traceId = "c-demo-" + Date.now() + "-" + chatTraceSeq;
        var now = new Date();
        var created = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") + "-" +
          String(now.getDate()).padStart(2, "0") + " " + now.toTimeString().slice(0, 8);
        var traceBody = {
          trace_id: traceId,
          run_id: traceId,
          source: "chat",
          kb: kbName,
          query: query,
          strategy: params.strategy || "auto",
          status: "completed",
          created_at: created,
          topk: Math.max(1, Math.min(50, Number(params.top_k != null ? params.top_k : params.topk) || 10)),
          score_threshold: Number(params.score_threshold) || 0,
          history_count: (params.history || []).length,
          timings_ms: debug.timings_ms || { retrieval: 120, generate: 800, total: 920 },
          result: answer,
          generate_error: null,
          docs: docs,
          debug: debug,
          token_usage: debug.generate && debug.generate.usage ? debug.generate.usage : null
        };
        chatPersistedTraces[traceId] = traceBody;
        if (typeof params.onTraceId === "function") {
          params.onTraceId(traceId);
        }
      }
    };
  }

  global.RagMockApi = { create: createMockApi };
})(typeof window !== "undefined" ? window : globalThis);
