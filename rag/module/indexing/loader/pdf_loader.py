import os
import copy
from typing import List, Iterator
import cv2
from PIL import Image
from langchain_core.documents import Document
from langchain_community.document_loaders import UnstructuredFileLoader
from rag.module.indexing.loader.ocr import get_rapid_ocr
import tqdm
import numpy as np
import pymupdf
import re
from wired_table_rec import WiredTableRecognition

# PDF OCR 控制：只对宽高超过页面一定比例（图片宽/页面宽，图片高/页面高）的图片进行 OCR。
# 这样可以避免 PDF 中一些小图片的干扰，提高非扫描版 PDF 处理速度
PDF_OCR_THRESHOLD = (0.6, 0.6)


class CustomizedOcrPdfLoader(UnstructuredFileLoader): # 无表格：只返回一个document对象，有表格：正文（文字+OCR）一个document，所有表格各一个document

    table_enhance: List = None

    def _is_paragraph_end(self, text):
        if text.strip()[-1] in ["。", "？"]:
            return True
        else:
            return False

    def _get_elements(self) -> List:
        def rotate_img(img, angle):
            '''
            img   --image
            angle --rotation angle
            return--rotated img
            '''

            h, w = img.shape[:2] # image shape: [h, w, c]
            rotate_center = (w / 2, h / 2)
            # 获取旋转矩阵
            # 参数1为旋转中心点;
            # 参数2为旋转角度,正值-逆时针旋转;负值-顺时针旋转
            # 参数3为各向同性的比例因子,1.0原图，2.0变成原来的2倍，0.5变成原来的0.5倍
            M = cv2.getRotationMatrix2D(rotate_center, angle, 1.0)
            # 计算图像新边界
            new_w = int(h * np.abs(M[0, 1]) + w * np.abs(M[0, 0])) # M: [[cos, -sin, tx],
            new_h = int(h * np.abs(M[0, 0]) + w * np.abs(M[0, 1])) #     [sin, cos, ty]]
            # 调整旋转矩阵以考虑平移
            M[0, 2] += (new_w - w) / 2
            M[1, 2] += (new_h - h) / 2

            rotated_img = cv2.warpAffine(img, M, (new_w, new_h))
            return rotated_img

        def clip_text_and_table(page):
            resp = "" # 临时存储正在构建的文本段落
            resp_list = [] # 存储所有提取的内容（段落和表格）
            # step 1: 提取表格（text-base）
            tabs = page.find_tables() # 查找页面中的所有表格

            # step 2: 识别文本
            # text_list = []
            # tab_text_list = []
            last_tab_bbox_y1 = page.rect.y0 # 记录上一个表格的底部y坐标，初始为页面顶部
            for tab in tabs: # 遍历所有表格
                tab_bbox = pymupdf.Rect(tab.bbox) # 获取表格的边界框

                top_bbox = page.rect # 创建页面的矩形区域
                top_bbox.y0 = last_tab_bbox_y1 # 从上次处理结束的位置开始
                top_bbox.y1 = tab_bbox.y0 # 到当前表格顶部结束
                text = page.get_text("", clip=top_bbox) # 提取这个区域内的文本 loop1: 页面顶到第一个表格顶部之间的文本, 后面的loop：第一个表格底部到第二个表格顶部的文本
                if text: # 遇到段落结尾才把所有提取到的段落文本内容加到列表
                    for sub_text in text.split("\n"):
                        if not sub_text.strip() or sub_text.strip().isdigit(): continue # 这一行是数字则跳过
                        if self._is_paragraph_end(sub_text): # 这一行是段落结尾，把整个resp放到list里，清空resp
                            resp_list.append(resp + sub_text)
                            resp = ""
                        else:
                            resp += sub_text.strip() # 这一行不是段落结尾，加到resp里面去
                header = tab.header # 获取表格头部信息
                external = header.external # 表头是否在表格外部
                names = header.names # 表头名称列表
                tab_md_text = tab.to_pandas().to_markdown().replace(" ", "").replace("\n", "") # 将表格转换为DataFrame，再转为markdown格式，并移除空格和换行
                if resp: # 最后一个subtext未判定为结尾, resp未被清空
                    resp_list.append(resp + tab_md_text)
                    resp = ""
                else:
                    resp_list.append(tab_md_text) # 额外把markdown版本的表格放到list里

                last_tab_bbox_y1 = tab_bbox.y1 # 更新新起始点，该表格的底部

            # 被最后一个tab切分剩下的文档块，因为每次遍历是上一个表底到这个表顶，会漏最后一段文本
            btm_bbox = page.rect
            btm_bbox.y0 = last_tab_bbox_y1
            text = page.get_text("", clip=btm_bbox)
            # resp += text + "\n"
            if text:
                for sub_text in text.split("\n"):
                    if not sub_text.strip() or sub_text.strip().isdigit(): continue
                    if self._is_paragraph_end(sub_text):
                        resp_list.append(resp + sub_text)
                        resp = ""
                    else:
                        resp += sub_text.strip()

            return resp_list

        def pdf2text(filepath):

            table_rec = WiredTableRecognition() # 表格结构识别
            rapid_ocr = get_rapid_ocr() # 图片文字识别
            doc = pymupdf.open(filepath) # pdf页面解析
            resp = ""
            resp_list = []
            tab_resp_list = []

            b_unit = tqdm.tqdm(total=doc.page_count, desc="CustomizedOcrPdfLoader context page index: 0")
            for i, page in enumerate(doc):
                b_unit.set_description("CustomizedOcrPdfLoader context page index: {}".format(i))
                b_unit.refresh()

                text = page.get_text("") # 直接pdf提取的文本, 按行读取的一个字符串，用\n分隔，所有的文本，但不包括图片
                # resp += text + "\n"
                if text: # 以换行符读取，按段落切分文本，放到列表里
                    for sub_text in text.split("\n"):
                        if not sub_text.strip() or sub_text.strip().isdigit(): continue
                        if self._is_paragraph_end(sub_text):
                            resp_list.append(resp + sub_text)
                            resp = ""
                        else:
                            resp += sub_text.strip()
                    # if resp: resp_list.append(resp)

                # OCR
                img_list = page.get_image_info(xrefs=True) # 获取页面所有的图片
                for img in img_list:
                    if xref := img.get("xref"): # 有实际的嵌入数据
                        bbox = img["bbox"] # 获取图片边界框: x0, y0, x1, y1
                        # 检查图片尺寸是否超过设定的阈值
                        if ((bbox[2] - bbox[0]) / (page.rect.width) < PDF_OCR_THRESHOLD[0]
                                or (bbox[3] - bbox[1]) / (page.rect.height) < PDF_OCR_THRESHOLD[1]):
                            continue
                        pix = pymupdf.Pixmap(doc, xref) # 使用xref从文档提取实际图片
                        samples = pix.samples
                        if int(page.rotation) != 0:  # 如果Page有旋转角度，则旋转图片
                            img_array = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, -1)
                            tmp_img = Image.fromarray(img_array);
                            ori_img = cv2.cvtColor(np.array(tmp_img), cv2.COLOR_RGB2BGR)
                            rot_img = rotate_img(img=ori_img, angle=360 - page.rotation)
                            img_array = cv2.cvtColor(rot_img, cv2.COLOR_RGB2BGR)
                        else:
                            img_array = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, -1)

                        # result, _ = rapid_ocr(img_array)
                        # if result:
                        #     ocr_result = [line[1] for line in result]
                        #     resp += "\n".join(ocr_result)

                        # rapid ocr识别文本内容
                        rapid_ocr_result, _ = rapid_ocr(img_array)
                        if not rapid_ocr_result: continue
                        rapid_ocr_result = [line[1] for line in rapid_ocr_result] # 提取图片中的文本并使用同样的文本处理逻辑
                        for text in rapid_ocr_result:
                            if text.strip().isdigit(): continue
                            if self._is_paragraph_end(text):
                                resp_list.append(resp + text)
                                resp = ""
                            else:
                                resp += text.strip()
                        # if resp: resp_list.append(resp)

                        # TableStructureRec 识别图像中表格
                        table_str, elapse = table_rec(img_array)
                        if table_str:
                            table_ele_index = []
                            for index, t in enumerate(rapid_ocr_result): # 哪些文本属于表格内容，并找到表格内容的起始位置
                                if t in table_str: table_ele_index.append(index)
                            index = min(table_ele_index) if table_ele_index else 0 # 最小索引是表格标题
                            table_name = rapid_ocr_result[:index][-1] if rapid_ocr_result[:index] else "" # 提取表格标题（OCR结果中表格前的最后一行）
                            # print(i, table_name, table_str)
                            tab_resp_list.append([table_name, table_str])

                # table (text-based)
                tabs = page.find_tables() # 找pdf原生表格
                for tab in tabs:
                    header = tab.header
                    external = header.external
                    names = header.names
                    table_name = ""
                    if external:    # 将表名误识别成了feature， # 如果表头在外部，直接用表头作为表格名
                        table_name = "".join(header.names)
                    else:
                        tab_bbox = pymupdf.Rect(tab.bbox) # 从表格上方文本中查找可能的标题
                        top_bbox = page.rect
                        top_bbox.y1 = tab_bbox.y0
                        top_text = page.get_text("", clip=top_bbox)
                        for t in top_text.split("\n")[::-1]: # 从下往上找第一行非空文本
                            if not t.strip(): continue
                            table_name = t
                            break
                        if not table_name and tab_resp_list: # 如果找不到，用之前OCR识别的表格标题
                            table_name = tab_resp_list[-1][0]
                    tab_text = tab.to_pandas().to_markdown(index=False) # 将表格转换为markdown格式
                    tab_text = re.sub(r'-{2,}', '---', tab_text)
                    tab_text = re.sub(r' {2,}', ' ', tab_text)
                    # print("===============================\n")
                    # print(i, external, "\n")
                    # print("表头：", table_name, "\n")
                    # print(names, "\n")
                    # print(tab_text, "\n")
                    # tab_resp_list.append(table_name + "\n" + tab_text)
                    tab_resp_list.append([table_name, tab_text])

                # 更新进度
                b_unit.update(1)
            # return resp
            if tab_resp_list: self.table_enhance = [table_info[0] + "\n" + table_info[1] for table_info in tab_resp_list] # 如果有表格，增强表格信息，标题+正文
            if resp: resp_list.append(resp) # 添加最后一个未完成的段落
            return "\n".join(resp_list) # 返回所有文本

        text = pdf2text(self.file_path)
        from unstructured.partition.text import partition_text
        return partition_text(text=text, **self.unstructured_kwargs) # 使用unstructured库进一步处理提取的文本，纯文本分割成结构化的文档元素: Element: , metadata:{}

    def lazy_load(self) -> Iterator[Document]: # 每次yield一个document
        """Load file."""
        elements = self._get_elements() # 获取已处理的文档元素（文本段落、表格等）
        if self.mode == "single":
            metadata = self._get_metadata() # 获取文档元数据（如文件名、页数等）
            text = "\n\n".join([str(el) for el in elements]) # 将所有元素用双换行连接成一个大文本
            if not self.table_enhance: # 如果没有表格, 只返回一个文档
                yield Document(page_content=text, metadata=metadata)
            else: # 有表格，创建一个文档列表：[主文档] + [每个表格作为一个独立文档]
                for doc in ([Document(page_content=text, metadata=metadata)] + \
                            [Document(page_content=table, metadata=copy.deepcopy(metadata)) for table in self.table_enhance]):
                    yield doc # 逐个yield每个文档
        else:
            raise ValueError(f"mode of {self.mode} not supported.")


if __name__ == "__main__":
    import nltk, os
    nltk.data.path = [os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(__file__))))), "nltk_data")] \
                     + nltk.data.path

    file_path = r"E:\DL_Codes_study\RAG_from_zero\大学生创新创业三年行动计划.pdf"

    loader = CustomizedOcrPdfLoader(
        file_path=file_path)
    docs = loader.load()

    for doc in docs:
        print("\n\n======================================")
        print(doc.page_content)

