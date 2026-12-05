import secrets

from pwdlib import PasswordHash


password_hash = PasswordHash.recommended()

# Verified against when the e-mail address is unknown, so a login takes as
# long whether or not the account exists. Made from a random value at start,
# so no password can ever match it.
_UNKNOWN_USER_HASH = password_hash.hash(secrets.token_urlsafe(32))


def hash_password(password: str) -> str:
    return password_hash.hash(password)


def verify_password(plain_password: str, hashed_password: str) -> bool:
    return password_hash.verify(plain_password, hashed_password)


def spend_verification_time(plain_password: str) -> None:
    """Do the work of one verification, for an unknown account."""
    password_hash.verify(plain_password, _UNKNOWN_USER_HASH)
