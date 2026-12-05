import uuid
from pathlib import Path

from fastapi import HTTPException, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.services.knowledge.models import KnowledgeDocumentDB
from app.services.knowledge.pdf_service import pdf_service
from app.services.knowledge.indexing_service import indexing_service


STORAGE_DIR = settings.STORAGE_DIR / "knowledge"
MAX_FILE_SIZE = 20 * 1024 * 1024


class DocumentService:

    async def upload_document(
        self,
        db: Session,
        file: UploadFile,
        tenant_id: uuid.UUID,
        user_id: uuid.UUID,
    ) -> KnowledgeDocumentDB:

        if not file.filename or not file.filename.lower().endswith(".pdf"):
            raise HTTPException(
                status_code=400,
                detail="Endast PDF-filer tillåts.",
            )

        if file.content_type != "application/pdf":
            raise HTTPException(
                status_code=400,
                detail="Ogiltig filtyp.",
            )

        content = await file.read(MAX_FILE_SIZE + 1)

        if len(content) > MAX_FILE_SIZE:
            raise HTTPException(
                status_code=413,
                detail="Filen får vara högst 20 MB.",
            )

        if not content.startswith(b"%PDF-"):
            raise HTTPException(
                status_code=400,
                detail="Filen är inte en giltig PDF.",
            )

        tenant_dir = STORAGE_DIR / str(tenant_id)
        tenant_dir.mkdir(parents=True, exist_ok=True)

        document_id = uuid.uuid4()
        storage_path = tenant_dir / f"{document_id}.pdf"

        try:
            storage_path.write_bytes(content)

            extracted_text = pdf_service.extract_text(str(storage_path))

            if not extracted_text:
                raise HTTPException(
                    status_code=400,
                    detail="PDF-filen innehåller ingen extraherbar text.",
                )

            document = KnowledgeDocumentDB(
                id=document_id,
                tenant_id=tenant_id,
                uploaded_by=user_id,
                filename=Path(file.filename).name,
                storage_path=str(storage_path),
                extracted_text=extracted_text,
                status="processing",
            )

            db.add(document)
            db.commit()
            db.refresh(document)

        except HTTPException:
            db.rollback()
            storage_path.unlink(missing_ok=True)
            raise

        except Exception:
            db.rollback()
            storage_path.unlink(missing_ok=True)
            raise

        try:
            await indexing_service.index_document(
                db=db,
                document_id=document.id,
                tenant_id=tenant_id,
                text=extracted_text,
            )

            document.status = "processed"
            db.commit()
            db.refresh(document)

        except Exception:
            db.rollback()

            failed_document = db.scalar(
                select(KnowledgeDocumentDB).where(
                    KnowledgeDocumentDB.id == document_id,
                    KnowledgeDocumentDB.tenant_id == tenant_id,
                )
            )

            if failed_document:
                failed_document.status = "failed"
                db.commit()

        return db.scalar(
            select(KnowledgeDocumentDB).where(
                KnowledgeDocumentDB.id == document_id,
                KnowledgeDocumentDB.tenant_id == tenant_id,
            )
        )

    def list_documents(
        self,
        db: Session,
        tenant_id: uuid.UUID,
    ) -> list[KnowledgeDocumentDB]:

        query = (
            select(KnowledgeDocumentDB)
            .where(KnowledgeDocumentDB.tenant_id == tenant_id)
            .order_by(KnowledgeDocumentDB.created_at.desc())
        )

        return list(db.scalars(query).all())

    async def reindex_document(
        self,
        db: Session,
        document_id: uuid.UUID,
        tenant_id: uuid.UUID,
    ) -> KnowledgeDocumentDB:

        document = db.scalar(
            select(KnowledgeDocumentDB).where(
                KnowledgeDocumentDB.id == document_id,
                KnowledgeDocumentDB.tenant_id == tenant_id,
            )
        )

        if document is None:
            raise HTTPException(
                status_code=404,
                detail="Dokumentet hittades inte.",
            )

        if not document.extracted_text:
            raise HTTPException(
                status_code=400,
                detail="Dokumentet saknar extraherbar text.",
            )

        document.status = "processing"
        db.commit()

        try:
            await indexing_service.index_document(
                db=db,
                document_id=document.id,
                tenant_id=tenant_id,
                text=document.extracted_text,
            )

            document.status = "processed"
            db.commit()
            db.refresh(document)

        except Exception as error:
            db.rollback()

            document = db.scalar(
                select(KnowledgeDocumentDB).where(
                    KnowledgeDocumentDB.id == document_id,
                    KnowledgeDocumentDB.tenant_id == tenant_id,
                )
            )

            if document:
                document.status = "failed"
                db.commit()

            raise HTTPException(
                status_code=503,
                detail="Dokumentet kunde inte indexeras.",
            ) from error

        return document


document_service = DocumentService()