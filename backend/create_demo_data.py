"""Fill a development database with a demo workshop.

Creates the company "Demoverkstad" with an administrator, an office user,
a warehouse worker, two technicians, customers, machine cards, parts with
prices and barcodes, batches with best-before dates (one of them expired)
and serial numbers, a main warehouse with zones and shelves, a service van
per technician loaded from the warehouse (first expired first), a few
work orders with priorities and planned days (today, tomorrow and not
planned), the company's prices and a customer with its own hourly rate
and parts discount, an invoiced brake job on the Scania so its machine
card has history (work, travel and a part from the van), an oil change
waiting in the office's billing queue (travel, a call-out, mileage, a
filter and loose oil), and a stock count of zone
B that the warehouse worker has counted (two differences and an unknown
item) and that waits for the administrator's approval, so the whole flow
can be tried at once. All data is made up.

Run after `alembic upgrade head`:

    python create_demo_data.py

It refuses to run if the demo company already exists, and outside
development (ENVIRONMENT must be development, the default): the passwords
below are public.
"""

import uuid

from datetime import timedelta
from decimal import Decimal

from sqlalchemy import select

from app.core.config import settings
from app.database import SessionLocal
from app.security.permissions import UserRole
from app.security.user_service import user_service
from app.tenants.db_models import TenantDB
from app.workshop import billing, ledger, lots, schemas
from app.workshop.field_service import field_service
from app.workshop.locations_service import ensure_default_location
from app.workshop.models import (
    CustomerDB,
    LocationPartLevelDB,
    MachineDB,
    PartBarcodeDB,
    PartDB,
    PartNumberDB,
    StockCountLineDB,
    StockLocationDB,
    StockLotDB,
    StockTransferDB,
    SupplierDB,
    WorkOrderPlannedPartDB,
    WorkSessionDB,
)
from app.workshop.stock_count_service import stock_count_service
from app.workshop.stock_service import stock_service
from app.workshop.work_order_service import work_order_service


SLUG = "demoverkstad"
PASSWORD = "Demo1234!"

USERS = [
    ("admin@demo.se", UserRole.CUSTOMER_ADMIN),
    ("kontor@demo.se", UserRole.OFFICE),
    ("lager@demo.se", UserRole.WAREHOUSE),
    ("patrik@demo.se", UserRole.TECHNICIAN),
    ("sara@demo.se", UserRole.TECHNICIAN),
    # Read-only, e.g. an auditor or the owner who only looks.
    ("revisor@demo.se", UserRole.VIEWER),
]

# Phone numbers are in the range reserved for fiction (070-174 06 xx).
CUSTOMERS = {
    "ekholm": ("Ekholms Åkeri AB", "070-174 06 11", "Industrivägen 4, 745 37 Enköping"),
    "lindqvist": ("Lindqvist Lantbruk", "070-174 06 27", "Gammelgården 2, 749 51 Grillby"),
    "byggmark": ("Bygg & Mark Norden AB", "070-174 06 45", "Kyrkogatan 18, 745 31 Enköping"),
}

# Customer numbers in Pyramid. Bygg & Mark has none yet, so the Pyramid
# tab shows an order waiting for one.
CUSTOMER_NUMBERS = {"ekholm": "10045", "lindqvist": "10112"}

MACHINES = [
    ("MK-1042", "Volvo L60H hjullastare", None, 2018, "ekholm"),
    ("MK-0877", "Scania R450", "KLM 482", 2016, "ekholm"),
    ("MK-1310", "John Deere 6155R", None, 2020, "lindqvist"),
    ("MK-0951", "Toyota Hilux", "BXT 19C", 2019, "byggmark"),
]

