"""All workshop endpoints, under /workshop."""

from fastapi import APIRouter

from app.workshop.routers import (
    integration,
    locations,
    lots,
    parts,
    purchasing,
    reconciliations,
    refill,
    registry,
    reports,
    stock,
    stock_counts,
    work_orders,
)


router = APIRouter(prefix="/workshop", tags=["Workshop"])

for module in (
    work_orders, parts, lots, stock, locations, reconciliations, stock_counts, registry, reports, integration,
    purchasing, refill,
):
    router.include_router(module.router)
