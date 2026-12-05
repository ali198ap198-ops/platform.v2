from app.database import Base, engine
from app.tenants.db_models import TenantDB
from app.security.models import UserDB

Base.metadata.create_all(bind=engine)

print("Databastabeller skapade!")