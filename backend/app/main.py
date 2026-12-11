"""The FastAPI application: middleware and the routers of each domain."""

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.audit.router import router as audit_router
from app.conversations.router import router as conversations_router
from app.core import middleware
from app.core.config import settings
from app.core.idempotency import IdempotencyMiddleware, Replay, idempotency_guard, replay_response
from app.core.logging import configure_logging
from app.core.system_router import router as system_router
from app.feedback.router import router as feedback_router
from app.public.router import router as public_router
from app.security.auth_router import router as auth_router
from app.security.users_router import router as users_router
from app.services.assistant.router import router as assistant_router
from app.services.knowledge.router import router as knowledge_router
from app.tenants.router import router as tenants_router
from app.workshop.routers import router as workshop_router


def create_app() -> FastAPI:
    configure_logging()

    docs = settings.API_DOCS
    app = FastAPI(
        title=settings.APP_NAME,
        description="Fältkoll: work orders, stock and field service for workshops",
        version=settings.APP_VERSION,
        root_path=settings.API_ROOT_PATH,
        docs_url="/docs" if docs else None,
        redoc_url=None,
        openapi_url="/openapi.json" if docs else None,
        # Every writing endpoint takes an Idempotency-Key (app/core/idempotency.py).
        dependencies=[Depends(idempotency_guard)],
    )
    app.add_exception_handler(Replay, replay_response)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE"],
        allow_headers=["Authorization", "Content-Type", "Idempotency-Key", "X-Request-ID"],
        expose_headers=["X-Request-ID", "Idempotent-Replayed", "Retry-After", "Content-Disposition"],
    )
    # Outside CORS, inside the request id: stores the answer to a change
    # made with an Idempotency-Key before it is sent.
    app.add_middleware(IdempotencyMiddleware)
    # Added after CORS, so it runs outside it and also covers CORS replies.
    middleware.install(app)

    for router in (
        system_router,
        auth_router,
        users_router,
        tenants_router,
        audit_router,
        workshop_router,
        conversations_router,
        knowledge_router,
        assistant_router,
        feedback_router,
        public_router,
    ):
        app.include_router(router)

    return app


app = create_app()