# article, name, EAN-13, sales price, purchase price, shelf, stock, unit,
# minimum level. Hose and loose oil are sold by the metre and the litre.
PARTS = [
    ("10-4410", "Bromsskiva fram", "7350012440107", "1450", "870", "14B", "4", "st", "2"),
    ("10-4415", "Bromsbelägg sats fram", "7350012440152", "890", "520", "14B", "6", "st", "4"),
    ("20-1001", "Bromsvätska DOT4 1 l", "7350012010010", "139", "64", "3A", "18", "st", "10"),
    ("30-2200", "Kamremssats", "7350012220006", "2390", "1480", "16C", "2", "st", None),
    ("40-0520", "Motorolja 15W-40 20 l", "7350012405205", "1290", "780", "2A", "5", "st", "3"),
    ("40-0599", "Motorolja 15W-40 lös", "7350012405991", "79", "41", "2B", "182.5", "l", "50"),
    ("40-0610", "Oljefilter", "7350012406103", "245", "120", "8D", "12", "st", "6"),
    ("40-0710", "Luftfilter", "7350012407100", "520", "290", "8D", "3", "st", "4"),
    ("50-1212", "Hydraulslang 1/2 tum", "7350012512125", "310", "150", "11A", "25.5", "m", "10"),
    ("90-0825", "Skruv M8x25", "7350012908256", "4", "1.20", "1A", "200", "st", "100"),
    ("90-0001", "Glödlampa H7", "7350012900014", "65", "28", "1C", "1", "st", "2"),
    ("60-3100", "Hydraulpump kugghjul", "7350012631000", "8900", "5400", "16C", "2", "st", None),
]

# What the vans should carry: van, article, min, max (refill up to max).
VAN_LEVELS = [
    ("BIL-PATRIK", "40-0610", "2", "6"),
    ("BIL-PATRIK", "10-4415", "2", "4"),
    ("BIL-PATRIK", "90-0825", "60", "100"),
    ("BIL-PATRIK", "90-0001", "2", "4"),
    ("BIL-SARA", "40-0610", "2", "6"),
    ("BIL-SARA", "40-0710", "1", "3"),
]

# Parts the office planned on open jobs (order number, article, quantity):
# tomorrow's hydraulic job shows on the pick list.
PLANNED_PARTS = [
    ("1002", "50-1212", "3"),
    ("1002", "90-0825", "8"),
]

# Suppliers (fictional) and which parts they deliver: article -> (supplier,
# the supplier's number, max level, days to deliver).
SUPPLIERS = [
    ("Nordisk Fordonsdel AB", "48120", "order@fordonsdel.example"),
    ("Smörjteknik i Skåne", None, "order@smorjteknik.example"),
    ("Hydraulcenter Syd", "HS-2231", None),
]
PART_SUPPLIERS = {
    "10-4410": ("Nordisk Fordonsdel AB", "NF-BS-4410", "4", 3),
    "10-4415": ("Nordisk Fordonsdel AB", "NF-BB-4415", "8", 3),
    "40-0610": ("Nordisk Fordonsdel AB", "NF-OF-610", "12", 2),
    "40-0710": ("Nordisk Fordonsdel AB", "NF-LF-710", "8", 2),
    "90-0001": ("Nordisk Fordonsdel AB", "NF-H7", "10", 2),
    "20-1001": ("Smörjteknik i Skåne", "ST-DOT4-1", "24", 5),
    "40-0520": ("Smörjteknik i Skåne", "ST-1540-20", "6", 5),
    "40-0599": ("Smörjteknik i Skåne", "ST-1540-BULK", "200", 7),
    "50-1212": ("Hydraulcenter Syd", "HC-12-SL", "40", 4),
}

# Parts traced per batch (with best-before dates) or serial number, and the
# lots of their stock: article -> (tracking, best-before dates, [(number,
# days until best-before, quantity)]). The lots add up to the stock above.
LOTS = {
    "20-1001": ("batch", True, [("DOT4-2611", 40, "6"), ("DOT4-2703", 150, "12")]),
    "40-0520": ("batch", True, [("OL20-2604", -5, "1"), ("OL20-2701", 300, "4")]),
    "40-0599": ("batch", True, [("OL-2609", 20, "82.5"), ("OL-2702", 400, "100")]),
    "60-3100": ("serial", False, [("HP-58213", None, "1"), ("HP-58214", None, "1")]),
}

