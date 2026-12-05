def test_health_endpoint(client):
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {
        "status": "healthy",
        "service": "backend",
    }


def test_root_endpoint(client):
    response = client.get("/")

    assert response.status_code == 200

    data = response.json()

    assert data["platform"] == "Fältkoll"
    assert data["status"] == "running"

def test_login_endpoint(client):
    response = client.post(
        "/auth/login",
        json={
            "email": "technician@example.com",
            "password": "TestPassword123!",
        },
    )

    assert response.status_code == 200

    data = response.json()

    assert "access_token" in data
    assert data["token_type"] == "bearer"


def test_login_rejects_wrong_password(client):
    response = client.post(
        "/auth/login",
        json={
            "email": "technician@example.com",
            "password": "WrongPassword123!",
        },
    )

    assert response.status_code == 401

def test_tenant_endpoint_rejects_unauthenticated_user(client):
    response = client.get("/tenants")

    assert response.status_code == 401


def test_technician_cannot_list_tenants(client):
    from app.security.dependencies import get_current_user
    from app.security.dependencies import CurrentUser
    from app.security.permissions import UserRole

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="test-technician",
        role=UserRole.TECHNICIAN,
        tenant_id=None,
    )

    response = client.get("/tenants")

    assert response.status_code == 403


def test_customer_admin_cannot_create_tenant(client):
    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="44444444-4444-4444-4444-444444444444",
        role=UserRole.CUSTOMER_ADMIN,
        tenant_id="11111111-1111-1111-1111-111111111111",
    )

    response = client.post("/tenants", json={"name": "Annan", "slug": "annan"})

    assert response.status_code == 403


def test_platform_admin_can_create_and_read_tenant(client):
    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    from conftest import TestingSessionLocal
    from app.audit.models import AuditLogDB
    from app.security.user_service import user_service

    with TestingSessionLocal() as db:
        admin_id = user_service.create_user(
            db=db, email="platform@example.com", password="TestPassword123!",
            role=UserRole.PLATFORM_ADMIN,
        ).id

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id=str(admin_id),
        role=UserRole.PLATFORM_ADMIN,
        tenant_id=None,
    )

    created = client.post("/tenants", json={"name": "Verkstad", "slug": "verkstad"})
    assert created.status_code == 200
    tenant_id = created.json()["tenant"]["id"]

    with TestingSessionLocal() as db:
        entry = db.query(AuditLogDB).filter(AuditLogDB.action == "tenant.created").one()
        assert (str(entry.tenant_id), entry.actor_id) == (tenant_id, admin_id)
        assert entry.details == {"name": "Verkstad", "slug": "verkstad"}

    listed = client.get("/tenants")
    assert [t["id"] for t in listed.json()] == [tenant_id]

    assert client.get(f"/tenants/{tenant_id}").json()["slug"] == "verkstad"
    assert client.get(
        "/tenants/00000000-0000-0000-0000-000000000000"
    ).status_code == 404
    assert client.get("/tenants/not-a-uuid").status_code == 422


def test_removed_debug_endpoints_are_gone(client):
    for path in ("/config", "/admin/test", "/customers/customer-1/test"):
        assert client.get(path).status_code == 404


def test_token_in_query_string_is_not_accepted(client):
    login = client.post(
        "/auth/login",
        json={"email": "technician@example.com", "password": "TestPassword123!"},
    )
    token = login.json()["access_token"]

    assert client.get(f"/auth/me?token={token}").status_code == 401
    assert client.get(
        "/auth/me", headers={"Authorization": f"Bearer {token}"},
    ).status_code == 200


def test_technician_cannot_create_users(client):
    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="test-technician",
        role=UserRole.TECHNICIAN,
        tenant_id=None,
    )

    response = client.post(
        "/users",
        json={
            "email": "new@example.com",
            "password": "TestPassword123!",
            "role": "technician",
        },
    )

    assert response.status_code == 403


def test_technician_cannot_list_users(client):
    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="test-technician",
        role=UserRole.TECHNICIAN,
        tenant_id=None,
    )

    response = client.get("/users")

    assert response.status_code == 403


def test_customer_admin_cannot_create_platform_admin(client):
    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="44444444-4444-4444-4444-444444444444",
        role=UserRole.CUSTOMER_ADMIN,
        tenant_id="customer-1",
    )

    response = client.post(
        "/users",
        json={
            "email": "newadmin@example.com",
            "password": "TestPassword123!",
            "role": "platform_admin",
        },
    )

    assert response.status_code == 403


