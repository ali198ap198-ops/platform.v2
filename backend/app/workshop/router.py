
import uuid

from fastapi import APIRouter, Depends, Header, HTTPException, Response, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.security.dependencies import CurrentUser, require_permission
from app.security.permissions import Permission, UserRole
from app.workshop import schemas
from app.workshop.jobs_service import jobs_service
from app.workshop.service import workshop_service


router = APIRouter(
    prefix="/workshop",
    tags=["Workshop"],
)


def require_workshop_permission(permission: Permission):
    """Require `permission` and a tenant-bound workshop user.

    Platform administrators hold every permission globally, but workshop
    data is tenant data: they are denied explicitly so these endpoints
    never grant cross-tenant access.
    """

    def checker(
        user: CurrentUser = Depends(require_permission(permission)),
    ) -> CurrentUser:

        if user.role == UserRole.PLATFORM_ADMIN:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Platform administrators cannot access workshop data",
            )

        get_tenant_id(user)

        return user

    return checker


def get_tenant_id(current_user) -> uuid.UUID:
    if not current_user.tenant_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="User has no assigned tenant",
        )

    return uuid.UUID(current_user.tenant_id)


@router.post(
    "/work-orders",
    response_model=schemas.WorkOrderResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_work_order(
    data: schemas.WorkOrderCreate,
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.MANAGE_WORKSHOP)
    ),
):
    return jobs_service.create_work_order(
        db=db,
        tenant_id=get_tenant_id(current_user),
        data=data,
    )


@router.get(
    "/work-orders",
    response_model=list[schemas.WorkOrderResponse],
)
def get_work_orders(
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.VIEW_DATA)
    ),
):
    return workshop_service.get_work_orders(
        db=db,
        tenant_id=get_tenant_id(current_user),
    )


@router.post(
    "/parts",
    response_model=schemas.PartResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_part(
    data: schemas.PartCreate,
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.MANAGE_WORKSHOP)
    ),
):
    return workshop_service.create_part(
        db=db,
        tenant_id=get_tenant_id(current_user),
        data=data,
        created_by=uuid.UUID(current_user.user_id),
    )


@router.get(
    "/parts",
    response_model=list[schemas.PartResponse],
)
def get_parts(
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.VIEW_DATA)
    ),
):
    return workshop_service.get_parts(
        db=db,
        tenant_id=get_tenant_id(current_user),
    )


@router.get(
    "/parts/{part_id}/numbers",
    response_model=list[schemas.PartNumberResponse],
)
def get_part_numbers(
    part_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.VIEW_DATA)
    ),
):
    return workshop_service.get_part_numbers(
        db=db,
        tenant_id=get_tenant_id(current_user),
        part_id=part_id,
    )


@router.post(
    "/parts/{part_id}/aliases",
    response_model=schemas.PartNumberResponse,
    status_code=status.HTTP_201_CREATED,
)
def add_part_alias(
    part_id: uuid.UUID,
    data: schemas.PartAliasCreate,
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.MANAGE_WORKSHOP)
    ),
):
    return workshop_service.add_alias(
        db=db,
        tenant_id=get_tenant_id(current_user),
        part_id=part_id,
        user_id=uuid.UUID(current_user.user_id),
        data=data,
    )


@router.post(
    "/parts/{part_id}/numbers/{number_id}/retire",
    response_model=schemas.PartNumberResponse,
)
def retire_part_alias(
    part_id: uuid.UUID,
    number_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.MANAGE_WORKSHOP)
    ),
):
    return workshop_service.retire_alias(
        db=db,
        tenant_id=get_tenant_id(current_user),
        part_id=part_id,
        number_id=number_id,
        user_id=uuid.UUID(current_user.user_id),
    )


@router.post(
    "/parts/{part_id}/primary-number",
    response_model=schemas.PartResponse,
)
def change_part_primary_number(
    part_id: uuid.UUID,
    data: schemas.PrimaryNumberChange,
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.MANAGE_WORKSHOP)
    ),
):
    return workshop_service.change_primary_number(
        db=db,
        tenant_id=get_tenant_id(current_user),
        part_id=part_id,
        user_id=uuid.UUID(current_user.user_id),
        data=data,
    )


@router.post(
    "/withdrawals",
    response_model=schemas.PartWithdrawalResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_withdrawal(
    data: schemas.PartWithdrawalCreate,
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.REGISTER_WITHDRAWALS)
    ),
):
    return workshop_service.create_withdrawal(
        db=db,
        tenant_id=get_tenant_id(current_user),
        user_id=uuid.UUID(current_user.user_id),
        data=data,
    )