# Zones of Huvudlager and their shelves.
ZONES = {
    "A": ("Zon A – förbrukning", ["1A", "1C", "2A", "2B", "3A"]),
    "B": ("Zon B – reservdelar", ["8D", "11A", "14B", "16C"]),
}

# Service vans: code, name, technician.
VANS = [
    ("BIL-PATRIK", "Servicebil Patrik", "patrik@demo.se"),
    ("BIL-SARA", "Servicebil Sara", "sara@demo.se"),
]

# Loaded into the vans from the shelves: van, article, quantity.
VAN_STOCK = [
    ("BIL-PATRIK", "10-4415", "2"),
    ("BIL-PATRIK", "20-1001", "2"),
    ("BIL-PATRIK", "40-0610", "4"),
    ("BIL-PATRIK", "90-0825", "50"),
    ("BIL-SARA", "40-0610", "2"),
    ("BIL-SARA", "40-0710", "1"),
    ("BIL-SARA", "40-0599", "20"),
]

# Package barcodes: article, EAN-13, package, units per scan.
PACKAGES = [
    ("90-0825", "7350012908997", "ask", "100"),
]

# The stock count of zone B: what the warehouse worker counted where it
# differs from the stock (article -> quantity, reason), and goods found
# that are not in the register (shelf, description, quantity).
COUNT_NAME = "Inventering zon B"
COUNT_DIFFERENCES = {
    "40-0710": ("1", "shrinkage"),
    "50-1212": ("24", "damaged"),
}
COUNT_UNKNOWN = ("11A", "Blå hydraulslang utan etikett, ca 3 m", "3")

# machine, description, technician
# machine, description, technician, priority, planned day (days from
# today, None for not planned). Numbered from 1001.
ORDERS = [
    ("MK-0877", "Gnissel från bromsar fram. Kontrollera skivor och belägg.", "patrik@demo.se", "high", 0),
    ("MK-1310", "Läckage hydraulik vid trepunktslyft.", "patrik@demo.se", "normal", 1),
    ("MK-0951", "Service 90 000 km och byt glödlampa halvljus vänster.", "sara@demo.se", "normal", 0),
    ("MK-1042", "Varningslampa luftfilter lyser.", None, "low", None),
    ("MK-1042", "Skopan sjunker när maskinen står. Kunden står still.", None, "urgent", 0),
]

# The company's prices excluding VAT. Travel time is billed at the hourly
# rate (no travel rate of its own); call-outs and mileage have a price.
PRICES = {
    "hourly_rate": "895",
    "travel_rate": None,
    "callout_fee": "495",
    "mileage_rate": "6.50",
    "vat_percent": "25",
}

# Ekholms Åkeri has a framework agreement: its own hourly rate and a
# discount on parts.
CUSTOMER_TERMS = {
    "ekholm": {
        "email": "ekonomi@ekholms-akeri.example",
        "hourly_rate": "850",
        "parts_discount_percent": "10",
        "terms": "Ramavtal 2026: 30 dagar netto, 10 % rabatt på reservdelar.",
    },
}

# Jobs already done: an earlier brake job on the Scania, invoiced, for its
# machine card; and an oil change on the tractor finished today, waiting
# in the office's billing queue. Parts are taken from the technician's van.
DONE_JOBS = [
    {
        "order_number": "1000",
        "machine": "MK-0877",
        "technician": "patrik@demo.se",
        "description": "Bromsbelägg fram slitna enligt besiktningen.",
        "parts": [("10-4415", "1")],
        "charges": [("travel_time", "0.5", "Industrivägen 4 tur och retur")],
        "minutes": 72,
        "work_text": "Bytt bromsbelägg fram. Skivorna mätta till 26,2 mm, inom gränsen.",
        "invoiced": True,
    },
    {
        "order_number": "1006",
        "machine": "MK-1310",
        "technician": "sara@demo.se",
        "description": "Oljebyte motor, kunden vill ha det gjort på gården.",
        "parts": [("40-0610", "1"), ("40-0599", "12.5")],
        "charges": [("travel_time", "1", "Grillby tur och retur"), ("callout", "1", None),
                    ("mileage", "46", None)],
        "minutes": 50,
        "work_text": "Bytt motorolja (12,5 l 15W-40) och oljefilter. Inga läckage vid provkörning.",
        "invoiced": False,
    },
]


