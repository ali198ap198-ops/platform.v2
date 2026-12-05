from app.tenants.models import TenantCreate
from app.tenants.service import tenant_service
from app.tenants.db_models import TenantDB

from app.services.ai_router.router import ai_router

from app.database import get_db

from app.core.config import settings

from app.services.knowledge.document_service import document_service
from app.services.knowledge.models import KnowledgeDocumentDB
from app.services.knowledge.rag_service import rag_service

from app.security.user_service import user_service
from app.security.permissions import Permission, UserRole
from app.security.login_service import login_service
from app.security.auth import create_access_token
from app.security.dependencies import (
    CurrentUser,
    get_current_user,
    require_permission,
    require_tenant_access,
    require_tenant_access_for_customer_admin,
)
from app.security.models import UserDB
from app.security.schemas import (
    UserRoleUpdateRequest,
    UserStatusUpdateRequest,
    LoginRequest,
    TokenResponse,
    UserCreateRequest,
    UserResponse
)

from app.conversations.schemas import (
    ConversationCreate,
    ConversationResponse,
    MessageCreate,
)
from app.conversations.service import conversation_service

from app.workshop.router import router as workshop_router

from fastapi import FastAPI, Depends, HTTPException, status, UploadFile, File

from fastapi.middleware.cors import CORSMiddleware

from sqlalchemy.orm import Session

from uuid import UUID


app = FastAPI(
    title=settings.APP_NAME,
    description="Hybrid AI Platform - Local and Cloud",
    version=settings.APP_VERSION,
)

app.include_router(workshop_router)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.post("/auth/login", response_model=TokenResponse)
async def login(
    data: LoginRequest,
    db: Session = Depends(get_db),
):
    user = login_service.authenticate_user(
        db=db,
        email=data.email,
        password=data.password,
    )

    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Felaktig e-postadress eller lösenord.",
        )

    access_token = create_access_token(str(user.id))

    return TokenResponse(
        access_token=access_token,
    )

@app.get("/auth/me", response_model=UserResponse)
async def get_current_user_profile(
    db: Session = Depends(get_db),
    current_user: CurrentUser = Depends(get_current_user),
):
    user = user_service.get_user_by_id(
        db=db,
        user_id=UUID(str(current_user.user_id)),
    )

    if user is None:
        raise HTTPException(
            status_code=404,
            detail="Användaren hittades inte.",
        )

    return user

@app.get("/")
async def root():
    return {
        "platform": settings.APP_NAME,
        "version": settings.APP_VERSION,
        "environment": settings.ENVIRONMENT,
        "deployment_mode": settings.DEPLOYMENT_MODE,
        "status": "running",
    }


@app.get("/health")
async def health():
    return {
        "status": "healthy",
        "service": "backend",
    }


@app.get("/config")
async def get_config():
    return {
        "environment": settings.ENVIRONMENT,
        "deployment_mode": settings.DEPLOYMENT_MODE,
        "ai_provider": settings.AI_PROVIDER,
        "ai_model": settings.OLLAMA_MODEL,
    }

@app.get("/admin/test")
async def admin_test(
    user: CurrentUser = Depends(
        require_permission(Permission.MANAGE_TENANTS)
    ),
):
    return {
        "message": "Behörighetskontrollen fungerar!",
        "user_id": user.user_id,
        "role": user.role.value,
    }

@app.get("/customers/{tenant_id}/test")
async def test_tenant_access(
    user: CurrentUser = Depends(require_tenant_access()),
):
    return {
        "message": "Kundåtkomst godkänd",
        "user_id": user.user_id,
        "tenant_id": user.tenant_id,
    }

@app.post("/tenants")
async def create_tenant(
    data: TenantCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(
        require_permission(Permission.MANAGE_TENANTS)
    ),
):
    tenant = tenant_service.create_tenant(db, data)

    return {
        "message": "Kundmiljö skapad",
        "tenant": tenant,
    }


@app.get("/tenants")
async def list_tenants(
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(
        require_permission(Permission.MANAGE_TENANTS)
    ),
):
    return tenant_service.list_tenants(db)


@app.get("/tenants/{tenant_id}")
async def get_tenant(
    tenant_id: str,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(
        require_permission(Permission.MANAGE_TENANTS)
    ),
):
    tenant = tenant_service.get_tenant(db, tenant_id)

    if tenant is None:
        from fastapi import HTTPException

        raise HTTPException(
            status_code=404,
            detail="Kundmiljön hittades inte",
        )

    return tenant