@router.get(
    "/withdrawals",
    response_model=list[schemas.PartWithdrawalResponse],
)
def get_withdrawals(
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.VIEW_DATA)
    ),
):
    return workshop_service.get_withdrawals(
        db=db,
        tenant_id=get_tenant_id(current_user),
    )


@router.post(
    "/receipts",
    response_model=schemas.StockReceiptResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_receipt(
    data: schemas.StockReceiptCreate,
    response: Response,
    idempotency_key: uuid.UUID = Header(
        alias="Idempotency-Key",
        description=(
            "UUID chosen by the client for one logical receipt. Send the "
            "same key when retrying the same receipt; use a new key for "
            "every new receipt."
        ),
    ),
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.MANAGE_WORKSHOP)
    ),
):
    """Register a goods receipt, at most once per Idempotency-Key.

    201: created. 200 with `Idempotent-Replayed: true`: the same request was
    already registered; the original receipt is returned and stock is not
    changed again. 409: the key was already used for a different receipt.
    422: the header is missing or not a UUID.
    """
    receipt, created = workshop_service.create_receipt(
        db=db,
        tenant_id=get_tenant_id(current_user),
        user_id=uuid.UUID(current_user.user_id),
        idempotency_key=idempotency_key,
        data=data,
    )

    if not created:
        response.status_code = status.HTTP_200_OK
        response.headers["Idempotent-Replayed"] = "true"

    return receipt


@router.get(
    "/receipts",
    response_model=list[schemas.StockReceiptResponse],
)
def get_receipts(
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.VIEW_DATA)
    ),
):
    return workshop_service.get_receipts(
        db=db,
        tenant_id=get_tenant_id(current_user),
    )


@router.post(
    "/reconciliations",
    response_model=schemas.ReconciliationResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_reconciliation(
    data: schemas.ReconciliationCreate,
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.MANAGE_WORKSHOP)
    ),
):
    return workshop_service.create_reconciliation(
        db=db,
        tenant_id=get_tenant_id(current_user),
        user_id=uuid.UUID(current_user.user_id),
        data=data,
    )


@router.get(
    "/reconciliations",
    response_model=list[schemas.ReconciliationResponse],
)
def get_reconciliations(
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.VIEW_DATA)
    ),
):
    return workshop_service.get_reconciliations(
        db=db,
        tenant_id=get_tenant_id(current_user),
    )


@router.get(
    "/users",
    response_model=list[schemas.WorkshopUserIdentity],
)
def get_workshop_users(
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.VIEW_DATA)
    ),
):
    """Identities (id, email) of users referenced in workshop records.

    Lets every workshop role show who registered or changed a record
    without the MANAGE_USERS permission that GET /users requires.
    """
    return workshop_service.get_user_identities(
        db=db,
        tenant_id=get_tenant_id(current_user),
    )


@router.post(
    "/reconciliations/{reconciliation_id}/review",
    response_model=schemas.ReconciliationResponse,
)
def review_reconciliation(
    reconciliation_id: uuid.UUID,
    data: schemas.ReconciliationReview,
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.MANAGE_WORKSHOP)
    ),
):
    return workshop_service.review_reconciliation(
        db=db,
        tenant_id=get_tenant_id(current_user),
        reconciliation_id=reconciliation_id,
        reviewer_id=uuid.UUID(current_user.user_id),
        decision=data.decision,
    )


# -------------------------
# The technician's job flow
# -------------------------

def _role(current_user) -> str:
    role = current_user.role
    return role.value if isinstance(role, UserRole) else str(role)


@router.get(
    "/technicians",
    response_model=list[schemas.WorkshopUserIdentity],
)
def get_technicians(
    db: Session = Depends(get_db),
    current_user=Depends(require_workshop_permission(Permission.VIEW_DATA)),
):
    """Who can be given a job: active technicians and admins of the company."""
    return jobs_service.get_technicians(db, get_tenant_id(current_user))


@router.get("/customers", response_model=list[schemas.CustomerResponse])
def get_customers(
    db: Session = Depends(get_db),
    current_user=Depends(require_workshop_permission(Permission.VIEW_DATA)),
):
    return jobs_service.get_customers(db, get_tenant_id(current_user))


