from app.security.auth import (
    create_access_token,
    verify_access_token,
)


def test_create_and_verify_token():
    user_id = "test-user-123"

    token = create_access_token(user_id)
    verified_user_id = verify_access_token(token)

    assert token
    assert verified_user_id == user_id


def test_invalid_token():
    result = verify_access_token("invalid-token")

    assert result is None