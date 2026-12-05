
import pymupdf

class PDFService:

    def extract_text(self, file_path: str) -> str:
        text_parts = []

        with pymupdf.open(file_path) as document:
            for page in document:
                text_parts.append(page.get_text())

        return "\n".join(text_parts).strip()


pdf_service = PDFService()
