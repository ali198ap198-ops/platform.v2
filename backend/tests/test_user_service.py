import pytest

from app.security.user_service import UserService
from app.security.permissions import UserRole


def test_user_service_import():
    service = UserService()

    assert service is not None


def test_user_service_has_create_user():
    service = UserService()

    assert callable(service.create_user)


def test_user_service_has_get_user_by_email():
    service = UserService()

    assert callable(service.get_user_by_email)


def test_user_service_has_get_users_by_tenant():
    service = UserService()

    assert callable(service.get_users_by_tenant)

from unittest.mock import MagicMock
from sqlalchemy.exc import IntegrityError


def test_create_user_rolls_back_on_integrity_error():
    service = UserService()
    db = MagicMock()

    db.scalar.return_value = None

    db.commit.side_effect = IntegrityError(
        "INSERT",
        {},
        Exception("Duplicate email"),
    )

    with pytest.raises(ValueError):
        service.create_user(
            db=db,
            email="test@example.com",
            password="TestPassword123!",
            role=UserRole.TECHNICIAN,
            tenant_id=None,
        )

    db.rollback.assert_called_once()


def test_user_service_has_get_user_by_id():
    service = UserService()
    assert callable(service.get_user_by_id)


def test_user_service_has_update_user_role():
    service = UserService()
    assert callable(service.update_user_role)


def test_user_service_has_update_user_status():
    service = UserService()
    assert callable(service.update_user_status)


def test_update_user_role():
    service = UserService()
    db = MagicMock()

    user = MagicMock()
    user.role = UserRole.TECHNICIAN.value

    result = service.update_user_role(
        db=db,
        user=user,
        role=UserRole.VIEWER,
        actor_id=None,
    )

    assert user.role == UserRole.VIEWER.value
    assert result == user
    db.commit.assert_called_once()
    db.refresh.assert_called_once_with(user)


def test_update_user_status():
    service = UserService()
    db = MagicMock()

    user = MagicMock()
    user.is_active = True

    result = service.update_user_status(
        db=db,
        user=user,
        is_active=False,
        actor_id=None,
    )

    assert user.is_active is False
    assert result == user
    db.commit.assert_called_once()
    db.refresh.assert_called_once_with(user)

