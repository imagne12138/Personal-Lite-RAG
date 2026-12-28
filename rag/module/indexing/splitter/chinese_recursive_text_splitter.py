# -*- coding: utf-8 -*-
import re
from typing import List, Optional, Any, Iterable
from langchain.text_splitter import RecursiveCharacterTextSplitter
from langchain_core.documents import Document
from rag.common.utils import nltk, logger


def _split_text_with_regex_from_end(
        text: str, separator: str, keep_separator: bool
) -> List[str]:
    if separator:
        if keep_separator:
            # 根据分隔符对文本进行拆分, 并且保留分隔符
            _splits = re.split(f"({separator})", text) # _splits格式: [文本, 分隔符, 文本, 分隔符, 文本, ...]
            splits = ["".join(i) for i in zip(_splits[0::2], _splits[1::2])] # 将文本和紧随其后的分隔符配对组合
            if len(_splits) % 2 == 1: # 如果还有剩余的文本（最后一段没有分隔符）
                splits += _splits[-1:]
            # splits = [_splits[0]] + splits
        else:
            splits = re.split(separator, text)
    else:
        splits = list(text)
    return [s for s in splits if s != ""]


class ChineseRecursiveTextSplitter(RecursiveCharacterTextSplitter):
    def __init__(
            self,
            separators: Optional[List[str]] = None,
            keep_separator: bool = True,
            is_separator_regex: bool = True,
            **kwargs: Any,
    ) -> None:
        """Create a new TextSplitter."""
        super().__init__(keep_separator=keep_separator, **kwargs)
        self._separators = separators or [
            "\n\n", # 段分隔符
            "\n", # 行分隔符
            "。|！|？", # 中文句末标点
            "\.\s|\!\s|\?\s", # 英文句末标点+空格
            "；|;\s", # 分号
            "，|,\s" # 逗号
        ] # 粒度从大到小
        self._is_separator_regex = is_separator_regex

    def _split_text(self, text: str, separators: List[str]) -> List[str]:
        """Split incoming text and return chunks."""
        final_chunks = []
        # 取最后一个为默认分隔符，剩余为候选分隔符
        separator = separators[-1]
        new_separators = []
        for i, _s in enumerate(separators):
            _separator = _s if self._is_separator_regex else re.escape(_s)
            if _s == "":
                separator = _s
                break
            if re.search(_separator, text): # 从列表开头找到第一个匹配的分隔符（最大粒度开始）
                separator = _s
                new_separators = separators[i + 1:] # 更小粒度的分隔符作为候选
                break

        _separator = separator if self._is_separator_regex else re.escape(separator)
        splits = _split_text_with_regex_from_end(text, _separator, self._keep_separator) # 用选中的分隔符切分文本，返回去了空格的列表

        _good_splits = []
        _separator = "" if self._keep_separator else separator
        for s in splits:
            if self._length_function(s) < self._chunk_size:
                _good_splits.append(s) # chunk够小，暂存
            else:
                if _good_splits: # 合并暂存的足够小的chunk
                    merged_text = self._merge_splits(_good_splits, _separator)
                    final_chunks.extend(merged_text)
                    _good_splits = []
                if not new_separators: # 没有更小的分隔符了, 直接把这个chunk放到列表里
                    final_chunks.append(s)
                else: # 还有更小的分隔符，递归分隔
                    other_info = self._split_text(s, new_separators)
                    final_chunks.extend(other_info)
        if _good_splits:
            merged_text = self._merge_splits(_good_splits, _separator)
            final_chunks.extend(merged_text)
        return [re.sub(r"\n{2,}", "\n", chunk.strip()) for chunk in final_chunks if chunk.strip()!=""]

    def split_documents(self, documents: Iterable[Document]) -> List[Document]: # 前一堆document是文本切分的，后几个是表格的
        """Split documents."""
        texts, metadatas = [], []
        for doc in documents[:1]: # 文本document的所有chunk，后面的document是表格的，不需要切分
            texts.append(doc.page_content)
            metadatas.append(doc.metadata)
        return self.create_documents(texts, metadatas=metadatas) + documents[1:]


if __name__ == "__main__":
    import nltk, os
    nltk.data.path = [os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(__file__))))), "nltk_data")] \
                     + nltk.data.path

    from rag.module.indexing.loader.pdf_loader import CustomizedOcrPdfLoader
    file_path = r"E:\DL_Codes_study\RAG_from_zero\大学生创新创业三年行动计划.pdf"
    loader = CustomizedOcrPdfLoader(
        file_path=file_path)
    docs = loader.load()

    splitter = ChineseRecursiveTextSplitter(chunk_size=800, chunk_overlap=200)
    chunks = splitter.split_documents(docs)
    for i, chunk in enumerate(chunks):
        print("===============================")
        print(i, len(chunk.page_content), chunk.page_content)





