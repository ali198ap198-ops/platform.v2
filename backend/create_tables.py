from app.all_models import metadata
from app.database import engine

metadata.create_all(bind=engine)

print("Databastabeller skapade!")
