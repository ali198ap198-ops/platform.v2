from app.security.dependencies import get_current_user
from app.security.auth import create_access_token, verify_access_token

from uuid import uuid4
from unittest.mock import MagicMock

from fastapi import HTTPException

from app.security.dependencies import (
    get_current_user,
    oauth2_scheme,
)
from app.security.permissions import UserRole


def test_jwt_token_contains_user_id():
    user_id = "test-user-123"

    token = create_access_token(user_id)

    assert verify_access_token(token) == user_id


def test_invalid_token_is_rejected():
    result = verify_access_token("invalid-token")

    assert result is None

def test_get_current_user_returns_database_user():
    user_id = uuid4()

    token = create_access_token(str(user_id))

    fake_user = MagicMock()
    fake_user.id = user_id
    fake_user.role = "technician"
    fake_user.tenant_id = None
    fake_user.is_active = True

    fake_db = MagicMock()
    fake_db.scalar.return_value = fake_user

    result = get_current_user(
        token=token,
        db=fake_db,
    )

    assert result.user_id == str(user_id)
    assert result.role == UserRole.TECHNICIAN
    assert result.tenant_id is None


def test_inactive_user_is_rejected():
    user_id = uuid4()
    token = create_access_token(str(user_id))

    fake_user = MagicMock()
    fake_user.id = user_id
    fake_user.role = "technician"
    fake_user.tenant_id = None
    fake_user.is_active = False

    fake_db = MagicMock()
    fake_db.scalar.return_value = fake_user

    try:
        get_current_user(token=token, db=fake_db)
        assert False, "Inaktiv användare borde nekas."
    except HTTPException as error:
        assert error.status_code == 401


def test_invalid_user_role_is_rejected():
    user_id = uuid4()
    token = create_access_token(str(user_id))

    fake_user = MagicMock()
    fake_user.id = user_id
    fake_user.role = "superuser"
    fake_user.tenant_id = None
    fake_user.is_active = True

    fake_db = MagicMock()
    fake_db.scalar.return_value = fake_user

    try:
        get_current_user(token=token, db=fake_db)
        assert False, "Ogiltig användarroll borde nekas."
    except HTTPException as error:
        assert error.status_code == 401