def _done_job(db, tenant_id: uuid.UUID, job: dict, technician: uuid.UUID, office: uuid.UUID,
              machine_id: uuid.UUID, parts: dict) -> None:
    """A finished job, through the same services as the app: the
    technician starts the clock, takes the parts from the van, registers
    the travel and finishes; the office marks it invoiced if it was. Only
    the start of the work session is moved back, so the job took a while."""
    order = work_order_service.create_work_order(db, tenant_id, schemas.WorkOrderCreate(
        order_number=job["order_number"], description=job["description"],
        machine_id=machine_id, assigned_to=technician,
    ))
    work_order_service.start(db, tenant_id, order.id, technician, UserRole.TECHNICIAN.value)
    for article, quantity in job["parts"]:
        stock_service.create_withdrawal(db, tenant_id, technician, schemas.PartWithdrawalCreate(
            part_id=parts[article].id, work_order_id=order.id, quantity=Decimal(quantity),
        ))
    for kind, quantity, note in job["charges"]:
        field_service.add_charge(db, tenant_id, order.id, technician, UserRole.TECHNICIAN.value,
                                 schemas.WorkOrderChargeCreate(kind=kind, quantity=Decimal(quantity),
                                                               note=note))
    session = db.scalar(select(WorkSessionDB).where(
        WorkSessionDB.work_order_id == order.id, WorkSessionDB.ended_at.is_(None),
    ))
    session.started_at -= timedelta(minutes=job["minutes"])
    db.commit()
    work_order_service.complete(db, tenant_id, order.id, technician, UserRole.TECHNICIAN.value,
                                schemas.WorkOrderComplete(work_text=job["work_text"]))
    if job["invoiced"]:
        work_order_service.mark_invoiced(db, tenant_id, order.id, office)


def _count_zone_b(db, tenant_id: uuid.UUID, counter: uuid.UUID, zone_id: uuid.UUID,
                  unknown_place: uuid.UUID) -> None:
    """A full count of zone B through the same service as the app: counted
    by the warehouse worker and sent for review."""
    count = stock_count_service.create_count(db, tenant_id, counter, schemas.StockCountCreate(
        name=COUNT_NAME, kind="full", location_id=zone_id,
    ))
    lines = db.scalars(select(StockCountLineDB).where(StockCountLineDB.count_id == count.id)).all()
    entries, reasons = [], {}
    for line in lines:
        article = db.get(PartDB, line.part_id).article_number
        if article in COUNT_DIFFERENCES:
            counted, reason = COUNT_DIFFERENCES[article]
            quantity = Decimal(counted)
            reasons[line.id] = reason
        elif line.lot_id is not None:
            quantity = lots.lot_balance(db, tenant_id, line.part_id, line.location_id, line.lot_id)
        else:
            quantity = ledger.balance(db, tenant_id, line.part_id, line.location_id)
        entries.append(schemas.StockCountEntryCreate(line_id=line.id, quantity=quantity))
    stock_count_service.add_entries(
        db, tenant_id, counter, count.id, schemas.StockCountEntries(entries=entries), can_approve=False,
    )
    for line_id, reason in reasons.items():
        stock_count_service.update_line(
            db, tenant_id, count.id, line_id, schemas.StockCountLineUpdate(reason=reason), can_approve=False,
        )
    _, description, quantity = COUNT_UNKNOWN
    stock_count_service.add_unknown(db, tenant_id, counter, count.id, schemas.StockCountUnknownCreate(
        location_id=unknown_place, description=description, quantity=Decimal(quantity),
    ))
    stock_count_service.submit(db, tenant_id, counter, count.id)


