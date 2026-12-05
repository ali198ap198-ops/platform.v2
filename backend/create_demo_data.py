"""Fill a development database with a demo workshop.

Creates the company "Demoverkstad" with an administrator, an office user,
a warehouse worker, two technicians, customers, machine cards, parts with prices, shelves and barcodes, and a few
work orders, so the whole flow can be tried at once. All data is made up.

Run after `alembic upgrade head`:

    python create_demo_data.py

It refuses to run if the demo company already exists, and outside
development (ENVIRONMENT must be development, the default): the passwords
below are public.
"""

from decimal import Decimal

from sqlalchemy import select

from app.core.config import settings
from app.database import SessionLocal
from app.security.permissions import UserRole
from app.security.user_service import user_service
from app.tenants.db_models import TenantDB
from app.workshop.models import (
    CustomerDB,
    MachineDB,
    PartDB,
    PartNumberDB,
    WorkOrderDB,
)


SLUG = "demoverkstad"
PASSWORD = "Demo1234!"

USERS = [
    ("admin@demo.se", UserRole.CUSTOMER_ADMIN),
    ("kontor@demo.se", UserRole.OFFICE),
    ("lager@demo.se", UserRole.WAREHOUSE),
    ("patrik@demo.se", UserRole.TECHNICIAN),
    ("sara@demo.se", UserRole.TECHNICIAN),
]

# Phone numbers are in the range reserved for fiction (070-174 06 xx).
CUSTOMERS = {
    "ekholm": ("Ekholms Åkeri AB", "070-174 06 11", "Industrivägen 4, 745 37 Enköping"),
    "lindqvist": ("Lindqvist Lantbruk", "070-174 06 27", "Gammelgården 2, 749 51 Grillby"),
    "byggmark": ("Bygg & Mark Norden AB", "070-174 06 45", "Kyrkogatan 18, 745 31 Enköping"),
}

MACHINES = [
    ("MK-1042", "Volvo L60H hjullastare", None, 2018, "ekholm"),
    ("MK-0877", "Scania R450", "KLM 482", 2016, "ekholm"),
    ("MK-1310", "John Deere 6155R", None, 2020, "lindqvist"),
    ("MK-0951", "Toyota Hilux", "BXT 19C", 2019, "byggmark"),
]

# article number, name, barcode (stored as an alias), price, shelf, stock
PARTS = [
    ("10-4410", "Bromsskiva fram", "7350012440109", "1450", "14B", 4),
    ("10-4415", "Bromsbelägg sats fram", "7350012440154", "890", "14B", 6),
    ("20-1001", "Bromsvätska DOT4 1 l", "7350012010012", "139", "3A", 18),
    ("30-2200", "Kamremssats", "7350012220006", "2390", "16C", 2),
    ("40-0520", "Motorolja 15W-40 20 l", "7350012405203", "1290", "2A", 5),
    ("40-0610", "Oljefilter", "7350012406101", "245", "8D", 12),
    ("40-0710", "Luftfilter", "7350012407108", "520", "8D", 3),
    ("50-1212", "Hydraulslang 1/2 tum per meter", "7350012512126", "310", "11A", 25),
    ("90-0825", "Skruv M8x25", "7350012908257", "4", "1A", 200),
    ("90-0001", "Glödlampa H7", "7350012900015", "65", "1C", 1),
]

# machine, description, technician
ORDERS = [
    ("MK-0877", "Gnissel från bromsar fram. Kontrollera skivor och belägg.", "patrik@demo.se"),
    ("MK-1310", "Läckage hydraulik vid trepunktslyft.", "patrik@demo.se"),
    ("MK-0951", "Service 90 000 km och byt glödlampa halvljus vänster.", "sara@demo.se"),
    ("MK-1042", "Varningslampa luftfilter lyser.", None),
]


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
            customers[key] = CustomerDB(tenant_id=tenant.id, name=name, phone=phone, address=address)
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
        for article, name, barcode, price, shelf, stock in PARTS:
            part = PartDB(
                tenant_id=tenant.id, article_number=article, name=name,
                stock_quantity=stock, unit_price=Decimal(price), location=shelf,
            )
            db.add(part)
            db.flush()
            db.add(PartNumberDB(tenant_id=tenant.id, part_id=part.id, number=article,
                                kind="primary", created_by=office))
            db.add(PartNumberDB(tenant_id=tenant.id, part_id=part.id, number=barcode,
                                kind="alias", note="Streckkod", created_by=office))

        for index, (machine, text, technician) in enumerate(ORDERS):
            db.add(WorkOrderDB(
                tenant_id=tenant.id, order_number=str(1001 + index),
                description=text, machine_id=machines[machine].id,
                assigned_to=users[technician].id if technician else None,
            ))

        db.commit()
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
