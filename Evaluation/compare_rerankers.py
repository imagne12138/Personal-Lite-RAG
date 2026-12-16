#!/usr/bin/env python3
"""
对比不同重排序模型的效果：
1. Baseline: 纯embedding检索
2. BGE Reranker: 基于BGE模型的重排序
3. LLM Reranker: 基于LLM模型的重排序

使用示例:
1. 基本使用:
   python compare_rerankers.py --file /path/to/document.pdf

2. 指定模型路径:
   python compare_rerankers.py --file document.pdf \
     --embedding_model /path/to/bge-base-zh \
     --bge_reranker_model /path/to/bge-reranker-large \
     --llm_reranker_model /path/to/llm-reranker-model

3. 使用查询文件:
   python compare_rerankers.py --file document.pdf --query_file queries.txt

4. 使用FP16加速:
   python compare_rerankers.py --file document.pdf --use_fp16

5. 自定义参数:
   python compare_rerankers.py --file document.pdf \
     --chunk_size 500 --chunk_overlap 50 \
     --initial_k 20 --final_k 5 \
     --splitter ChineseRecursiveTextSplitter
"""

import argparse
import sys
import os
from typing import List, Tuple, Dict, Any, Optional
import numpy as np
from langchain_core.documents import Document

# 添加项目根目录到路径，以便导入模块
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from rag.module.indexing.loader.pdf_loader import CustomizedOcrPdfLoader
from rag.module.indexing.loader.doc_loader import CustomizedOcrDocLoader
from rag.module.indexing.splitter import SPLITER_MAPPING
from rag.module.post_retrieval.reranker import Reranker, LLMReranker
from rag.common.configuration import settings


def load_document(file_path: str) -> List[Document]:
    """加载文档，支持PDF和DOCX格式"""
    ext = os.path.splitext(file_path)[1].lower()
    if ext == '.pdf':
        loader = CustomizedOcrPdfLoader(file_path=file_path)
    elif ext in ['.docx', '.doc']:
        loader = CustomizedOcrDocLoader(file_path=file_path)
    else:
        raise ValueError(f"不支持的文件格式: {ext}，仅支持PDF和DOCX")

    docs = loader.load()
    print(f"加载文档成功，共 {len(docs)} 个原始文档块")
    return docs


def split_documents(docs: List[Document], splitter_name: str = "ChineseRecursiveTextSplitter",
                   chunk_size: int = 500, chunk_overlap: int = 50) -> List[Document]:
    """切分文档为更小的块"""
    if splitter_name not in SPLITER_MAPPING:
        raise ValueError(f"不支持的切分器: {splitter_name}")

    splitter_class = SPLITER_MAPPING[splitter_name]

    # 根据不同切分器类型使用不同的初始化参数
    if splitter_name == "ChineseTextSplitter":
        # ChineseTextSplitter 使用 sentence_size 而不是 chunk_size
        splitter = splitter_class(pdf=False, sentence_size=chunk_size)
    elif splitter_name == "ChineseRecursiveTextSplitter":
        # ChineseRecursiveTextSplitter 使用标准的 chunk_size 和 chunk_overlap
        splitter = splitter_class(chunk_size=chunk_size, chunk_overlap=chunk_overlap)
    else:
        # 其他标准切分器
        splitter = splitter_class(chunk_size=chunk_size, chunk_overlap=chunk_overlap)

    # 使用split_documents方法，它接受Document列表并返回分割后的Document列表
    all_splits = []
    for doc in docs:
        splits = splitter.split_documents([doc])
        all_splits.extend(splits)

    print(f"切分后共 {len(all_splits)} 个文档块")
    return all_splits


