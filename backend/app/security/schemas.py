from uuid import UUID

from pydantic import BaseModel, EmailStr, Field

from app.security.permissions import UserRole


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1)


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


class UserCreateRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=12)
    role: UserRole
    tenant_id: UUID | None = None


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


class UserRoleUpdateRequest(BaseModel):
    role: UserRole


class UserStatusUpdateRequest(BaseModel):
    is_active: bool