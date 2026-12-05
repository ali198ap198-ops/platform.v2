from app.database import engine
from app.security.models import UserDB
from app.tenants.db_models import TenantDB

# Only the two base tables: every other table comes from the migrations.
TenantDB.metadata.create_all(bind=engine, tables=[TenantDB.__table__, UserDB.__table__])

print("Databastabeller skapade!")
