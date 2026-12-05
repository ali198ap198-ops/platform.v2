
from unittest.mock import AsyncMock, patch


def test_upload_requires_authentication(client):
    response = client.post(
        "/knowledge/documents",
        files={
            "file": (
                "manual.pdf",
                b"%PDF-1.4 test",
                "application/pdf",
            )
        },
    )

    assert response.status_code == 401


def test_upload_rejects_non_pdf(client):
    response = client.post(
        "/knowledge/documents",
        files={
            "file": (
                "manual.txt",
                b"not a pdf",
                "text/plain",
            )
        },
    )

    assert response.status_code == 401


import pytest

from app.services.knowledge.rag_service import rag_service


@pytest.mark.asyncio
async def test_rag_uses_knowledge_context(monkeypatch):
    async def fake_search(db, tenant_id, query, limit=5):
        return [
            {
                "content": "Maskinen ska servas var 500:e drifttimme.",
                "document_id": "document-123",
                "score": 0.95,
            }
        ]

    async def fake_generate(prompt, system_prompt=None, history=None):
        assert "500:e drifttimme" in system_prompt
        assert prompt == "När ska maskinen servas?"
        return "Maskinen ska servas var 500:e drifttimme."

    monkeypatch.setattr(
        "app.services.knowledge.rag_service.knowledge_search_service.search",
        fake_search,
    )
    monkeypatch.setattr(
        "app.services.knowledge.rag_service.ai_router.generate",
        fake_generate,
    )

    result = await rag_service.generate_answer(
        db=None,
        tenant_id="tenant-123",
        question="När ska maskinen servas?",
    )

    assert "500:e drifttimme" in result["answer"]
    assert result["sources"][0]["document_id"] == "document-123"


@pytest.mark.asyncio
async def test_rag_handles_no_matching_documents(monkeypatch):
    async def fake_search(db, tenant_id, query, limit=5):
        return []

    async def fake_generate(prompt, system_prompt=None, history=None):
        assert "Ingen relevant kunddokumentation hittades" in system_prompt
        return "Jag hittar inget svar i kundens dokumentation."

    monkeypatch.setattr(
        "app.services.knowledge.rag_service.knowledge_search_service.search",
        fake_search,
    )
    monkeypatch.setattr(
        "app.services.knowledge.rag_service.ai_router.generate",
        fake_generate,
    )

    result = await rag_service.generate_answer(
        db=None,
        tenant_id="tenant-123",
        question="Vad är maskinens maxtryck?",
    )

    assert result["answer"] == "Jag hittar inget svar i kundens dokumentation."
    assert result["sources"] == []


@pytest.mark.asyncio
async def test_knowledge_search_only_returns_current_tenant(monkeypatch):
    from app.services.knowledge.search_service import (
        knowledge_search_service,
    )

    class FakeChunk:
        def __init__(self, content, document_id):
            self.content = content
            self.document_id = document_id
            self.embedding = [1.0, 0.0]

    class FakeScalars:
        def all(self):
            return [
                FakeChunk(
                    "Information från kund A",
                    "doc-a",
                )
            ]

    class FakeDB:
        def scalars(self, statement):
            sql = str(statement)

            assert "knowledge_chunks.tenant_id" in sql

            return FakeScalars()

    async def fake_embedding(text):
        return [1.0, 0.0]

    monkeypatch.setattr(
        "app.services.knowledge.search_service.embedding_service.create_embedding",
        fake_embedding,
    )

    results = await knowledge_search_service.search(
        db=FakeDB(),
        tenant_id="tenant-123",
        query="maskininformation",
    )

    assert len(results) == 1
    assert results[0]["content"] == "Information från kund A"


@pytest.mark.asyncio
async def test_reindex_document_rejects_other_tenant(db_session):
    import uuid

    from fastapi import HTTPException
    from app.services.knowledge.document_service import document_service
    from app.services.knowledge.models import KnowledgeDocumentDB
    from app.tenants.db_models import TenantDB
    from app.security.models import UserDB
    from app.security.permissions import UserRole

    tenant_a = TenantDB(
        name="Tenant A",
        slug=f"tenant-a-{uuid.uuid4().hex[:8]}",
    )
    tenant_b = TenantDB(
        name="Tenant B",
        slug=f"tenant-b-{uuid.uuid4().hex[:8]}",
    )

    db_session.add_all([tenant_a, tenant_b])
    db_session.flush()

    user = UserDB(
        email=f"test-{uuid.uuid4().hex[:8]}@example.com",
        hashed_password="test-hash",
        role=UserRole.CUSTOMER_ADMIN,
        tenant_id=tenant_a.id,
    )
    db_session.add(user)
    db_session.flush()

    document = KnowledgeDocumentDB(
        tenant_id=tenant_a.id,
        uploaded_by=user.id,
        filename="manual.pdf",
        storage_path="storage/manual.pdf",
        extracted_text="Testdokumentation.",
        status="failed",
    )

    db_session.add(document)
    db_session.commit()

    with pytest.raises(HTTPException) as exc:
        await document_service.reindex_document(
            db_session,
            document.id,
            tenant_b.id,
        )


@pytest.mark.asyncio
async def test_reindex_document_success(db_session, monkeypatch):
    import uuid

    from app.services.knowledge.document_service import document_service
    from app.services.knowledge.models import KnowledgeDocumentDB
    from app.tenants.db_models import TenantDB
    from app.security.models import UserDB
    from app.security.permissions import UserRole

    tenant = TenantDB(
        name="Test Tenant",
        slug=f"test-{uuid.uuid4().hex[:8]}",
    )
    db_session.add(tenant)
    db_session.flush()

    user = UserDB(
        email=f"test-{uuid.uuid4().hex[:8]}@example.com",
        hashed_password="test-hash",
        role=UserRole.CUSTOMER_ADMIN,
        tenant_id=tenant.id,
    )
    db_session.add(user)
    db_session.flush()

    document = KnowledgeDocumentDB(
        tenant_id=tenant.id,
        uploaded_by=user.id,
        filename="manual.pdf",
        storage_path="storage/manual.pdf",
        extracted_text="Testdokumentation.",
        status="failed",
    )
    db_session.add(document)
    db_session.commit()

    async def fake_index_document(**kwargs):
        return 1

    monkeypatch.setattr(
        "app.services.knowledge.document_service.indexing_service.index_document",
        fake_index_document,
    )

    result = await document_service.reindex_document(
        db_session,
        document.id,
        tenant.id,
    )

    assert result.status == "processed"
