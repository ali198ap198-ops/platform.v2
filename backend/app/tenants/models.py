from pydantic import BaseModel, Field
from datetime import datetime, timezone
from uuid import UUID, uuid4


class Tenant(BaseModel):
    id: UUID = Field(default_factory=uuid4)
    name: str
    slug: str
    is_active: bool = True
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(timezone.utc)
    )


class TenantCreate(BaseModel):
    name: str
    slug: str