@app.post("/users", response_model=UserResponse)
async def create_user(
    data: UserCreateRequest,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
):
    if user.role == UserRole.PLATFORM_ADMIN:

        if data.role == UserRole.PLATFORM_ADMIN:
            if data.tenant_id is not None:
                raise HTTPException(
                    status_code=400,
                    detail="Plattformsadministratörer får inte tillhöra en kundmiljö.",
                )

            tenant_id = None

        else:
            if data.tenant_id is None:
                raise HTTPException(
                    status_code=400,
                    detail="En kundmiljö måste anges.",
                )

            tenant = db.get(TenantDB, data.tenant_id)

            if tenant is None:
                raise HTTPException(
                    status_code=404,
                    detail="Kundmiljön hittades inte.",
                )

            tenant_id = data.tenant_id

    elif user.role == UserRole.CUSTOMER_ADMIN:

        if data.role not in {
            UserRole.TECHNICIAN,
            UserRole.VIEWER,
        }:
            raise HTTPException(
                status_code=403,
                detail="Du får inte skapa denna användarroll.",
            )

        if user.tenant_id is None:
            raise HTTPException(
                status_code=403,
                detail="Du saknar en kopplad kundmiljö.",
            )

        tenant_id = UUID(user.tenant_id)

        if db.get(TenantDB, tenant_id) is None:
            raise HTTPException(
                status_code=404,
                detail="Kundmiljön hittades inte.",
            )

    else:
        raise HTTPException(
            status_code=403,
            detail="Du saknar behörighet att skapa användare.",
        )

    try:
        new_user = user_service.create_user(
            db=db,
            email=data.email,
            password=data.password,
            role=data.role,
            tenant_id=tenant_id,
        )

    except ValueError as error:
        raise HTTPException(
            status_code=409,
            detail=str(error),
        )

    return new_user


@app.get("/users", response_model=list[UserResponse])
async def list_users(
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
):
    if user.role == UserRole.PLATFORM_ADMIN:
        from sqlalchemy import select
        from app.security.models import UserDB

        return list(
            db.scalars(select(UserDB)).all()
        )

    elif user.role == UserRole.CUSTOMER_ADMIN:
        if user.tenant_id is None:
            raise HTTPException(
                status_code=403,
                detail="Du saknar en kopplad kundmiljö.",
            )

        return user_service.get_users_by_tenant(
            db=db,
            tenant_id=UUID(user.tenant_id),
        )

    else:
        raise HTTPException(
            status_code=403,
            detail="Du saknar behörighet att lista användare.",
        )

@app.patch("/users/{user_id}/role", response_model=UserResponse)
async def update_user_role(
    user_id: UUID,
    data: UserRoleUpdateRequest,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
):
    if user.role not in {
        UserRole.PLATFORM_ADMIN,
        UserRole.CUSTOMER_ADMIN,
    }:
        raise HTTPException(
            status_code=403,
            detail="Du saknar behörighet.",
        )

    if str(user.user_id) == str(user_id):
        raise HTTPException(
            status_code=403,
            detail="Du får inte ändra din egen roll.",
        )

    target_user = user_service.get_user_by_id(db, user_id)

    if target_user is None:
        raise HTTPException(
            status_code=404,
            detail="Användaren hittades inte.",
        )

    if user.role == UserRole.CUSTOMER_ADMIN:
        if data.role not in {
            UserRole.TECHNICIAN,
            UserRole.VIEWER,
        }:
            raise HTTPException(
                status_code=403,
                detail="Du får inte tilldela denna roll.",
            )

        if (
            user.tenant_id is None
            or str(target_user.tenant_id) != user.tenant_id
        ):
            raise HTTPException(
                status_code=403,
                detail="Du saknar åtkomst till användaren.",
            )

    if user.role == UserRole.PLATFORM_ADMIN:
        if data.role == UserRole.PLATFORM_ADMIN:
            if target_user.tenant_id is not None:
                raise HTTPException(
                    status_code=400,
                    detail="Plattformsadministratörer får inte tillhöra en kundmiljö.",
                )
        elif target_user.tenant_id is None:
            raise HTTPException(
                status_code=400,
                detail="Användaren måste tillhöra en kundmiljö.",
            )

    return user_service.update_user_role(
        db=db,
        user=target_user,
        role=data.role,
    )

@app.patch("/users/{user_id}/status", response_model=UserResponse)
async def update_user_status(
    user_id: UUID,
    data: UserStatusUpdateRequest,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
):
    if user.role not in {
        UserRole.PLATFORM_ADMIN,
        UserRole.CUSTOMER_ADMIN,
    }:
        raise HTTPException(
            status_code=403,
            detail="Du saknar behörighet.",
        )

    if str(user.user_id) == str(user_id) and not data.is_active:
        raise HTTPException(
            status_code=403,
            detail="Du får inte inaktivera ditt eget konto.",
        )

    target_user = user_service.get_user_by_id(db, user_id)

    if target_user is None:
        raise HTTPException(
            status_code=404,
            detail="Användaren hittades inte.",
        )

    if user.role == UserRole.CUSTOMER_ADMIN:
        if (
            user.tenant_id is None
            or str(target_user.tenant_id) != user.tenant_id
        ):
            raise HTTPException(
                status_code=403,
                detail="Du saknar åtkomst till användaren.",
            )

        if target_user.role not in {
            UserRole.TECHNICIAN.value,
            UserRole.VIEWER.value,
        }:
            raise HTTPException(
                status_code=403,
                detail="Du får inte ändra status för denna användare.",
            )

    return user_service.update_user_status(
        db=db,
        user=target_user,
        is_active=data.is_active,
    )

