"""Every ORM model of the application, in one place.

Alembic and the test fixtures need all tables registered on Base.metadata.
Importing this module guarantees that; use `metadata` from here rather than
Base.metadata directly.
"""

from app.audit.models import AuditLogDB
from app.conversations.models import ConversationDB, MessageDB
from app.core.idempotency import IdempotencyRecordDB
from app.database import Base
from app.feedback.models import FeedbackDB
from app.public.models import ContactRequestDB
from app.security.models import LoginAttemptDB, RefreshTokenDB, UserDB, VerificationCodeDB
from app.services.assistant.models import AssistantProposalDB
from app.services.knowledge.models import KnowledgeChunkDB, KnowledgeDocumentDB
from app.tenants.db_models import TenantDB
import app.workshop.addons.models  # noqa: F401  (the add-ons' tables)

from app.workshop.models import (
    CustomerDB,
    MachineDB,
    PartBarcodeDB,
    PartDB,
    PartNumberDB,
    PartReturnDB,
    PartWithdrawalDB,
    ReconciliationDB,
    StockBalanceDB,
    StockLocationDB,
    StockMovementDB,
    StockReceiptDB,
    StockTransferDB,
    WorkOrderDB,
)


MODELS = (
    TenantDB,
    UserDB,
    RefreshTokenDB,
    LoginAttemptDB,
    VerificationCodeDB,
    ConversationDB,
    MessageDB,
    KnowledgeDocumentDB,
    KnowledgeChunkDB,
    WorkOrderDB,
    PartDB,
    PartNumberDB,
    PartWithdrawalDB,
    ReconciliationDB,
    StockReceiptDB,
    CustomerDB,
    MachineDB,
    PartReturnDB,
    AuditLogDB,
    PartBarcodeDB,
    StockLocationDB,
    StockBalanceDB,
    StockTransferDB,
    StockMovementDB,
    IdempotencyRecordDB,
    FeedbackDB,
    AssistantProposalDB,
    ContactRequestDB,
)

metadata = Base.metadata
