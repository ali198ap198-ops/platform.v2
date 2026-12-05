from app.database import SessionLocal
from app.security.user_service import user_service
from app.security.permissions import UserRole


db = SessionLocal()

try:
    user = user_service.create_user(
        db=db,
        email="technician@example.com",
        password="TestPassword123!",
        role=UserRole.TECHNICIAN,
    )

    print("Testanvändare skapad!")
    print("E-post:", user.email)
    print("Roll:", user.role)

except ValueError as error:
    print("Meddelande:", error)

finally:
    db.close()