@app.post("/ai/chat")
async def ai_chat(
    data: dict,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(
        require_permission(Permission.USE_AI)
    ),
):
    if user.tenant_id is None:
        raise HTTPException(
            status_code=403,
            detail="Du måste tillhöra en kundmiljö.",
        )

    prompt = data.get("prompt")

    if not isinstance(prompt, str) or not prompt.strip():
        raise HTTPException(
            status_code=400,
            detail="En fråga måste anges.",
        )

    try:
        result = await rag_service.generate_answer(
            db=db,
            tenant_id=UUID(user.tenant_id),
            question=prompt,
            history=None,
        )

        answer = result["answer"]

        return {
            "answer": answer,
            "model": "llama3.1:8b",
        }

    except Exception:
        raise HTTPException(
            status_code=503,
            detail="AI-tjänsten är för tillfället inte tillgänglig.",
        )


@app.post(
    "/conversations",
    response_model=ConversationResponse,
)
async def create_conversation(
    data: ConversationCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(
        require_permission(Permission.USE_AI)
    ),
):
    if user.tenant_id is None:
        raise HTTPException(
            status_code=403,
            detail="Du måste tillhöra en kundmiljö.",
        )

    conversation = conversation_service.create_conversation(
        db=db,
        tenant_id=UUID(user.tenant_id),
        user_id=UUID(user.user_id),
        title=data.title,
    )

    return conversation


@app.get(
    "/conversations",
    response_model=list[ConversationResponse],
)
async def list_conversations(
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(
        require_permission(Permission.USE_AI)
    ),
):
    if user.tenant_id is None:
        raise HTTPException(
            status_code=403,
            detail="Du måste tillhöra en kundmiljö.",
        )

    return conversation_service.get_conversations(
        db=db,
        tenant_id=UUID(user.tenant_id),
        user_id=UUID(user.user_id),
    )



@app.post("/conversations/{conversation_id}/messages", response_model=ConversationResponse)
async def send_conversation_message(
    conversation_id: UUID,
    data: MessageCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(require_permission(Permission.USE_AI)),
):
    if user.tenant_id is None:
        raise HTTPException(
            status_code=403,
            detail="Du måste tillhöra en kundmiljö.",
        )

    conversation = conversation_service.get_conversation(
        db=db,
        conversation_id=conversation_id,
        tenant_id=UUID(user.tenant_id),
        user_id=UUID(user.user_id),
    )

    if conversation is None:
        raise HTTPException(
            status_code=404,
            detail="Konversationen hittades inte.",
        )

    # Hämta tidigare meddelanden innan det nya sparas.
    history = [
        {
            "role": message.role,
            "content": message.content,
        }
        for message in conversation.messages
    ]

    try:
        result = await rag_service.generate_answer(
            db=db,
            tenant_id=UUID(user.tenant_id),
            question=data.content,
            history=history,
        )

        answer = result["answer"]
    except Exception:
        raise HTTPException(
            status_code=503,
            detail="AI-tjänsten är för tillfället inte tillgänglig.",
        )

    conversation_service.add_message(
        db=db,
        conversation_id=conversation.id,
        role="user",
        content=data.content,
    )

    conversation_service.add_message(
        db=db,
        conversation_id=conversation.id,
        role="assistant",
        content=answer,
    )

    return conversation_service.get_conversation(
        db=db,
        conversation_id=conversation.id,
        tenant_id=UUID(user.tenant_id),
        user_id=UUID(user.user_id),
    )


@app.post("/knowledge/documents")
async def upload_knowledge_document(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(require_permission(Permission.MANAGE_KNOWLEDGE)),
):
    if user.tenant_id is None:
        raise HTTPException(
            status_code=403,
            detail="Du måste tillhöra en kundmiljö.",
        )

    document = await document_service.upload_document(
        db=db,
        file=file,
        tenant_id=UUID(user.tenant_id),
        user_id=UUID(user.user_id),
    )

    return {
        "id": str(document.id),
        "filename": document.filename,
        "status": document.status,
        "created_at": document.created_at,
    }


@app.get("/knowledge/documents")
async def list_knowledge_documents(
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(require_permission(Permission.MANAGE_KNOWLEDGE)),
):
    if user.tenant_id is None:
        raise HTTPException(
            status_code=403,
            detail="Du måste tillhöra en kundmiljö.",
        )

    documents = document_service.list_documents(
        db=db,
        tenant_id=UUID(user.tenant_id),
    )

    return [
        {
            "id": str(document.id),
            "filename": document.filename,
            "status": document.status,
            "created_at": document.created_at,
        }
        for document in documents
    ]

@app.post("/knowledge/documents/{document_id}/reindex")
async def reindex_knowledge_document(
    document_id: UUID,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(
        require_permission(Permission.MANAGE_KNOWLEDGE)
    ),
):
    if user.tenant_id is None:
        raise HTTPException(
            status_code=403,
            detail="Du måste tillhöra en kundmiljö.",
        )

    document = await document_service.reindex_document(
        db=db,
        document_id=document_id,
        tenant_id=UUID(user.tenant_id),
    )

    return {
        "id": str(document.id),
        "filename": document.filename,
        "status": document.status,
    }