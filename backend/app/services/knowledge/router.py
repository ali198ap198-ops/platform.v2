"""The tenant's own documents, used by the AI assistant."""

from uuid import UUID

from fastapi import APIRouter, Depends, File, UploadFile
from sqlalchemy.orm import Session

from app.database import get_db
from app.security.dependencies import CurrentUser, require_permission, tenant_id_of
from app.security.permissions import Permission
from app.services.knowledge.document_service import document_service
from app.services.knowledge.models import KnowledgeDocumentDB


router = APIRouter(prefix="/knowledge/documents", tags=["Knowledge"])

knowledge_manager = require_permission(Permission.MANAGE_KNOWLEDGE)


def _summary(document: KnowledgeDocumentDB, with_created: bool = True) -> dict:
    summary = {
        "id": str(document.id),
        "filename": document.filename,
        "status": document.status,
    }
    if with_created:
        summary["created_at"] = document.created_at
    return summary


@router.post("")
async def upload_knowledge_document(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(knowledge_manager),
):
    document = await document_service.upload_document(
        db=db,
        file=file,
        tenant_id=tenant_id_of(user),
        user_id=UUID(user.user_id),
    )

    return _summary(document)


@router.get("")
def list_knowledge_documents(
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(knowledge_manager),
):
    documents = document_service.list_documents(db=db, tenant_id=tenant_id_of(user))

    return [_summary(document) for document in documents]


@router.post("/{document_id}/reindex")
async def reindex_knowledge_document(
    document_id: UUID,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(knowledge_manager),
):
    document = await document_service.reindex_document(
        db=db,
        document_id=document_id,
        tenant_id=tenant_id_of(user),
    )

    return _summary(document, with_created=False)