def test_customer_admin_user_is_always_created_in_own_tenant(
    client,
    monkeypatch,
):
    from uuid import UUID

    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    from app.database import get_db

    class FakeDB:
        def get(self, model, tenant_id):
            return object()

    customer_tenant_id = "11111111-1111-1111-1111-111111111111"
    another_tenant_id = "22222222-2222-2222-2222-222222222222"

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="44444444-4444-4444-4444-444444444444",
        role=UserRole.CUSTOMER_ADMIN,
        tenant_id=customer_tenant_id,
    )

    client.app.dependency_overrides[get_db] = lambda: FakeDB()

    captured = {}

    def fake_create_user(**kwargs):
        captured.update(kwargs)

        return type("FakeUser", (), {
            "id": UUID("33333333-3333-3333-3333-333333333333"),
            "email": kwargs["email"],
            "role": kwargs["role"],
            "tenant_id": kwargs["tenant_id"],
            "is_active": True,
        })()

    monkeypatch.setattr(
        "app.security.users_router.user_service.create_user",
        fake_create_user,
    )

    response = client.post(
        "/users",
        json={
            "email": "newuser@example.com",
            "password": "TestPassword123!",
            "role": "technician",
            "tenant_id": another_tenant_id,
        },
    )

    assert response.status_code == 200
    assert captured["tenant_id"] == UUID(customer_tenant_id)


def test_platform_admin_cannot_create_technician_without_tenant_id(client):
    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="test-platform-admin",
        role=UserRole.PLATFORM_ADMIN,
        tenant_id=None,
    )

    response = client.post(
        "/users",
        json={
            "email": "technician@example.com",
            "password": "TestPassword123!",
            "role": "technician",
        },
    )

    assert response.status_code == 400


def test_platform_admin_can_create_technician_with_valid_tenant(
    client,
    monkeypatch,
):
    from uuid import UUID
    from app.security.dependencies import get_current_user
    from app.database import get_db
    from app.security.dependencies import CurrentUser
    from app.security.permissions import UserRole

    tenant_id = "11111111-1111-1111-1111-111111111111"

    captured = {}

    class FakeDB:
        def get(self, model, entity_id):
            return object()

    def fake_create_user(**kwargs):
        captured.update(kwargs)

        class FakeUser:
            id = UUID("22222222-2222-2222-2222-222222222222")
            email = kwargs["email"]
            role = kwargs["role"].value
            tenant_id = kwargs["tenant_id"]
            is_active = True

        return FakeUser()

    monkeypatch.setattr(
        "app.security.users_router.user_service.create_user",
        fake_create_user,
    )

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="55555555-5555-5555-5555-555555555555",
        role=UserRole.PLATFORM_ADMIN,
        tenant_id=None,
    )

    client.app.dependency_overrides[get_db] = lambda: FakeDB()

    response = client.post(
        "/users",
        json={
            "email": "technician@example.com",
            "password": "A-Strong-Test-Password-123",
            "role": "technician",
            "tenant_id": tenant_id,
        },
    )

    assert response.status_code == 200
    assert captured["tenant_id"] == UUID(tenant_id)
    assert captured["role"] == UserRole.TECHNICIAN


from uuid import UUID
from types import SimpleNamespace


def create_fake_user(tenant_id, role="technician"):
    return SimpleNamespace(
        id=UUID("33333333-3333-3333-3333-333333333333"),
        email="target@example.com",
        role=role,
        tenant_id=UUID(tenant_id),
        is_active=True,
    )


def test_customer_admin_can_update_user_role(client, monkeypatch):
    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    tenant_id = "11111111-1111-1111-1111-111111111111"
    user = create_fake_user(tenant_id)

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="22222222-2222-2222-2222-222222222222",
        role=UserRole.CUSTOMER_ADMIN,
        tenant_id=tenant_id,
    )

    monkeypatch.setattr(
        "app.security.users_router.user_service.get_user_by_id",
        lambda db, user_id: user,
    )

    def fake_update_user_role(db, user, role, actor_id):
        user.role = role.value
        return user

    monkeypatch.setattr(
        "app.security.users_router.user_service.update_user_role",
        fake_update_user_role,
    )

    response = client.patch(
        f"/users/{user.id}/role",
        json={"role": "viewer"},
    )

    assert response.status_code == 200
    assert response.json()["role"] == "viewer"


def test_customer_admin_cannot_update_user_in_another_tenant(
    client, monkeypatch
):
    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    tenant_id = "11111111-1111-1111-1111-111111111111"
    another_tenant = "22222222-2222-2222-2222-222222222222"

    user = create_fake_user(another_tenant)

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="44444444-4444-4444-4444-444444444444",
        role=UserRole.CUSTOMER_ADMIN,
        tenant_id=tenant_id,
    )

    monkeypatch.setattr(
        "app.security.users_router.user_service.get_user_by_id",
        lambda db, user_id: user,
    )

    response = client.patch(
        f"/users/{user.id}/role",
        json={"role": "viewer"},
    )

    assert response.status_code == 403


