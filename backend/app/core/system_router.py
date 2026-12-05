from fastapi import APIRouter

from app.core.config import settings


router = APIRouter(tags=["System"])


@router.get("/")
def root():
    return {
        "platform": settings.APP_NAME,
        "version": settings.APP_VERSION,
        "status": "running",
    }


@router.get("/health")
def health():
    return {
        "status": "healthy",
        "service": "backend",
    }
