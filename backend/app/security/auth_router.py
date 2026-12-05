from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.security.auth import create_access_token
from app.security.dependencies import CurrentUser, get_current_user
from app.security.login_service import login_service
from app.security.schemas import LoginRequest, TokenResponse, UserResponse
from app.security.user_service import user_service


router = APIRouter(prefix="/auth", tags=["Auth"])


@router.post("/login", response_model=TokenResponse)
def login(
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

    return TokenResponse(access_token=create_access_token(str(user.id)))


@router.get("/me", response_model=UserResponse)
def get_current_user_profile(
    db: Session = Depends(get_db),
    current_user: CurrentUser = Depends(get_current_user),
):
    user = user_service.get_user_by_id(
        db=db,
        user_id=UUID(current_user.user_id),
    )

    if user is None:
        raise HTTPException(status_code=404, detail="Användaren hittades inte.")

    return user