def test_technician_cannot_update_user_status(client):
    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="55555555-5555-5555-5555-555555555555",
        role=UserRole.TECHNICIAN,
        tenant_id=None,
    )

    response = client.patch(
        "/users/33333333-3333-3333-3333-333333333333/status",
        json={"is_active": False},
    )

    assert response.status_code == 403


def test_customer_admin_cannot_deactivate_themselves(client):
    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    user_id = "11111111-1111-1111-1111-111111111111"

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id=user_id,
        role=UserRole.CUSTOMER_ADMIN,
        tenant_id="22222222-2222-2222-2222-222222222222",
    )

    response = client.patch(
        f"/users/{user_id}/status",
        json={"is_active": False},
    )

    assert response.status_code == 403



def test_auth_me_returns_current_user(client):
    login_response = client.post(
        "/auth/login",
        json={
            "email": "technician@example.com",
            "password": "TestPassword123!",
        },
    )

    assert login_response.status_code == 200

    token = login_response.json()["access_token"]

    response = client.get(
        "/auth/me",
        headers={
            "Authorization": f"Bearer {token}",
        },
    )

    assert response.status_code == 200

    data = response.json()

    assert data["email"] == "technician@example.com"
    assert data["role"] == "technician"
    assert data["is_active"] is True


def test_auth_me_rejects_unauthenticated_user(client):
    response = client.get("/auth/me")

    assert response.status_code == 401


def test_list_conversations_is_scoped_to_current_user(
    client,
    monkeypatch,
):
    from uuid import UUID

    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    tenant_id = "11111111-1111-1111-1111-111111111111"
    user_id = "22222222-2222-2222-2222-222222222222"

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id=user_id,
        role=UserRole.TECHNICIAN,
        tenant_id=tenant_id,
    )

    captured = {}

    def fake_get_conversations(db, tenant_id, user_id):
        captured["tenant_id"] = tenant_id
        captured["user_id"] = user_id
        return []

    monkeypatch.setattr(
        "app.conversations.router.conversation_service.get_conversations",
        fake_get_conversations,
    )

    response = client.get("/conversations")

    assert response.status_code == 200
    assert response.json() == []
    assert captured["tenant_id"] == UUID(tenant_id)
    assert captured["user_id"] == UUID(user_id)


def test_user_cannot_send_message_to_another_users_conversation(
    client,
    monkeypatch,
):
    from uuid import UUID

    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    tenant_id = "11111111-1111-1111-1111-111111111111"
    user_id = "22222222-2222-2222-2222-222222222222"
    conversation_id = "33333333-3333-3333-3333-333333333333"

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id=user_id,
        role=UserRole.TECHNICIAN,
        tenant_id=tenant_id,
    )

    captured = {}

    def fake_get_conversation(
        db,
        conversation_id,
        tenant_id,
        user_id,
    ):
        captured["conversation_id"] = conversation_id
        captured["tenant_id"] = tenant_id
        captured["user_id"] = user_id
        return None

    def fake_add_message(**kwargs):
        raise AssertionError("Ett meddelande ska inte sparas.")

    monkeypatch.setattr(
        "app.conversations.router.conversation_service.get_conversation",
        fake_get_conversation,
    )

    monkeypatch.setattr(
        "app.conversations.router.conversation_service.add_message",
        fake_add_message,
    )

    response = client.post(
        f"/conversations/{conversation_id}/messages",
        json={"content": "Testmeddelande"},
    )

    assert response.status_code == 404
    assert captured["conversation_id"] == UUID(conversation_id)
    assert captured["tenant_id"] == UUID(tenant_id)
    assert captured["user_id"] == UUID(user_id)


def test_user_without_tenant_cannot_list_conversations(client):
    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="22222222-2222-2222-2222-222222222222",
        role=UserRole.TECHNICIAN,
        tenant_id=None,
    )

    response = client.get("/conversations")

    assert response.status_code == 403


def test_list_documents_passes_current_tenant(
    client,
    monkeypatch,
):
    from uuid import UUID

    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    tenant_id = "11111111-1111-1111-1111-111111111111"

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="22222222-2222-2222-2222-222222222222",
        role=UserRole.CUSTOMER_ADMIN,
        tenant_id=tenant_id,
    )

    captured = {}

    def fake_list_documents(db, tenant_id):
        captured["tenant_id"] = tenant_id
        return []

    monkeypatch.setattr(
        "app.services.knowledge.router.document_service.list_documents",
        fake_list_documents,
    )

    response = client.get("/knowledge/documents")

    assert response.status_code == 200
    assert response.json() == []
    assert captured["tenant_id"] == UUID(tenant_id)


