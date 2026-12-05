"""Signing in, refreshing the session, signing out, changing password."""

from uuid import UUID

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.core.client_ip import client_ip
from app.core.config import settings
from app.database import get_db
from app.security.dependencies import CurrentUser, get_current_user
from app.security.schemas import (
    LoginRequest,
    PasswordChangeRequest,
    TokenResponse,
    UserResponse,
    password_problem,
)
from app.security.session_service import (
    IssuedSession,
    LoginFailed,
    LoginThrottled,
    RefreshFailed,
    session_service,
)
from app.security.user_service import user_service


router = APIRouter(prefix="/auth", tags=["Auth"])

REFRESH_COOKIE = "faltkoll_refresh"
WRONG_CREDENTIALS = "Felaktig e-postadress eller lösenord."
SESSION_ENDED = "Sessionen har gått ut. Logga in igen."


def _cookie_path() -> str:
    # Only sent to the auth endpoints, not with every API call.
    return f"{settings.API_ROOT_PATH.rstrip('/')}/auth"


def _start(response: Response, issued: IssuedSession) -> TokenResponse:
    response.set_cookie(
        REFRESH_COOKIE,
        issued.refresh_token,
        max_age=settings.REFRESH_TOKEN_DAYS * 24 * 3600,
        path=_cookie_path(),
        secure=settings.COOKIE_SECURE,
        httponly=True,
        samesite="strict",
    )
    response.headers["Cache-Control"] = "no-store"
    return TokenResponse(
        access_token=issued.access_token,
        expires_in=settings.ACCESS_TOKEN_MINUTES * 60,
    )


def _end(response: Response) -> None:
    response.delete_cookie(
        REFRESH_COOKIE,
        path=_cookie_path(),
        secure=settings.COOKIE_SECURE,
        httponly=True,
        samesite="strict",
    )


@router.post("/login", response_model=TokenResponse)
def login(
    data: LoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    try:
        issued = session_service.login(db, data.email, data.password, client_ip(request))
    except LoginThrottled as error:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="För många misslyckade inloggningar. Försök igen om en stund.",
            headers={"Retry-After": str(error.retry_after_seconds)},
        ) from None
    except LoginFailed:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=WRONG_CREDENTIALS,
        ) from None

    return _start(response, issued)


@router.post("/refresh", response_model=TokenResponse)
def refresh(
    response: Response,
    refresh_token: str | None = Cookie(default=None, alias=REFRESH_COOKIE),
    db: Session = Depends(get_db),
):
    """A new access token, from the refresh cookie. The cookie is replaced."""
    try:
        if not refresh_token:
            raise RefreshFailed()
        issued = session_service.refresh(db, refresh_token)
    except RefreshFailed:
        ended = JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED,
            content={"detail": SESSION_ENDED},
        )
        _end(ended)
        return ended

    return _start(response, issued)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(
    refresh_token: str | None = Cookie(default=None, alias=REFRESH_COOKIE),
    db: Session = Depends(get_db),
):
    if refresh_token:
        session_service.logout(db, refresh_token)
    ended = Response(status_code=status.HTTP_204_NO_CONTENT)
    _end(ended)
    return ended


@router.post("/password", response_model=TokenResponse)
def change_password(
    data: PasswordChangeRequest,
    response: Response,
    db: Session = Depends(get_db),
    current_user: CurrentUser = Depends(get_current_user),
):
    """Change your own password. Every other session is signed out."""
    user = user_service.get_user_by_id(db, UUID(current_user.user_id))

    if user is None:
        raise HTTPException(status_code=404, detail="Användaren hittades inte.")

    problem = password_problem(data.new_password, user.email)
    if problem:
        raise HTTPException(status_code=422, detail=problem)

    try:
        issued = session_service.change_password(
            db, user, data.current_password, data.new_password,
        )
    except LoginFailed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Nuvarande lösenord stämmer inte.",
        ) from None

    return _start(response, issued)


@router.get("/me", response_model=UserResponse)
def get_current_user_profile(
    db: Session = Depends(get_db),
    current_user: CurrentUser = Depends(get_current_user),
):
    user = user_service.get_user_by_id(db=db, user_id=UUID(current_user.user_id))

    if user is None:
        raise HTTPException(status_code=404, detail="Användaren hittades inte.")

    return user