def init_embedding_model(model_path: str, model_engine: str = "huggingface"):
    """初始化本地embedding模型"""
    import os

    # 检查模型路径是否存在
    if not os.path.exists(model_path):
        # 尝试使用绝对路径
        abs_path = os.path.abspath(model_path)
        if not os.path.exists(abs_path):
            print(f"错误: 模型路径不存在: {model_path}")
            print(f"绝对路径也不存在: {abs_path}")
            return None
        model_path = abs_path

    # 标准化路径
    model_path = os.path.normpath(model_path)
    print(f"加载embedding模型: {model_path}")

    # 方法1: 直接使用SentenceTransformer加载（最可靠的方式）
    try:
        from sentence_transformers import SentenceTransformer
        import torch

        # 检查是否是本地路径（包含目录分隔符）
        is_local_path = os.path.sep in model_path or '/' in model_path

        if is_local_path:
            print(f"从本地路径加载模型: {model_path}")
            # 对于Windows路径，确保使用正确的格式
            if os.name == 'nt':  # Windows
                # 使用原始路径，不转换斜杠
                model_path = model_path.replace('/', '\\')
            model = SentenceTransformer(model_path, device="cuda" if torch.cuda.is_available() else "cpu")
        else:
            print(f"从HuggingFace加载模型: {model_path}")
            model = SentenceTransformer(model_path, device="cuda" if torch.cuda.is_available() else "cpu")

        # 创建包装器类
        class SentenceTransformerEmbeddings:
            def __init__(self, model):
                self.model = model
                self.normalize_embeddings = True

            def embed_documents(self, texts):
                embeddings = self.model.encode(
                    texts,
                    normalize_embeddings=self.normalize_embeddings,
                    show_progress_bar=False,
                    convert_to_numpy=True
                )
                return embeddings.tolist()

            def embed_query(self, text):
                embedding = self.model.encode(
                    text,
                    normalize_embeddings=self.normalize_embeddings,
                    show_progress_bar=False,
                    convert_to_numpy=True
                )
                return embedding.tolist()

        return SentenceTransformerEmbeddings(model)

    except Exception as e:
        print(f"使用SentenceTransformer加载失败: {e}")
        return None


def init_reranker(model_path: str, reranker_type: str = "bge", use_fp16: bool = False):
    """
    初始化重排序模型

    Args:
        model_path: 模型路径
        reranker_type: 重排序器类型，可选 "bge" 或 "llm"
        use_fp16: 是否使用半精度
    """
    import os

    if not os.path.exists(model_path):
        abs_path = os.path.abspath(model_path)
        if not os.path.exists(abs_path):
            print(f"错误: 重排序模型路径不存在: {model_path}")
            return None
        model_path = abs_path

    model_path = os.path.normpath(model_path)
    print(f"加载{reranker_type.upper()}重排序模型: {model_path}")

    try:
        if reranker_type.lower() == "bge":
            reranker = Reranker(model_name_or_path=model_path, use_fp16=use_fp16)
        elif reranker_type.lower() == "llm":
            reranker = LLMReranker(model_name_or_path=model_path, use_fp16=use_fp16)
        else:
            raise ValueError(f"不支持的reranker类型: {reranker_type}，支持 'bge' 或 'llm'")

        print(f"{reranker_type.upper()}重排序模型加载成功")
        return reranker
    except Exception as e:
        print(f"加载{reranker_type.upper()}重排序模型失败: {e}")
        return None


def cosine_similarity(a: np.ndarray, b: np.ndarray) -> float:
    """计算余弦相似度"""
    return np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b))


def search_with_embedding(query_embedding: np.ndarray, doc_embeddings: np.ndarray,
                         docs: List[Document], k: int = 5) -> List[Tuple[Document, float]]:
    """仅使用embedding相似度检索top-k个文档"""
    similarities = []
    for i, doc_emb in enumerate(doc_embeddings):
        sim = cosine_similarity(query_embedding, doc_emb)
        similarities.append((docs[i], sim))

    # 按相似度降序排序
    similarities.sort(key=lambda x: x[1], reverse=True)
    return similarities[:k]


