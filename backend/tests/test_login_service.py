from app.security.login_service import LoginService


def test_login_service_import():
    service = LoginService()

    assert service is not None


def test_login_service_has_authenticate_user():
    service = LoginService()

    assert callable(service.authenticate_user)