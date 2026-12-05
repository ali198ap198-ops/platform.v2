"""All workshop endpoints, under /workshop."""

from fastapi import APIRouter

from app.workshop.routers import parts, reconciliations, registry, stock, work_orders


router = APIRouter(prefix="/workshop", tags=["Workshop"])

for module in (work_orders, parts, stock, reconciliations, registry):
    router.include_router(module.router)
