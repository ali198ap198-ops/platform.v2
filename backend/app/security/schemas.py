from uuid import UUID

from pydantic import BaseModel, EmailStr, Field, model_validator

from app.security.permissions import UserRole


MIN_PASSWORD_LENGTH = 12
# Hashing cost grows with length; longer input is refused before hashing.
MAX_PASSWORD_LENGTH = 128


def password_problem(password: str, email: str | None = None) -> str | None:
    """Why `password` is not acceptable as a new password, or None."""
    if len(password) < MIN_PASSWORD_LENGTH:
        return f"Lösenordet måste ha minst {MIN_PASSWORD_LENGTH} tecken."
    if len(password) > MAX_PASSWORD_LENGTH:
        return f"Lösenordet får ha högst {MAX_PASSWORD_LENGTH} tecken."
    if len(set(password)) < 4:
        return "Lösenordet är för enkelt."
    if email and email.split("@")[0].lower() in password.lower():
        return "Lösenordet får inte innehålla e-postadressen."
    return None


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=MAX_PASSWORD_LENGTH)


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    # Seconds until the access token expires.
    expires_in: int


class PasswordChangeRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=MAX_PASSWORD_LENGTH)
    new_password: str = Field(max_length=MAX_PASSWORD_LENGTH)


class PasswordResetRequest(BaseModel):
    new_password: str = Field(max_length=MAX_PASSWORD_LENGTH)


class UserCreateRequest(BaseModel):
    email: EmailStr
    password: str = Field(max_length=MAX_PASSWORD_LENGTH)
    role: UserRole
    tenant_id: UUID | None = None

    @model_validator(mode="after")
    def strong_password(self):
        problem = password_problem(self.password, self.email)
        if problem:
            raise ValueError(problem)
        return self


class UserResponse(BaseModel):
    id: UUID
    email: EmailStr
    role: UserRole
    tenant_id: UUID | None
    is_active: bool

    model_config = {
        "from_attributes": True
    }


class UserRoleUpdateRequest(BaseModel):
    role: UserRole


class UserStatusUpdateRequest(BaseModel):
    is_active: bool

