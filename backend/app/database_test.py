from sqlalchemy import create_engine, text

DATABASE_URL = "postgresql+psycopg://localhost/ai_platform"

engine = create_engine(DATABASE_URL)

try:
    with engine.connect() as connection:
        result = connection.execute(text("SELECT version()"))
        print("PostgreSQL ansluten!")
        print(result.scalar())

except Exception as error:
    print("Databasanslutningen misslyckades:")
    print(error)