from .doc_loader import CustomizedOcrDocLoader
from .mineru_loader import MinerULoader
from .pdf_loader import CustomizedOcrPdfLoader

LOADER_MAPPING = {
    "CustomizedOcrPdfLoader": [".pdf"],
    # UnstructuredFileLoader: [".pdf", ".txt"],
    "CustomizedOcrDocLoader": [".docx", ".doc"],
    "MinerULoader": [".pdf", ".docx", ".doc"],
}
