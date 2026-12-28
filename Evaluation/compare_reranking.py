#!/usr/bin/env python3
"""
对比有/无重排序的检索效果
从同一个上游文件加载切分开始，比较使用重排序和不使用重排序的检索结果
"""

import argparse
import sys
import os
from typing import List, Tuple, Dict, Any
import numpy as np
from langchain_core.documents import Document

# 添加项目根目录到路径，以便导入模块
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from rag.module.indexing.loader.pdf_loader import CustomizedOcrPdfLoader
from rag.module.indexing.loader.doc_loader import CustomizedOcrDocLoader
from rag.module.indexing.splitter import SPLITER_MAPPING
from rag.module.post_retrieval.reranker import Reranker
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


def init_reranker(model_path: str):
    """初始化重排序模型"""
    import os

    if not os.path.exists(model_path):
        abs_path = os.path.abspath(model_path)
        if not os.path.exists(abs_path):
            print(f"错误: 重排序模型路径不存在: {model_path}")
            return None
        model_path = abs_path

    model_path = os.path.normpath(model_path)
    print(f"加载重排序模型: {model_path}")

    try:
        reranker = Reranker(model_name_or_path=model_path)
        return reranker
    except Exception as e:
        print(f"加载重排序模型失败: {e}")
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


def main():
    parser = argparse.ArgumentParser(description="对比有/无重排序的检索效果")
    parser.add_argument("--file", type=str, required=True, help="输入文档路径（PDF或DOCX）")
    parser.add_argument("--embedding_model", type=str,
                       default="E:/DL_Codes_study/NLP_LLM_codes_and_projects/models/bge-base-zh",
                       help="embedding模型路径")
    parser.add_argument("--reranker_model", type=str,
                       default="E:/DL_Codes_study/NLP_LLM_codes_and_projects/models/bge-reranker-large",
                       help="重排序模型路径")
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

    # 加载重排序模型
    print(f"\n加载重排序模型: {args.reranker_model}")
    reranker = init_reranker(args.reranker_model)
    if reranker is None:
        print("警告: 无法加载重排序模型，将只进行纯embedding检索对比")
        use_reranking = False
    else:
        use_reranking = True
        print("重排序模型加载成功")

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

        # 方法1: 仅使用embedding相似度
        print("方法1: 纯embedding检索...")
        baseline_results = search_with_embedding(query_embedding, doc_embeddings, split_docs, args.final_k)

        # 方法2: 使用重排序
        if use_reranking:
            print("方法2: embedding + 重排序...")
            reranked_results = search_with_reranking(
                query, query_embedding, doc_embeddings, split_docs,
                reranker, args.initial_k, args.final_k
            )
        else:
            print("方法2: 重排序不可用，使用纯embedding检索")
            reranked_results = baseline_results

        # 存储结果
        all_results[query] = {
            'baseline': baseline_results,
            'reranked': reranked_results,
            'baseline_scores': [score for _, score in baseline_results],
            'reranked_scores': [score for _, score in reranked_results],
        }

        # 打印结果对比
        print(f"\n结果对比 (top-{args.final_k}):")
        print("排名 | Baseline (Embedding) | Reranked | 变化")
        print("-" * 60)

        for i in range(args.final_k):
            baseline_doc = baseline_results[i][0] if i < len(baseline_results) else None
            baseline_score = baseline_results[i][1] if i < len(baseline_results) else 0
            reranked_doc = reranked_results[i][0] if i < len(reranked_results) else None
            reranked_score = reranked_results[i][1] if i < len(reranked_results) else 0

            # 检查是否为同一个文档
            if baseline_doc and reranked_doc:
                same_doc = baseline_doc.page_content[:50] == reranked_doc.page_content[:50]
                change = "✓" if same_doc else "✗"
            else:
                change = "N/A"

            print(f"{i+1:2d} | {baseline_score:.4f} | {reranked_score:.4f} | {change}")

    # 7. 计算总体指标
    print("\n" + "=" * 80)
    print("步骤6: 总体指标分析")

    if not all_results:
        print("没有可分析的结果")
        return

    all_metrics = []
    all_overlaps = []

    for query, results in all_results.items():
        baseline_results = results['baseline']
        reranked_results = results['reranked']

        # 计算排名变化指标
        rank_metrics = compute_rank_changes(baseline_results, reranked_results)

        # 计算重叠率
        overlap_metrics = compute_overlap(baseline_results, reranked_results, args.final_k)

        # 存储
        metrics = {
            'query': query[:30] + "..." if len(query) > 30 else query,
            'rank_metrics': rank_metrics,
            'overlap_metrics': overlap_metrics,
            'baseline_avg_score': np.mean(results['baseline_scores']) if results['baseline_scores'] else 0,
            'reranked_avg_score': np.mean(results['reranked_scores']) if results['reranked_scores'] else 0,
        }

        all_metrics.append(metrics)
        all_overlaps.append(overlap_metrics)

    # 打印汇总表格
    print("\n各查询指标汇总:")
    print("查询".ljust(35), "共同文档", "平均排名变化", "Jaccard相似度", "Baseline平均分", "Reranked平均分")
    print("-" * 100)

    for metrics in all_metrics:
        query = metrics['query']
        common_docs = metrics['rank_metrics'].get('common_docs', 0)
        avg_rank_change = metrics['rank_metrics'].get('avg_rank_change', 0)
        jaccard = metrics['overlap_metrics'].get('jaccard_similarity', 0)
        baseline_avg = metrics['baseline_avg_score']
        reranked_avg = metrics['reranked_avg_score']

        print(f"{query:35} {common_docs:8d} {avg_rank_change:12.2f} {jaccard:14.3f} {baseline_avg:15.4f} {reranked_avg:15.4f}")

    # 计算总体平均值
    if all_metrics:
        avg_jaccard = np.mean([m['overlap_metrics'].get('jaccard_similarity', 0) for m in all_metrics])
        avg_baseline_score = np.mean([m['baseline_avg_score'] for m in all_metrics])
        avg_reranked_score = np.mean([m['reranked_avg_score'] for m in all_metrics])

        print("\n" + "=" * 80)
        print("总体统计:")
        print(f"平均Jaccard相似度 (top-{args.final_k}): {avg_jaccard:.3f}")
        print(f"Baseline平均相似度分数: {avg_baseline_score:.4f}")
        print(f"Reranked平均相似度分数: {avg_reranked_score:.4f}")
        print(f"分数变化: {(avg_reranked_score - avg_baseline_score):+.4f}")

        if use_reranking:
            print("\n重排序效果分析:")
            if avg_reranked_score > avg_baseline_score:
                print("✅ 重排序提高了检索结果的质量")
            elif avg_reranked_score < avg_baseline_score:
                print("⚠️  重排序降低了检索结果的质量")
            else:
                print("➖ 重排序对检索结果质量没有明显影响")
        else:
            print("\n⚠️  未使用重排序模型，只进行了Baseline检索")

    # 8. 保存详细结果
    print("\n" + "=" * 80)
    print("步骤7: 保存详细结果")

    output_file = "reranking_comparison_results.txt"
    with open(output_file, 'w', encoding='utf-8') as f:
        f.write("重排序对比实验结果\n")
        f.write("=" * 80 + "\n\n")
        f.write(f"文档: {args.file}\n")
        f.write(f"文档块数量: {len(split_docs)}\n")
        f.write(f"查询数量: {len(queries)}\n")
        f.write(f"Embedding模型: {args.embedding_model}\n")
        f.write(f"重排序模型: {args.reranker_model}\n")
        f.write(f"候选文档数量 (initial_k): {args.initial_k}\n")
        f.write(f"最终返回数量 (final_k): {args.final_k}\n\n")

        for query_idx, (query, results) in enumerate(all_results.items()):
            f.write(f"查询 {query_idx+1}: {query}\n")
            f.write("-" * 40 + "\n")

            f.write("Baseline (纯Embedding) 结果:\n")
            for i, (doc, score) in enumerate(results['baseline']):
                content_preview = doc.page_content[:100] + '...' if len(doc.page_content) > 100 else doc.page_content
                f.write(f"  {i+1}. {score:.4f} - {content_preview}\n")

            f.write("\nReranked (Embedding + 重排序) 结果:\n")
            for i, (doc, score) in enumerate(results['reranked']):
                content_preview = doc.page_content[:100] + '...' if len(doc.page_content) > 100 else doc.page_content
                f.write(f"  {i+1}. {score:.4f} - {content_preview}\n")

            # 计算并写入指标
            rank_metrics = compute_rank_changes(results['baseline'], results['reranked'])
            overlap_metrics = compute_overlap(results['baseline'], results['reranked'], args.final_k)

            f.write("\n指标:\n")
            f.write(f"  Jaccard相似度 (top-{args.final_k}): {overlap_metrics.get('jaccard_similarity', 0):.3f}\n")
            f.write(f"  重叠文档数: {overlap_metrics.get('overlap_count', 0)}\n")
            f.write(f"  平均排名变化: {rank_metrics.get('avg_rank_change', 0):.2f}\n")
            f.write(f"  绝对平均排名变化: {rank_metrics.get('abs_avg_rank_change', 0):.2f}\n")
            f.write(f"  排名提升的文档数: {rank_metrics.get('docs_improved', 0)}\n")
            f.write(f"  排名下降的文档数: {rank_metrics.get('docs_worsened', 0)}\n")
            f.write(f"  排名不变的文档数: {rank_metrics.get('docs_unchanged', 0)}\n\n")

        # 写入总体统计
        if all_metrics:
            f.write("\n" + "=" * 80 + "\n")
            f.write("总体统计\n")
            f.write("-" * 40 + "\n")
            f.write(f"平均Jaccard相似度: {avg_jaccard:.3f}\n")
            f.write(f"Baseline平均分数: {avg_baseline_score:.4f}\n")
            f.write(f"Reranked平均分数: {avg_reranked_score:.4f}\n")
            f.write(f"分数变化: {(avg_reranked_score - avg_baseline_score):+.4f}\n")

    print(f"\n详细结果已保存到: {output_file}")
    print("=" * 80)
    print("分析完成!")


if __name__ == "__main__":
    main()