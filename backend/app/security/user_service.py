from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.security.models import UserDB
from app.security.password import hash_password
from app.security.permissions import UserRole


class UserService:

    def create_user(
        self,
        db: Session,
        email: str,
        password: str,
        role: UserRole,
        tenant_id=None,
        actor_id=None,
        via: str | None = None,
    ) -> UserDB:
        """A new user. actor_id is who created it; None for a server
        command or script, which `via` names."""

        normalized_email = email.strip().lower()

        existing_user = db.scalar(
            select(UserDB).where(
                UserDB.email == normalized_email
            )
        )

        if existing_user:
            raise ValueError("Användaren finns redan.")

        user = UserDB(
            email=normalized_email,
            hashed_password=hash_password(password),
            role=role.value,
            tenant_id=tenant_id,
        )

        try:
            db.add(user)
            db.flush()
            details = {"email": user.email, "role": user.role}
            if via:
                details["via"] = via
            record(db, AuditAction.USER_CREATED, tenant_id=tenant_id, actor_id=actor_id,
                   entity_type="user", entity_id=user.id, details=details)
            db.commit()
            db.refresh(user)

        except IntegrityError as error:
            db.rollback()
            raise ValueError("Användaren kunde inte skapas. Kontrollera e-postadress och kundmiljö.") from error

        return user

    def get_user_by_email(
        self,
        db: Session,
        email: str,
    ) -> UserDB | None:

        normalized_email = email.strip().lower()

        return db.scalar(
            select(UserDB).where(
                UserDB.email == normalized_email
            )
        )

    def get_users_by_tenant(
        self,
        db: Session,
        tenant_id,
    ) -> list[UserDB]:

        return list(
            db.scalars(
                select(UserDB).where(
                    UserDB.tenant_id == tenant_id
                )
            ).all()
        )


    def update_user_role(
        self,
        db: Session,
        user: UserDB,
        role: UserRole,
        actor_id,
    ) -> UserDB:
        if user.role != role.value:
            record(db, AuditAction.USER_ROLE_CHANGED, tenant_id=user.tenant_id,
                   actor_id=actor_id, entity_type="user", entity_id=user.id,
                   details={"email": user.email, "from": user.role, "to": role.value})
            user.role = role.value
        db.commit()
        db.refresh(user)
        return user


    def update_user_status(
        self,
        db: Session,
        user: UserDB,
        is_active: bool,
        actor_id,
    ) -> UserDB:
        if user.is_active != is_active:
            action = AuditAction.USER_ACTIVATED if is_active else AuditAction.USER_DEACTIVATED
            record(db, action, tenant_id=user.tenant_id, actor_id=actor_id,
                   entity_type="user", entity_id=user.id, details={"email": user.email})
            user.is_active = is_active
        db.commit()
        db.refresh(user)
        return user

    def set_password(self, db: Session, user: UserDB, password: str, actor_id) -> None:
        """A new password set by an administrator."""
        user.hashed_password = hash_password(password)
        record(db, AuditAction.USER_PASSWORD_RESET, tenant_id=user.tenant_id,
               actor_id=actor_id, entity_type="user", entity_id=user.id,
               details={"email": user.email})
        db.commit()

    def list_users(self, db: Session) -> list[UserDB]:
        return list(db.scalars(select(UserDB).order_by(UserDB.email)).all())

    def get_user_by_id(
        self,
        db: Session,
        user_id,
    ) -> UserDB | None:
        return db.get(UserDB, user_id)


user_service = UserService()