@router.post(
    "/customers",
    response_model=schemas.CustomerResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_customer(
    data: schemas.CustomerCreate,
    db: Session = Depends(get_db),
    current_user=Depends(require_workshop_permission(Permission.MANAGE_WORKSHOP)),
):
    return jobs_service.create_customer(db, get_tenant_id(current_user), data)


@router.get("/machines", response_model=list[schemas.MachineResponse])
def get_machines(
    db: Session = Depends(get_db),
    current_user=Depends(require_workshop_permission(Permission.VIEW_DATA)),
):
    return jobs_service.get_machines(db, get_tenant_id(current_user))


@router.post(
    "/machines",
    response_model=schemas.MachineResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_machine(
    data: schemas.MachineCreate,
    db: Session = Depends(get_db),
    current_user=Depends(require_workshop_permission(Permission.MANAGE_WORKSHOP)),
):
    return jobs_service.create_machine(db, get_tenant_id(current_user), data)


@router.get(
    "/work-orders/{work_order_id}",
    response_model=schemas.WorkOrderDetail,
)
def get_work_order_detail(
    work_order_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user=Depends(require_workshop_permission(Permission.VIEW_DATA)),
):
    """Customer, machine card with history, material and invoice basis."""
    return jobs_service.detail(db, get_tenant_id(current_user), work_order_id)


@router.patch(
    "/work-orders/{work_order_id}",
    response_model=schemas.WorkOrderResponse,
)
def update_work_order(
    work_order_id: uuid.UUID,
    data: schemas.WorkOrderUpdate,
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.REGISTER_WITHDRAWALS)
    ),
):
    """Technicians write the work text; the office also assigns and adjusts hours."""
    return jobs_service.update_work_order(
        db, get_tenant_id(current_user), work_order_id,
        uuid.UUID(current_user.user_id), _role(current_user), data,
    )


@router.post(
    "/work-orders/{work_order_id}/start",
    response_model=schemas.WorkOrderResponse,
)
def start_work_order(
    work_order_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.REGISTER_WITHDRAWALS)
    ),
):
    return jobs_service.start(
        db, get_tenant_id(current_user), work_order_id,
        uuid.UUID(current_user.user_id), _role(current_user),
    )


@router.post(
    "/work-orders/{work_order_id}/pause",
    response_model=schemas.WorkOrderResponse,
)
def pause_work_order(
    work_order_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.REGISTER_WITHDRAWALS)
    ),
):
    return jobs_service.pause(
        db, get_tenant_id(current_user), work_order_id,
        uuid.UUID(current_user.user_id), _role(current_user),
    )


@router.post(
    "/work-orders/{work_order_id}/complete",
    response_model=schemas.WorkOrderResponse,
)
def complete_work_order(
    work_order_id: uuid.UUID,
    data: schemas.WorkOrderComplete,
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.REGISTER_WITHDRAWALS)
    ),
):
    """Stop the clock and send the job to invoicing."""
    return jobs_service.complete(
        db, get_tenant_id(current_user), work_order_id,
        uuid.UUID(current_user.user_id), _role(current_user), data,
    )


@router.post(
    "/work-orders/{work_order_id}/reopen",
    response_model=schemas.WorkOrderResponse,
)
def reopen_work_order(
    work_order_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user=Depends(require_workshop_permission(Permission.MANAGE_WORKSHOP)),
):
    return jobs_service.reopen(db, get_tenant_id(current_user), work_order_id)


@router.post(
    "/work-orders/{work_order_id}/invoiced",
    response_model=schemas.WorkOrderResponse,
)
def mark_work_order_invoiced(
    work_order_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user=Depends(require_workshop_permission(Permission.MANAGE_WORKSHOP)),
):
    return jobs_service.mark_invoiced(
        db, get_tenant_id(current_user), work_order_id, uuid.UUID(current_user.user_id),
    )


@router.post(
    "/returns",
    response_model=schemas.PartReturnResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_return(
    data: schemas.PartReturnCreate,
    db: Session = Depends(get_db),
    current_user=Depends(
        require_workshop_permission(Permission.REGISTER_WITHDRAWALS)
    ),
):
    """Return unused material from a work order to stock."""
    return jobs_service.create_return(
        db, get_tenant_id(current_user), uuid.UUID(current_user.user_id), data,
    )


@router.patch(
    "/parts/{part_id}",
    response_model=schemas.PartResponse,
)
def update_part(
    part_id: uuid.UUID,
    data: schemas.PartUpdate,
    db: Session = Depends(get_db),
    current_user=Depends(require_workshop_permission(Permission.MANAGE_WORKSHOP)),
):
    """Name, description, price and shelf location."""
    return jobs_service.update_part(db, get_tenant_id(current_user), part_id, data)
