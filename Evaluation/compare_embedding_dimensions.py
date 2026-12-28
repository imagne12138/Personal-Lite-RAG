#!/usr/bin/env python3
"""
对比不同维度embedding模型对RAG检索效果的影响
从同一个上游文件加载切分开始，比较不同维度embedding的检索结果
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
from rag.connector.embedding.local_embedding import LocalEmbeddings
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

        # 方法2: 尝试使用LocalEmbeddings
        try:
            print("尝试使用LocalEmbeddings...")
            return LocalEmbeddings(model_name_or_path=model_path, model_engine=model_engine)
        except Exception as e2:
            print(f"使用LocalEmbeddings也失败: {e2}")

            # 方法3: 尝试使用HuggingFaceEmbeddings，添加local_files_only参数
            try:
                from langchain_community.embeddings import HuggingFaceEmbeddings, HuggingFaceBgeEmbeddings
                import torch

                model_kwargs = {
                    "device": "cuda" if torch.cuda.is_available() else "cpu",
                    "local_files_only": True  # 强制从本地加载
                }
                encode_kwargs = {"normalize_embeddings": True}

                # 判断是否为BGE模型
                if 'bge' in model_path.lower():
                    embeddings = HuggingFaceBgeEmbeddings(
                        model_name=model_path,
                        model_kwargs=model_kwargs,
                        encode_kwargs=encode_kwargs,
                    )
                else:
                    embeddings = HuggingFaceEmbeddings(
                        model_name=model_path,
                        model_kwargs=model_kwargs,
                        encode_kwargs=encode_kwargs,
                    )

                # 创建包装器
                class EmbeddingWrapper:
                    def __init__(self, embeddings):
                        self.embeddings = embeddings

                    def embed_documents(self, docs):
                        return self.embeddings.embed_documents(docs)

                    def embed_query(self, query):
                        return self.embeddings.embed_query(query)

                wrapper = EmbeddingWrapper(embeddings)
                return wrapper

            except Exception as e3:
                print(f"所有加载方法都失败: {e3}")
                return None


def compute_embeddings(embedding_model: LocalEmbeddings, docs: List[Document]) -> np.ndarray:
    """计算文档块的embedding向量"""
    texts = [doc.page_content for doc in docs]
    embeddings = embedding_model.embed_documents(texts)
    return np.array(embeddings)


def compute_query_embedding(embedding_model: LocalEmbeddings, query: str) -> np.ndarray:
    """计算查询的embedding向量"""
    return np.array(embedding_model.embed_query(query))


def cosine_similarity(a: np.ndarray, b: np.ndarray) -> float:
    """计算余弦相似度"""
    return np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b))


def search_top_k(query_embedding: np.ndarray, doc_embeddings: np.ndarray, docs: List[Document], k: int = 5) -> List[Tuple[Document, float]]:
    """检索top-k个最相似的文档块"""
    similarities = []
    for i, doc_emb in enumerate(doc_embeddings):
        sim = cosine_similarity(query_embedding, doc_emb)
        similarities.append((docs[i], sim))

    # 按相似度降序排序
    similarities.sort(key=lambda x: x[1], reverse=True)
    return similarities[:k]


def evaluate_queries(embedding_model: LocalEmbeddings, doc_embeddings: np.ndarray, docs: List[Document],
                    queries: List[str], k: int = 5) -> Dict[str, Any]:
    """评估一组查询的检索效果"""
    results = {}
    for query in queries:
        query_embedding = compute_query_embedding(embedding_model, query)
        top_k = search_top_k(query_embedding, doc_embeddings, docs, k)

        results[query] = {
            'top_k': [(doc.page_content[:100] + '...' if len(doc.page_content) > 100 else doc.page_content, score)
                     for doc, score in top_k],
            'scores': [score for _, score in top_k],
            'avg_score': np.mean([score for _, score in top_k]),
            'max_score': max([score for _, score in top_k]) if top_k else 0
        }

    return results


def main():
    parser = argparse.ArgumentParser(description="对比不同维度embedding模型对RAG检索效果的影响")
    parser.add_argument("--file", type=str, required=True, help="输入文档路径（PDF或DOCX）")
    parser.add_argument("--models", type=str, nargs='+', default=[
        "E:/DL_Codes_study/NLP_LLM_codes_and_projects/models/bge-small-zh",
        "E:/DL_Codes_study/NLP_LLM_codes_and_projects/models/bge-base-zh",
        "E:/DL_Codes_study/NLP_LLM_codes_and_projects/models/bge-large-zh"
    ], help="embedding模型路径列表")
    parser.add_argument("--model_names", type=str, nargs='+', default=[
        "bge-small-zh (512维)", "bge-base-zh (768维)", "bge-large-zh (1024维)"
    ], help="模型显示名称")
    parser.add_argument("--queries", type=str, nargs='+', default=[], help="查询语句列表")
    parser.add_argument("--query_file", type=str, help="包含查询语句的文件，每行一个查询")
    parser.add_argument("--chunk_size", type=int, default=500, help="文档切分块大小")
    parser.add_argument("--chunk_overlap", type=int, default=50, help="文档切分重叠大小")
    parser.add_argument("--splitter", type=str, default="ChineseRecursiveTextSplitter", help="文档切分器名称")
    parser.add_argument("--top_k", type=int, default=5, help="检索返回的top-k结果数量")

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

    # 4. 对比不同模型
    print("\n" + "=" * 80)
    print("步骤3: 对比不同维度的embedding模型")

    if len(args.models) != len(args.model_names):
        print("错误: models和model_names数量不一致")
        return

    all_results = {}

    for model_path, model_name in zip(args.models, args.model_names):
        print(f"\n--- 测试模型: {model_name} ---")
        print(f"模型路径: {model_path}")

        if not os.path.exists(model_path):
            print(f"警告: 模型路径不存在: {model_path}")
            continue

        # 初始化embedding模型
        embedding_model = init_embedding_model(model_path)
        if embedding_model is None:
            print(f"错误: 无法加载模型: {model_path}")
            continue

        # 计算文档embedding
        print("计算文档embedding...")
        doc_embeddings = compute_embeddings(embedding_model, split_docs)
        print(f"文档embedding形状: {doc_embeddings.shape}")

        # 评估查询
        print("评估查询检索效果...")
        results = evaluate_queries(embedding_model, doc_embeddings, split_docs, queries, args.top_k)

        all_results[model_name] = {
            'results': results,
            'embedding_dim': doc_embeddings.shape[1],
            'doc_embeddings_shape': doc_embeddings.shape
        }

        # 打印每个查询的top-1结果
        print(f"\n{model_name} 检索结果 (top-1):")
        for query in queries:
            top1_content, top1_score = results[query]['top_k'][0]
            print(f"  查询: {query[:50]}...")
            print(f"    最相关文档: {top1_content}")
            print(f"    相似度: {top1_score:.4f}")

    # 5. 结果对比
    print("\n" + "=" * 80)
    print("步骤4: 结果对比分析")

    print("\n各模型embedding维度:")
    for model_name, data in all_results.items():
        print(f"  {model_name}: {data['embedding_dim']} 维")

    print("\n各查询在不同模型下的top-1相似度对比:")
    print("查询\t\t" + "\t".join(all_results.keys()))
    for query in queries:
        row = [query[:20] + "..."]
        for model_name in all_results.keys():
            top1_score = all_results[model_name]['results'][query]['scores'][0]
            row.append(f"{top1_score:.4f}")
        print("\t".join(row))

    print("\n各模型平均top-1相似度:")
    for model_name, data in all_results.items():
        avg_top1 = np.mean([data['results'][q]['scores'][0] for q in queries])
        print(f"  {model_name}: {avg_top1:.4f}")

    print("\n" + "=" * 80)
    print("分析完成!")

    # 保存结果到文件
    output_file = "embedding_comparison_results.txt"
    with open(output_file, 'w', encoding='utf-8') as f:
        f.write("Embedding维度对比实验结果\n")
        f.write("=" * 80 + "\n\n")
        f.write(f"文档: {args.file}\n")
        f.write(f"文档块数量: {len(split_docs)}\n")
        f.write(f"查询数量: {len(queries)}\n\n")

        for model_name, data in all_results.items():
            f.write(f"模型: {model_name} ({data['embedding_dim']}维)\n")
            f.write("-" * 40 + "\n")
            for query in queries:
                f.write(f"查询: {query}\n")
                for i, (content, score) in enumerate(data['results'][query]['top_k']):
                    f.write(f"  Top-{i+1}: {score:.4f} - {content}\n")
                f.write("\n")

        f.write("\n汇总对比:\n")
        f.write("查询\t\t" + "\t".join(all_results.keys()) + "\n")
        for query in queries:
            row = [query[:20] + "..."]
            for model_name in all_results.keys():
                top1_score = all_results[model_name]['results'][query]['scores'][0]
                row.append(f"{top1_score:.4f}")
            f.write("\t".join(row) + "\n")

    print(f"\n详细结果已保存到: {output_file}")


if __name__ == "__main__":
    main()