from sqlalchemy.orm import Session

from app.security.models import UserDB
from app.security.user_service import user_service
from app.security.password import verify_password


class LoginService:

    def authenticate_user(
        self,
        db: Session,
        email: str,
        password: str,
    ) -> UserDB | None:

        user = user_service.get_user_by_email(
            db,
            email,
        )

        if user is None:
            return None

        if not user.is_active:
            return None

        if not verify_password(
            password,
            user.hashed_password,
        ):
            return None

        return user


login_service = LoginService()