def search_with_reranking(query: str, query_embedding: np.ndarray, doc_embeddings: np.ndarray,
                         docs: List[Document], reranker, initial_k: int = 20, final_k: int = 5) -> List[Tuple[Document, float]]:
    """
    使用重排序的检索流程：
    1. 先用embedding相似度检索top-initial_k个文档
    2. 用重排序模型对这initial_k个文档重新排序
    3. 取top-final_k个文档
    """
    if reranker is None:
        print("警告: 重排序模型未加载，使用纯embedding检索")
        return search_with_embedding(query_embedding, doc_embeddings, docs, final_k)

    # 第一步：用embedding相似度获取候选文档
    similarities = []
    for i, doc_emb in enumerate(doc_embeddings):
        sim = cosine_similarity(query_embedding, doc_emb)
        similarities.append((docs[i], sim, i))  # 保存索引以便后续使用

    # 按相似度降序排序
    similarities.sort(key=lambda x: x[1], reverse=True)

    # 取top-initial_k个作为候选
    candidates = similarities[:initial_k]
    candidate_docs = [doc for doc, score, idx in candidates]
    candidate_indices = [idx for doc, score, idx in candidates]

    print(f"重排序: 从 {len(docs)} 个文档中选取 top-{initial_k} 个候选文档进行重排序")

    # 第二步：使用重排序模型重新排序
    try:
        # 调用重排序模型的rank方法
        rerank_results = reranker.rank(
            query=query,
            docs=candidate_docs,
            top_k=final_k,
            batch_size=16,
            return_documents=True
        )

        # 转换为统一的格式
        reranked_results = []
        for result in rerank_results:
            doc = result["document"]
            score = result["score"]
            # 找到原始文档的索引
            orig_idx = candidate_indices[candidate_docs.index(doc)]
            reranked_results.append((doc, score, orig_idx))

        # 返回最终的top-final_k结果
        return [(doc, score) for doc, score, idx in reranked_results[:final_k]]

    except Exception as e:
        print(f"重排序过程出错: {e}")
        print("回退到纯embedding检索")
        return [(doc, score) for doc, score, idx in candidates[:final_k]]


def compute_rank_changes(baseline_results: List[Tuple[Document, float]],
                        reranked_results: List[Tuple[Document, float]]) -> Dict[str, Any]:
    """计算排名变化指标"""
    if not baseline_results or not reranked_results:
        return {}

    # 创建文档到排名的映射
    baseline_rank = {}
    for i, (doc, score) in enumerate(baseline_results):
        # 使用文档内容作为唯一标识
        doc_key = doc.page_content[:100]  # 前100个字符作为标识
        baseline_rank[doc_key] = i

    reranked_rank = {}
    for i, (doc, score) in enumerate(reranked_results):
        doc_key = doc.page_content[:100]
        reranked_rank[doc_key] = i

    # 计算共同文档
    common_docs = set(baseline_rank.keys()) & set(reranked_rank.keys())

    if not common_docs:
        return {"common_docs": 0, "metrics": {}}

    # 计算排名变化
    rank_changes = []
    for doc_key in common_docs:
        baseline_idx = baseline_rank[doc_key]
        reranked_idx = reranked_rank[doc_key]
        change = reranked_idx - baseline_idx  # 正数表示排名下降，负数表示排名上升
        rank_changes.append(change)

    # 计算各种指标
    metrics = {
        "common_docs": len(common_docs),
        "avg_rank_change": np.mean(rank_changes) if rank_changes else 0,
        "abs_avg_rank_change": np.mean([abs(c) for c in rank_changes]) if rank_changes else 0,
        "max_rank_change": max(rank_changes) if rank_changes else 0,
        "min_rank_change": min(rank_changes) if rank_changes else 0,
        "docs_improved": sum(1 for c in rank_changes if c < 0),  # 排名上升
        "docs_worsened": sum(1 for c in rank_changes if c > 0),  # 排名下降
        "docs_unchanged": sum(1 for c in rank_changes if c == 0),  # 排名不变
    }

    return metrics


def compute_overlap(baseline_results: List[Tuple[Document, float]],
                   reranked_results: List[Tuple[Document, float]], k: int = 5) -> Dict[str, float]:
    """计算top-k重叠率"""
    # 取前k个文档
    baseline_topk = set()
    for doc, score in baseline_results[:k]:
        doc_key = doc.page_content[:100]
        baseline_topk.add(doc_key)

    reranked_topk = set()
    for doc, score in reranked_results[:k]:
        doc_key = doc.page_content[:100]
        reranked_topk.add(doc_key)

    intersection = baseline_topk & reranked_topk
    union = baseline_topk | reranked_topk

    metrics = {
        "jaccard_similarity": len(intersection) / len(union) if union else 0,
        "overlap_count": len(intersection),
        "baseline_unique": len(baseline_topk - reranked_topk),
        "reranked_unique": len(reranked_topk - baseline_topk),
    }

    return metrics


