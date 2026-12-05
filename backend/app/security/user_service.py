from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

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
    ) -> UserDB:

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
            db.commit()
            db.refresh(user)

        except IntegrityError:
            db.rollback()
            raise ValueError("Användaren kunde inte skapas. Kontrollera e-postadress och kundmiljö.")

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
    ) -> UserDB:
        user.role = role.value
        db.commit()
        db.refresh(user)
        return user


    def update_user_status(
        self,
        db: Session,
        user: UserDB,
        is_active: bool,
    ) -> UserDB:
        user.is_active = is_active
        db.commit()
        db.refresh(user)
        return user

    def get_user_by_id(
        self,
        db: Session,
        user_id,
    ) -> UserDB | None:
        return db.get(UserDB, user_id)

    def update_user_role(
        self,
        db: Session,
        user: UserDB,
        role: UserRole,
    ) -> UserDB:
        user.role = role.value
        db.commit()
        db.refresh(user)
        return user

    def update_user_status(
        self,
        db: Session,
        user: UserDB,
        is_active: bool,
    ) -> UserDB:
        user.is_active = is_active
        db.commit()
        db.refresh(user)
        return user


user_service = UserService()