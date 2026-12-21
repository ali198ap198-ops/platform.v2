"""User administration.

Platform administrators manage every user. A customer administrator
manages workshop manager, office, warehouse, technician and viewer users
in their own tenant only; a workshop manager the same without workshop
managers (COMPANY_USER_ADMINS). Deactivating a user or setting a new password signs the
user out everywhere.
"""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.database import get_db
from app.security.dependencies import CurrentUser, get_current_user
from app.security.models import UserDB
from app.security.permissions import COMPANY_USER_ADMINS, UserRole
from app.security.schemas import (
    PasswordResetRequest,
    password_problem,
    UserCreateRequest,
    UserResponse,
    UserRoleUpdateRequest,
    UserStatusUpdateRequest,
)
from app.security.session_service import session_service
from app.security.user_service import user_service
from app.tenants.db_models import TenantDB


router = APIRouter(prefix="/users", tags=["Users"])

ADMIN_ROLES = {UserRole.PLATFORM_ADMIN, *COMPANY_USER_ADMINS}


def _forbidden(detail: str) -> HTTPException:
    return HTTPException(status_code=403, detail=detail)


def _require_admin(user: CurrentUser) -> None:
    if user.role not in ADMIN_ROLES:
        raise _forbidden("Du saknar behörighet.")


def _own_tenant(user: CurrentUser) -> UUID:
    if user.tenant_id is None:
        raise _forbidden("Du saknar en kopplad kundmiljö.")
    return UUID(user.tenant_id)


def _company_admin(user: CurrentUser) -> bool:
    return user.role in COMPANY_USER_ADMINS


def _managed_roles(user: CurrentUser) -> set[UserRole]:
    return COMPANY_USER_ADMINS.get(UserRole(user.role), set())


def _require_managed(user: CurrentUser, target: UserDB) -> None:
    """A company's own user administrator only manages the roles below them."""
    if _company_admin(user) and target.role not in {role.value for role in _managed_roles(user)}:
        raise _forbidden("Du får inte ändra denna användare.")


def _keep_one_admin(db: Session, target: UserDB) -> None:
    """A company never loses its last active administrator: without one,
    nobody there can add users, change roles or reset passwords."""
    if target.role != UserRole.CUSTOMER_ADMIN.value or not target.is_active:
        return
    others = db.scalar(
        select(func.count()).select_from(UserDB).where(
            UserDB.tenant_id == target.tenant_id,
            UserDB.role == UserRole.CUSTOMER_ADMIN.value,
            UserDB.is_active.is_(True),
            UserDB.id != target.id,
        )
    )
    if not others:
        raise HTTPException(
            status_code=409,
            detail="Företaget måste ha minst en aktiv administratör. Gör någon annan till administratör först.",
        )


def _require_existing_tenant(db: Session, tenant_id: UUID) -> None:
    if db.get(TenantDB, tenant_id) is None:
        raise HTTPException(status_code=404, detail="Kundmiljön hittades inte.")


def _target_user(db: Session, user: CurrentUser, user_id: UUID) -> UserDB:
    """The user to change. A customer administrator only reaches users in
    their own tenant."""
    target = user_service.get_user_by_id(db, user_id)

    if target is None:
        raise HTTPException(status_code=404, detail="Användaren hittades inte.")

    if _company_admin(user) and (
        user.tenant_id is None or str(target.tenant_id) != user.tenant_id
    ):
        raise _forbidden("Du saknar åtkomst till användaren.")

    return target


@router.post("", response_model=UserResponse)
def create_user(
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
                raise HTTPException(status_code=400, detail="En kundmiljö måste anges.")
            _require_existing_tenant(db, data.tenant_id)
            tenant_id = data.tenant_id

    elif _company_admin(user):
        if data.role not in _managed_roles(user):
            raise _forbidden("Du får inte skapa denna användarroll.")
        # Always the admin's own tenant, whatever the request says.
        tenant_id = _own_tenant(user)
        _require_existing_tenant(db, tenant_id)

    else:
        raise _forbidden("Du saknar behörighet att skapa användare.")

    actor_id = UUID(user.user_id)
    try:
        return user_service.create_user(
            db=db,
            email=data.email,
            password=data.password,
            role=data.role,
            tenant_id=tenant_id,
            actor_id=actor_id,
        )
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@router.get("", response_model=list[UserResponse])
def list_users(
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
):
    if user.role == UserRole.PLATFORM_ADMIN:
        return user_service.list_users(db)

    if _company_admin(user):
        return user_service.get_users_by_tenant(db=db, tenant_id=_own_tenant(user))

    raise _forbidden("Du saknar behörighet att lista användare.")


@router.patch("/{user_id}/role", response_model=UserResponse)
def update_user_role(
    user_id: UUID,
    data: UserRoleUpdateRequest,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
):
    _require_admin(user)

    if str(user.user_id) == str(user_id):
        raise _forbidden("Du får inte ändra din egen roll.")

    target = _target_user(db, user, user_id)
    _require_managed(user, target)

    if _company_admin(user) and data.role not in _managed_roles(user):
        raise _forbidden("Du får inte tilldela denna roll.")

    if user.role == UserRole.PLATFORM_ADMIN:
        if data.role == UserRole.PLATFORM_ADMIN and target.tenant_id is not None:
            raise HTTPException(
                status_code=400,
                detail="Plattformsadministratörer får inte tillhöra en kundmiljö.",
            )
        if data.role != UserRole.PLATFORM_ADMIN and target.tenant_id is None:
            raise HTTPException(
                status_code=400,
                detail="Användaren måste tillhöra en kundmiljö.",
            )

    if data.role != UserRole.CUSTOMER_ADMIN:
        _keep_one_admin(db, target)

    # The role is read on every request, so it takes effect at once.
    return user_service.update_user_role(
        db=db, user=target, role=data.role, actor_id=UUID(user.user_id),
    )


@router.patch("/{user_id}/status", response_model=UserResponse)
def update_user_status(
    user_id: UUID,
    data: UserStatusUpdateRequest,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
):
    _require_admin(user)

    if str(user.user_id) == str(user_id) and not data.is_active:
        raise _forbidden("Du får inte inaktivera ditt eget konto.")

    target = _target_user(db, user, user_id)

    _require_managed(user, target)

    if not data.is_active:
        _keep_one_admin(db, target)
        session_service.revoke_all(db, target.id)
    return user_service.update_user_status(
        db=db, user=target, is_active=data.is_active, actor_id=UUID(user.user_id),
    )


@router.post("/{user_id}/password", status_code=204)
def reset_user_password(
    user_id: UUID,
    data: PasswordResetRequest,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
):
    """Set a new password for someone who has forgotten theirs. They are
    signed out everywhere and sign in with the new password."""
    _require_admin(user)

    if str(user.user_id) == str(user_id):
        raise _forbidden("Byt ditt eget lösenord under Mitt konto.")

    target = _target_user(db, user, user_id)
    _require_managed(user, target)

    problem = password_problem(data.new_password, target.email)
    if problem:
        raise HTTPException(status_code=422, detail=problem)

    session_service.revoke_all(db, target.id)
    user_service.set_password(
        db=db, user=target, password=data.new_password, actor_id=UUID(user.user_id),
    )