def compare_three_results(baseline_results: List[Tuple[Document, float]],
                         bge_results: List[Tuple[Document, float]],
                         llm_results: List[Tuple[Document, float]],
                         k: int = 5) -> Dict[str, Any]:
    """对比三个结果的指标"""

    # 计算两两之间的对比
    baseline_vs_bge = compute_rank_changes(baseline_results, bge_results)
    baseline_vs_llm = compute_rank_changes(baseline_results, llm_results)
    bge_vs_llm = compute_rank_changes(bge_results, llm_results)

    # 计算重叠率
    overlap_baseline_bge = compute_overlap(baseline_results, bge_results, k)
    overlap_baseline_llm = compute_overlap(baseline_results, llm_results, k)
    overlap_bge_llm = compute_overlap(bge_results, llm_results, k)

    # 计算平均分数
    baseline_avg_score = np.mean([score for _, score in baseline_results]) if baseline_results else 0
    bge_avg_score = np.mean([score for _, score in bge_results]) if bge_results else 0
    llm_avg_score = np.mean([score for _, score in llm_results]) if llm_results else 0

    # 计算top-k文档的并集
    baseline_topk = set(doc.page_content[:100] for doc, _ in baseline_results[:k])
    bge_topk = set(doc.page_content[:100] for doc, _ in bge_results[:k])
    llm_topk = set(doc.page_content[:100] for doc, _ in llm_results[:k])

    all_topk = baseline_topk | bge_topk | llm_topk

    # 统计每个文档出现在哪些结果中
    doc_appearance = {}
    for doc_key in all_topk:
        appearance = []
        if doc_key in baseline_topk:
            appearance.append("baseline")
        if doc_key in bge_topk:
            appearance.append("bge")
        if doc_key in llm_topk:
            appearance.append("llm")
        doc_appearance[doc_key] = appearance

    # 统计一致性
    all_three = sum(1 for appearances in doc_appearance.values() if len(appearances) == 3)
    any_two = sum(1 for appearances in doc_appearance.values() if len(appearances) == 2)
    only_one = sum(1 for appearances in doc_appearance.values() if len(appearances) == 1)

    return {
        "baseline_vs_bge": baseline_vs_bge,
        "baseline_vs_llm": baseline_vs_llm,
        "bge_vs_llm": bge_vs_llm,
        "overlap_baseline_bge": overlap_baseline_bge,
        "overlap_baseline_llm": overlap_baseline_llm,
        "overlap_bge_llm": overlap_bge_llm,
        "avg_scores": {
            "baseline": baseline_avg_score,
            "bge": bge_avg_score,
            "llm": llm_avg_score
        },
        "topk_consistency": {
            "total_unique_docs": len(all_topk),
            "all_three": all_three,
            "any_two": any_two,
            "only_one": only_one
        }
    }