def test_reindex_cannot_access_another_tenants_document(
    client,
    monkeypatch,
):
    from uuid import UUID

    from fastapi import HTTPException

    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    tenant_id = "11111111-1111-1111-1111-111111111111"
    document_id = "33333333-3333-3333-3333-333333333333"

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="22222222-2222-2222-2222-222222222222",
        role=UserRole.CUSTOMER_ADMIN,
        tenant_id=tenant_id,
    )

    captured = {}

    async def fake_reindex_document(db, document_id, tenant_id):
        captured["document_id"] = document_id
        captured["tenant_id"] = tenant_id

        raise HTTPException(
            status_code=404,
            detail="Dokumentet hittades inte.",
        )

    monkeypatch.setattr(
        "app.services.knowledge.router.document_service.reindex_document",
        fake_reindex_document,
    )

    response = client.post(
        f"/knowledge/documents/{document_id}/reindex"
    )

    assert response.status_code == 404
    assert captured["document_id"] == UUID(document_id)
    assert captured["tenant_id"] == UUID(tenant_id)


def test_user_without_tenant_cannot_list_documents(client):
    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="22222222-2222-2222-2222-222222222222",
        role=UserRole.CUSTOMER_ADMIN,
        tenant_id=None,
    )

    response = client.get("/knowledge/documents")

    assert response.status_code == 403

def test_ai_chat_uses_rag_with_current_tenant(client, monkeypatch):
    from uuid import UUID

    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    tenant_id = "11111111-1111-1111-1111-111111111111"

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="22222222-2222-2222-2222-222222222222",
        role=UserRole.TECHNICIAN,
        tenant_id=tenant_id,
    )

    captured = {}

    async def fake_generate_answer(db, tenant_id, question, history=None):
        captured["db"] = db
        captured["tenant_id"] = tenant_id
        captured["question"] = question
        captured["history"] = history
        return {"answer": "Testsvar", "sources": []}

    monkeypatch.setattr(
        "app.conversations.router.rag_service.generate_answer",
        fake_generate_answer,
    )

    response = client.post(
        "/ai/chat",
        json={"prompt": "Hur startar jag om pumpen?"},
    )

    assert response.status_code == 200
    assert response.json()["answer"] == "Testsvar"
    assert captured["db"] is not None
    assert captured["tenant_id"] == UUID(tenant_id)
    assert captured["question"] == "Hur startar jag om pumpen?"
    assert captured["history"] is None


def test_ai_chat_rejects_user_without_tenant(client, monkeypatch):
    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="test-platform-admin",
        role=UserRole.PLATFORM_ADMIN,
        tenant_id=None,
    )

    async def fake_generate_answer(**kwargs):
        raise AssertionError("RAG ska inte anropas utan kundmiljö.")

    monkeypatch.setattr(
        "app.conversations.router.rag_service.generate_answer",
        fake_generate_answer,
    )

    response = client.post("/ai/chat", json={"prompt": "Hej"})

    assert response.status_code == 403


def test_ai_chat_rejects_empty_prompt(client):
    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="22222222-2222-2222-2222-222222222222",
        role=UserRole.TECHNICIAN,
        tenant_id="11111111-1111-1111-1111-111111111111",
    )

    response = client.post("/ai/chat", json={"prompt": "   "})

    assert response.status_code == 400


def test_ai_chat_rejects_user_without_ai_permission(client):
    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="22222222-2222-2222-2222-222222222222",
        role=UserRole.VIEWER,
        tenant_id="11111111-1111-1111-1111-111111111111",
    )

    response = client.post("/ai/chat", json={"prompt": "Hej"})

    assert response.status_code == 403


def test_ai_chat_returns_503_when_ai_fails(client, monkeypatch):
    from app.security.dependencies import get_current_user, CurrentUser
    from app.security.permissions import UserRole

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id="22222222-2222-2222-2222-222222222222",
        role=UserRole.TECHNICIAN,
        tenant_id="11111111-1111-1111-1111-111111111111",
    )

    async def fake_generate_answer(**kwargs):
        raise RuntimeError("Ollama otillgänglig")

    monkeypatch.setattr(
        "app.conversations.router.rag_service.generate_answer",
        fake_generate_answer,
    )

    response = client.post("/ai/chat", json={"prompt": "Hej"})

    assert response.status_code == 503