def main() -> None:
    if settings.ENVIRONMENT != "development":
        raise SystemExit(
            f"Demodata skapas bara i utveckling (ENVIRONMENT=development), inte i {settings.ENVIRONMENT}."
        )

    db = SessionLocal()
    try:
        if db.scalar(select(TenantDB).where(TenantDB.slug == SLUG)):
            print("Demoverkstaden finns redan. Inget ändrades.")
            return

        tenant = TenantDB(name="Demoverkstad", slug=SLUG, is_active=True)
        db.add(tenant)
        db.commit()

        users = {}
        for email, role in USERS:
            users[email] = user_service.create_user(
                db=db, email=email, password=PASSWORD, role=role, tenant_id=tenant.id,
                via="demodata",
            )

        customers = {}
        for key, (name, phone, address) in CUSTOMERS.items():
            terms = CUSTOMER_TERMS.get(key, {})
            customers[key] = CustomerDB(
                tenant_id=tenant.id, name=name, phone=phone, address=address,
                customer_number=CUSTOMER_NUMBERS.get(key),
                email=terms.get("email"),
                hourly_rate=Decimal(terms["hourly_rate"]) if "hourly_rate" in terms else None,
                parts_discount_percent=Decimal(terms.get("parts_discount_percent", "0")),
                terms=terms.get("terms"),
            )
            db.add(customers[key])
        db.flush()

        machines = {}
        for number, model, reg, year, owner in MACHINES:
            machines[number] = MachineDB(
                tenant_id=tenant.id, machine_number=number, model=model,
                registration_number=reg, year=year, customer_id=customers[owner].id,
            )
            db.add(machines[number])
        db.flush()

        office = users["kontor@demo.se"].id
        warehouse_worker = users["lager@demo.se"].id
        billing.update_prices(db, tenant.id, office, schemas.PricesUpdate(**PRICES))

        main = ensure_default_location(db, tenant.id)
        places: dict[str, StockLocationDB] = {}
        zones: dict[str, StockLocationDB] = {}
        for code, (name, shelves) in ZONES.items():
            zone = StockLocationDB(tenant_id=tenant.id, kind="zone", code=code, name=name,
                                   parent_id=main.id, created_by=warehouse_worker)
            db.add(zone)
            db.flush()
            zones[code] = zone
            for shelf in shelves:
                places[shelf] = StockLocationDB(
                    tenant_id=tenant.id, kind="shelf", code=shelf, name=f"Hylla {shelf}",
                    parent_id=zone.id, created_by=warehouse_worker,
                )
                db.add(places[shelf])
        for code, name, technician in VANS:
            places[code] = StockLocationDB(
                tenant_id=tenant.id, kind="vehicle", code=code, name=name,
                technician_id=users[technician].id, created_by=warehouse_worker,
            )
            db.add(places[code])
        db.flush()

        suppliers = {}
        for supplier_name, customer_number, email in SUPPLIERS:
            suppliers[supplier_name] = SupplierDB(tenant_id=tenant.id, name=supplier_name,
                                                  customer_number=customer_number, email=email)
            db.add(suppliers[supplier_name])
        db.flush()

        parts = {}
        today = lots.today()
        for article, name, barcode, price, purchase, shelf, stock, unit, minimum in PARTS:
            tracking, best_before, lot_rows = LOTS.get(article, ("none", False, []))
            supplier_name, supplier_number, maximum, lead_time = PART_SUPPLIERS.get(article, (None, None, None, None))
            part = PartDB(
                supplier_id=suppliers[supplier_name].id if supplier_name else None,
                supplier_article_number=supplier_number,
                max_level=Decimal(maximum) if maximum else None,
                lead_time_days=lead_time,
                tenant_id=tenant.id, article_number=article, name=name,
                unit=unit, whole_units=unit == "st",
                unit_price=Decimal(price), purchase_price=Decimal(purchase),
                min_level=Decimal(minimum) if minimum else None,
                default_location_id=places[shelf].id,
                tracking=tracking, tracks_best_before=best_before,
            )
            db.add(part)
            db.flush()
            parts[article] = part
            if not lot_rows:
                ledger.post(
                    db, tenant_id=tenant.id, part_id=part.id, location_id=places[shelf].id,
                    kind="opening_balance", quantity=Decimal(stock), user_id=warehouse_worker,
                )
            for number, days, quantity in lot_rows:
                lot = StockLotDB(
                    tenant_id=tenant.id, part_id=part.id, number=number,
                    best_before=today + timedelta(days=days) if days is not None else None,
                    created_by=warehouse_worker,
                )
                db.add(lot)
                db.flush()
                ledger.post(
                    db, tenant_id=tenant.id, part_id=part.id, location_id=places[shelf].id,
                    kind="opening_balance", quantity=Decimal(quantity), user_id=warehouse_worker,
                    lot_id=lot.id,
                )
            db.add(PartNumberDB(tenant_id=tenant.id, part_id=part.id, number=article,
                                kind="primary", created_by=office))
            db.add(PartBarcodeDB(tenant_id=tenant.id, part_id=part.id, code=barcode,
                                 symbology="ean13", created_by=office))
        for article, barcode, package, factor in PACKAGES:
            db.add(PartBarcodeDB(tenant_id=tenant.id, part_id=parts[article].id, code=barcode,
                                 symbology="ean13", package=package, factor=Decimal(factor),
                                 created_by=office))

        for van, article, quantity in VAN_STOCK:
            part = parts[article]
            moved = StockTransferDB(
                tenant_id=tenant.id, part_id=part.id,
                from_location_id=part.default_location_id, to_location_id=places[van].id,
                quantity=Decimal(quantity), user_id=warehouse_worker,
                idempotency_key=uuid.uuid4(),
            )
            db.add(moved)
            db.flush()
            for lot, lot_quantity in lots.lots_for_taking(
                db, tenant.id, part, moved.from_location_id, moved.quantity, None, warehouse_worker,
            ):
                ledger.post(
                    db, tenant_id=tenant.id, part_id=part.id, location_id=moved.from_location_id,
                    kind="transfer_out", quantity=-lot_quantity, user_id=warehouse_worker,
                    transfer_id=moved.id, lot_id=lot.id if lot else None,
                )
                ledger.post(
                    db, tenant_id=tenant.id, part_id=part.id, location_id=moved.to_location_id,
                    kind="transfer_in", quantity=lot_quantity, user_id=warehouse_worker,
                    transfer_id=moved.id, lot_id=lot.id if lot else None,
                )

        db.commit()
        for van, article, minimum, maximum in VAN_LEVELS:
            db.add(LocationPartLevelDB(tenant_id=tenant.id, location_id=places[van].id, part_id=parts[article].id,
                                       min_level=Decimal(minimum), max_level=Decimal(maximum),
                                       updated_by=warehouse_worker))
        db.commit()
        created_orders = {}
        for index, (machine, text, technician, priority, planned_in) in enumerate(ORDERS):
            created_orders[str(1001 + index)] = work_order_service.create_work_order(db, tenant.id, schemas.WorkOrderCreate(
                order_number=str(1001 + index), description=text, machine_id=machines[machine].id,
                assigned_to=users[technician].id if technician else None, priority=priority,
                planned_date=today + timedelta(days=planned_in) if planned_in is not None else None,
            ))
        for number, article, quantity in PLANNED_PARTS:
            db.add(WorkOrderPlannedPartDB(tenant_id=tenant.id, work_order_id=created_orders[number].id,
                                          part_id=parts[article].id, quantity=Decimal(quantity), created_by=office))
        db.commit()
        for job in DONE_JOBS:
            _done_job(db, tenant.id, job, users[job["technician"]].id, office,
                      machines[job["machine"]].id, parts)
        _count_zone_b(db, tenant.id, warehouse_worker, zones["B"].id, places[COUNT_UNKNOWN[0]].id)
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()

    print("Demoverkstaden är skapad i", settings.DATABASE_URL.rsplit("/", 1)[-1])
    print("Logga in med lösenordet", PASSWORD, "och någon av:")
    for email, role in USERS:
        print(f"  {email}  ({role.value})")


if __name__ == "__main__":
    main()
