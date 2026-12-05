import uuid

from app.services.knowledge.document_service import document_service
from app.services.knowledge.models import KnowledgeDocumentDB
from app.tenants.db_models import TenantDB
from app.security.models import UserDB


def create_tenant(db, name):
    tenant = TenantDB(
        id=uuid.uuid4(),
        name=name,
        slug=f"{name.lower()}-{uuid.uuid4().hex[:8]}",
        is_active=True,
    )

    db.add(tenant)
    db.commit()
    db.refresh(tenant)

    return tenant

def create_user(db, tenant_id):
    user = UserDB(
        id=uuid.uuid4(),
        email=f"{uuid.uuid4().hex}@example.com",
        hashed_password="test-password",
        role="technician",
        tenant_id=tenant_id,
        is_active=True,
    )

    db.add(user)
    db.commit()
    db.refresh(user)

    return user

def create_document(db, tenant_id, user_id, filename):
    document = KnowledgeDocumentDB(
        id=uuid.uuid4(),
        tenant_id=tenant_id,
        uploaded_by=user_id,
        filename=filename,
        storage_path=f"storage/{filename}",
        extracted_text="Test content",
        status="indexed",
    )

    db.add(document)
    db.commit()
    db.refresh(document)

    return document


def test_list_documents_only_returns_current_tenants_documents(db_session):
    tenant_a = create_tenant(db_session, "Tenant A")
    tenant_b = create_tenant(db_session, "Tenant B")

    user_a = create_user(db_session, tenant_a.id)
    user_b = create_user(db_session, tenant_b.id)

    create_document(db_session, tenant_a.id, user_a.id, "tenant_a.pdf")
    create_document(db_session, tenant_b.id, user_b.id, "tenant_b.pdf")

    documents = document_service.list_documents(
        db=db_session,
        tenant_id=tenant_a.id,
    )

    assert len(documents) == 1
    assert documents[0].filename == "tenant_a.pdf"


def test_list_documents_returns_empty_for_tenant_without_documents(db_session):
    tenant = create_tenant(db_session, "Empty Tenant")

    documents = document_service.list_documents(
        db=db_session,
        tenant_id=tenant.id,
    )

    assert documents == []

import pytest
from fastapi import HTTPException

from app.services.knowledge.indexing_service import indexing_service

@pytest.mark.asyncio
async def test_reindex_document_only_accesses_own_tenant(
    db_session,
    monkeypatch,
):
    tenant_a = create_tenant(db_session, "Reindex Tenant A")
    tenant_b = create_tenant(db_session, "Reindex Tenant B")

    user_a = create_user(db_session, tenant_a.id)

    document = create_document(
        db_session,
        tenant_a.id,
        user_a.id,
        "reindex.pdf",
    )

    async def fake_index_document(**kwargs):
        assert kwargs["tenant_id"] == tenant_a.id
        assert kwargs["document_id"] == document.id

    monkeypatch.setattr(
        indexing_service,
        "index_document",
        fake_index_document,
    )

    result = await document_service.reindex_document(
        db=db_session,
        document_id=document.id,
        tenant_id=tenant_a.id,
    )

    assert result.status == "processed"


@pytest.mark.asyncio
async def test_reindex_document_rejects_another_tenants_document(
    db_session,
    monkeypatch,
):
    tenant_a = create_tenant(db_session, "Reindex Tenant C")
    tenant_b = create_tenant(db_session, "Reindex Tenant D")

    user_a = create_user(db_session, tenant_a.id)

    document = create_document(
        db_session,
        tenant_a.id,
        user_a.id,
        "private.pdf",
    )

    async def fake_index_document(**kwargs):
        raise AssertionError("Indexering ska inte anropas")

    monkeypatch.setattr(
        indexing_service,
        "index_document",
        fake_index_document,
    )

    with pytest.raises(HTTPException) as exc:
        await document_service.reindex_document(
            db=db_session,
            document_id=document.id,
            tenant_id=tenant_b.id,
        )

    assert exc.value.status_code == 404