def main():
    parser = argparse.ArgumentParser(description="对比不同重排序模型的效果")
    parser.add_argument("--file", type=str, required=True, help="输入文档路径（PDF或DOCX）")
    parser.add_argument("--embedding_model", type=str,
                       default="E:/DL_Codes_study/NLP_LLM_codes_and_projects/models/bge-base-zh",
                       help="embedding模型路径")
    parser.add_argument("--bge_reranker_model", type=str,
                       default="E:/DL_Codes_study/NLP_LLM_codes_and_projects/models/bge-reranker-large",
                       help="BGE重排序模型路径")
    parser.add_argument("--llm_reranker_model", type=str,
                       default="E:/DL_Codes_study/NLP_LLM_codes_and_projects/models/llm-reranker-model",
                       help="LLM重排序模型路径")
    parser.add_argument("--use_fp16", action="store_true", help="使用FP16半精度推理")
    parser.add_argument("--queries", type=str, nargs='+', default=[], help="查询语句列表")
    parser.add_argument("--query_file", type=str, help="包含查询语句的文件，每行一个查询")
    parser.add_argument("--chunk_size", type=int, default=500, help="文档切分块大小")
    parser.add_argument("--chunk_overlap", type=int, default=50, help="文档切分重叠大小")
    parser.add_argument("--splitter", type=str, default="ChineseRecursiveTextSplitter", help="文档切分器名称")
    parser.add_argument("--initial_k", type=int, default=20, help="重排序前的候选文档数量")
    parser.add_argument("--final_k", type=int, default=5, help="最终返回的文档数量")

    args = parser.parse_args()

    # 1. 加载文档
    print("=" * 80)
    print("步骤1: 加载文档")
    print(f"文档路径: {args.file}")
    docs = load_document(args.file)

    # 2. 切分文档
    print("\n" + "=" * 80)
    print("步骤2: 切分文档")
    print(f"切分器: {args.splitter}, 块大小: {args.chunk_size}, 重叠大小: {args.chunk_overlap}")
    split_docs = split_documents(docs, args.splitter, args.chunk_size, args.chunk_overlap)

    # 3. 准备查询语句
    queries = args.queries.copy()
    if args.query_file:
        with open(args.query_file, 'r', encoding='utf-8') as f:
            file_queries = [line.strip() for line in f if line.strip()]
            queries.extend(file_queries)

    # 如果没有提供查询，使用文档中的前几个句子作为查询
    if not queries and split_docs:
        # 从文档块中提取前几个句子作为查询
        sample_queries = []
        for doc in split_docs[:3]:
            content = doc.page_content
            # 简单截取前50个字符作为查询
            if len(content) > 50:
                query = content[:50] + "..."
            else:
                query = content
            sample_queries.append(query)
        queries = sample_queries
        print(f"未提供查询语句，使用文档中的前 {len(queries)} 个句子作为查询")

    print(f"共 {len(queries)} 个查询语句:")
    for i, q in enumerate(queries):
        print(f"  {i+1}. {q}")

    # 4. 加载模型
    print("\n" + "=" * 80)
    print("步骤3: 加载模型")

    # 加载embedding模型
    print(f"\n加载embedding模型: {args.embedding_model}")
    embedding_model = init_embedding_model(args.embedding_model)
    if embedding_model is None:
        print("错误: 无法加载embedding模型，退出")
        return

    # 加载BGE重排序模型
    print(f"\n加载BGE重排序模型: {args.bge_reranker_model}")
    bge_reranker = init_reranker(args.bge_reranker_model, "bge", args.use_fp16)
    use_bge_reranking = bge_reranker is not None

    # 加载LLM重排序模型
    print(f"\n加载LLM重排序模型: {args.llm_reranker_model}")
    llm_reranker = init_reranker(args.llm_reranker_model, "llm", args.use_fp16)
    use_llm_reranking = llm_reranker is not None

    if not use_bge_reranking and not use_llm_reranking:
        print("警告: 两个重排序模型都无法加载，将只进行纯embedding检索")

    # 5. 计算文档embedding
    print("\n" + "=" * 80)
    print("步骤4: 计算文档embedding")
    print("计算文档embedding...")
    texts = [doc.page_content for doc in split_docs]
    doc_embeddings = np.array(embedding_model.embed_documents(texts))
    print(f"文档embedding形状: {doc_embeddings.shape}")

    # 6. 执行对比实验
    print("\n" + "=" * 80)
    print("步骤5: 执行对比实验")

    all_results = {}

    for query_idx, query in enumerate(queries):
        print(f"\n--- 查询 {query_idx+1}: {query[:50]}... ---")

        # 计算查询embedding
        query_embedding = np.array(embedding_model.embed_query(query))

        # 方法1: 仅使用embedding相似度 (Baseline)
        print("方法1: 纯embedding检索 (Baseline)...")
        baseline_results = search_with_embedding(query_embedding, doc_embeddings, split_docs, args.final_k)

        # 方法2: 使用BGE重排序
        bge_results = None
        if use_bge_reranking:
            print("方法2: embedding + BGE重排序...")
            bge_results = search_with_reranking(
                query, query_embedding, doc_embeddings, split_docs,
                bge_reranker, args.initial_k, args.final_k
            )
        else:
            print("方法2: BGE重排序不可用，使用纯embedding检索")
            bge_results = baseline_results

        # 方法3: 使用LLM重排序
        llm_results = None
        if use_llm_reranking:
            print("方法3: embedding + LLM重排序...")
            llm_results = search_with_reranking(
                query, query_embedding, doc_embeddings, split_docs,
                llm_reranker, args.initial_k, args.final_k
            )
        else:
            print("方法3: LLM重排序不可用，使用纯embedding检索")
            llm_results = baseline_results

        # 对比三个结果
        comparison_metrics = compare_three_results(baseline_results, bge_results, llm_results, args.final_k)

        # 存储结果
        all_results[query] = {
            'baseline': baseline_results,
            'bge': bge_results,
            'llm': llm_results,
            'comparison_metrics': comparison_metrics,
            'baseline_scores': [score for _, score in baseline_results],
            'bge_scores': [score for _, score in bge_results],
            'llm_scores': [score for _, score in llm_results],
        }

        # 打印结果对比
        print(f"\n结果对比 (top-{args.final_k}):")
        print("排名 | Baseline (Embedding) | BGE Reranked | LLM Reranked")
        print("-" * 80)

        for i in range(args.final_k):
            baseline_doc = baseline_results[i][0] if i < len(baseline_results) else None
            baseline_score = baseline_results[i][1] if i < len(baseline_results) else 0
            bge_doc = bge_results[i][0] if i < len(bge_results) else None
            bge_score = bge_results[i][1] if i < len(bge_results) else 0
            llm_doc = llm_results[i][0] if i < len(llm_results) else None
            llm_score = llm_results[i][1] if i < len(llm_results) else 0

            # 检查文档是否相同
            baseline_preview = baseline_doc.page_content[:30] if baseline_doc else "N/A"
            bge_preview = bge_doc.page_content[:30] if bge_doc else "N/A"
            llm_preview = llm_doc.page_content[:30] if llm_doc else "N/A"

            same_baseline_bge = baseline_preview == bge_preview if baseline_doc and bge_doc else False
            same_baseline_llm = baseline_preview == llm_preview if baseline_doc and llm_doc else False
            same_bge_llm = bge_preview == llm_preview if bge_doc and llm_doc else False

            print(f"{i+1:2d} | {baseline_score:.4f} | {bge_score:.4f} | {llm_score:.4f}")

        # 打印指标
        print(f"\n对比指标:")
        print(f"平均分数 - Baseline: {comparison_metrics['avg_scores']['baseline']:.4f}, "
              f"BGE: {comparison_metrics['avg_scores']['bge']:.4f}, "
              f"LLM: {comparison_metrics['avg_scores']['llm']:.4f}")

        print(f"Top-{args.final_k}一致性: "
              f"三者一致: {comparison_metrics['topk_consistency']['all_three']}, "
              f"两者一致: {comparison_metrics['topk_consistency']['any_two']}, "
              f"唯一: {comparison_metrics['topk_consistency']['only_one']}")

        print(f"Jaccard相似度 - Baseline vs BGE: {comparison_metrics['overlap_baseline_bge']['jaccard_similarity']:.3f}, "
              f"Baseline vs LLM: {comparison_metrics['overlap_baseline_llm']['jaccard_similarity']:.3f}, "
              f"BGE vs LLM: {comparison_metrics['overlap_bge_llm']['jaccard_similarity']:.3f}")

    # 7. 计算总体指标
    print("\n" + "=" * 80)
    print("步骤6: 总体指标分析")

    if not all_results:
        print("没有可分析的结果")
        return

    all_comparisons = []
    all_avg_scores_baseline = []
    all_avg_scores_bge = []
    all_avg_scores_llm = []
    all_jaccard_baseline_bge = []
    all_jaccard_baseline_llm = []
    all_jaccard_bge_llm = []

    for query, results in all_results.items():
        comparison = results['comparison_metrics']
        all_comparisons.append(comparison)

        all_avg_scores_baseline.append(comparison['avg_scores']['baseline'])
        all_avg_scores_bge.append(comparison['avg_scores']['bge'])
        all_avg_scores_llm.append(comparison['avg_scores']['llm'])

        all_jaccard_baseline_bge.append(comparison['overlap_baseline_bge']['jaccard_similarity'])
        all_jaccard_baseline_llm.append(comparison['overlap_baseline_llm']['jaccard_similarity'])
        all_jaccard_bge_llm.append(comparison['overlap_bge_llm']['jaccard_similarity'])

    # 计算总体平均值
    avg_baseline_score = np.mean(all_avg_scores_baseline) if all_avg_scores_baseline else 0
    avg_bge_score = np.mean(all_avg_scores_bge) if all_avg_scores_bge else 0
    avg_llm_score = np.mean(all_avg_scores_llm) if all_avg_scores_llm else 0

    avg_jaccard_baseline_bge = np.mean(all_jaccard_baseline_bge) if all_jaccard_baseline_bge else 0
    avg_jaccard_baseline_llm = np.mean(all_jaccard_baseline_llm) if all_jaccard_baseline_llm else 0
    avg_jaccard_bge_llm = np.mean(all_jaccard_bge_llm) if all_jaccard_bge_llm else 0

    # 打印汇总表格
    print("\n各查询平均分数汇总:")
    print("查询".ljust(35), "Baseline", "BGE", "LLM", "BGE变化", "LLM变化")
    print("-" * 100)

    for query, results in all_results.items():
        query_short = query[:30] + "..." if len(query) > 30 else query
        baseline_avg = results['comparison_metrics']['avg_scores']['baseline']
        bge_avg = results['comparison_metrics']['avg_scores']['bge']
        llm_avg = results['comparison_metrics']['avg_scores']['llm']
        bge_change = bge_avg - baseline_avg
        llm_change = llm_avg - baseline_avg

        print(f"{query_short:35} {baseline_avg:8.4f} {bge_avg:8.4f} {llm_avg:8.4f} {bge_change:+8.4f} {llm_change:+8.4f}")

    print("\n" + "=" * 80)
    print("总体统计:")
    print(f"平均分数 - Baseline: {avg_baseline_score:.4f}, BGE: {avg_bge_score:.4f}, LLM: {avg_llm_score:.4f}")
    print(f"分数变化 - BGE vs Baseline: {avg_bge_score - avg_baseline_score:+.4f}, "
          f"LLM vs Baseline: {avg_llm_score - avg_baseline_score:+.4f}, "
          f"LLM vs BGE: {avg_llm_score - avg_bge_score:+.4f}")

    print(f"\n平均Jaccard相似度 (top-{args.final_k}):")
    print(f"  Baseline vs BGE: {avg_jaccard_baseline_bge:.3f}")
    print(f"  Baseline vs LLM: {avg_jaccard_baseline_llm:.3f}")
    print(f"  BGE vs LLM: {avg_jaccard_bge_llm:.3f}")

    # 效果分析
    print("\n效果分析:")
    if use_bge_reranking:
        if avg_bge_score > avg_baseline_score:
            print("✅ BGE重排序提高了检索结果的质量")
        elif avg_bge_score < avg_baseline_score:
            print("⚠️  BGE重排序降低了检索结果的质量")
        else:
            print("➖ BGE重排序对检索结果质量没有明显影响")

    if use_llm_reranking:
        if avg_llm_score > avg_baseline_score:
            print("✅ LLM重排序提高了检索结果的质量")
        elif avg_llm_score < avg_baseline_score:
            print("⚠️  LLM重排序降低了检索结果的质量")
        else:
            print("➖ LLM重排序对检索结果质量没有明显影响")

    if use_bge_reranking and use_llm_reranking:
        if avg_llm_score > avg_bge_score:
            print("✅ LLM重排序优于BGE重排序")
        elif avg_llm_score < avg_bge_score:
            print("⚠️  BGE重排序优于LLM重排序")
        else:
            print("➖ LLM和BGE重排序效果相当")

    # 8. 保存详细结果
    print("\n" + "=" * 80)
    print("步骤7: 保存详细结果")

    output_file = "rerankers_comparison_results.txt"
    with open(output_file, 'w', encoding='utf-8') as f:
        f.write("重排序模型对比实验结果\n")
        f.write("=" * 80 + "\n\n")
        f.write(f"文档: {args.file}\n")
        f.write(f"文档块数量: {len(split_docs)}\n")
        f.write(f"查询数量: {len(queries)}\n")
        f.write(f"Embedding模型: {args.embedding_model}\n")
        f.write(f"BGE重排序模型: {args.bge_reranker_model}\n")
        f.write(f"LLM重排序模型: {args.llm_reranker_model}\n")
        f.write(f"候选文档数量 (initial_k): {args.initial_k}\n")
        f.write(f"最终返回数量 (final_k): {args.final_k}\n")
        f.write(f"使用FP16: {args.use_fp16}\n\n")

        for query_idx, (query, results) in enumerate(all_results.items()):
            f.write(f"查询 {query_idx+1}: {query}\n")
            f.write("-" * 80 + "\n")

            # Baseline结果
            f.write("Baseline (纯Embedding) 结果:\n")
            for i, (doc, score) in enumerate(results['baseline']):
                content_preview = doc.page_content[:100] + '...' if len(doc.page_content) > 100 else doc.page_content
                f.write(f"  {i+1}. {score:.4f} - {content_preview}\n")

            # BGE重排序结果
            f.write("\nBGE重排序结果:\n")
            for i, (doc, score) in enumerate(results['bge']):
                content_preview = doc.page_content[:100] + '...' if len(doc.page_content) > 100 else doc.page_content
                f.write(f"  {i+1}. {score:.4f} - {content_preview}\n")

            # LLM重排序结果
            f.write("\nLLM重排序结果:\n")
            for i, (doc, score) in enumerate(results['llm']):
                content_preview = doc.page_content[:100] + '...' if len(doc.page_content) > 100 else doc.page_content
                f.write(f"  {i+1}. {score:.4f} - {content_preview}\n")

            # 写入指标
            comparison = results['comparison_metrics']
            f.write("\n对比指标:\n")
            f.write(f"  平均分数 - Baseline: {comparison['avg_scores']['baseline']:.4f}, "
                   f"BGE: {comparison['avg_scores']['bge']:.4f}, "
                   f"LLM: {comparison['avg_scores']['llm']:.4f}\n")

            f.write(f"  Jaccard相似度 (top-{args.final_k}):\n")
            f.write(f"    Baseline vs BGE: {comparison['overlap_baseline_bge']['jaccard_similarity']:.3f}\n")
            f.write(f"    Baseline vs LLM: {comparison['overlap_baseline_llm']['jaccard_similarity']:.3f}\n")
            f.write(f"    BGE vs LLM: {comparison['overlap_bge_llm']['jaccard_similarity']:.3f}\n")

            f.write(f"  Top-{args.final_k}一致性:\n")
            f.write(f"    三者一致: {comparison['topk_consistency']['all_three']}\n")
            f.write(f"    两者一致: {comparison['topk_consistency']['any_two']}\n")
            f.write(f"    唯一: {comparison['topk_consistency']['only_one']}\n")

            # 排名变化指标
            if comparison['baseline_vs_bge'].get('common_docs', 0) > 0:
                f.write(f"\n  Baseline vs BGE 排名变化:\n")
                f.write(f"    平均排名变化: {comparison['baseline_vs_bge'].get('avg_rank_change', 0):.2f}\n")
                f.write(f"    排名提升: {comparison['baseline_vs_bge'].get('docs_improved', 0)}, "
                       f"排名下降: {comparison['baseline_vs_bge'].get('docs_worsened', 0)}, "
                       f"排名不变: {comparison['baseline_vs_bge'].get('docs_unchanged', 0)}\n")

            if comparison['baseline_vs_llm'].get('common_docs', 0) > 0:
                f.write(f"\n  Baseline vs LLM 排名变化:\n")
                f.write(f"    平均排名变化: {comparison['baseline_vs_llm'].get('avg_rank_change', 0):.2f}\n")
                f.write(f"    排名提升: {comparison['baseline_vs_llm'].get('docs_improved', 0)}, "
                       f"排名下降: {comparison['baseline_vs_llm'].get('docs_worsened', 0)}, "
                       f"排名不变: {comparison['baseline_vs_llm'].get('docs_unchanged', 0)}\n")

            f.write("\n")

        # 写入总体统计
        f.write("\n" + "=" * 80 + "\n")
        f.write("总体统计\n")
        f.write("-" * 80 + "\n")
        f.write(f"平均分数 - Baseline: {avg_baseline_score:.4f}, BGE: {avg_bge_score:.4f}, LLM: {avg_llm_score:.4f}\n")
        f.write(f"分数变化 - BGE vs Baseline: {avg_bge_score - avg_baseline_score:+.4f}, "
               f"LLM vs Baseline: {avg_llm_score - avg_baseline_score:+.4f}, "
               f"LLM vs BGE: {avg_llm_score - avg_bge_score:+.4f}\n")

        f.write(f"\n平均Jaccard相似度 (top-{args.final_k}):\n")
        f.write(f"  Baseline vs BGE: {avg_jaccard_baseline_bge:.3f}\n")
        f.write(f"  Baseline vs LLM: {avg_jaccard_baseline_llm:.3f}\n")
        f.write(f"  BGE vs LLM: {avg_jaccard_bge_llm:.3f}\n")

    print(f"\n详细结果已保存到: {output_file}")
    print("=" * 80)
    print("分析完成!")


if __name__ == "__main__":
    main()