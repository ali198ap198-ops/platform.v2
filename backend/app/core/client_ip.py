from fastapi import Request

from app.core.config import settings


def client_ip(request: Request) -> str:
    """The caller's IP address.

    Behind TRUSTED_PROXY_HOPS reverse proxies, each proxy appends the
    address it received the request from to X-Forwarded-For; the entry
    added by the outermost trusted proxy is the client. Anything to its
    left was sent by the client and is not trusted.
    """
    direct = request.client.host if request.client else "unknown"
    hops = settings.TRUSTED_PROXY_HOPS

    if hops == 0:
        return direct

    forwarded = [
        part.strip()
        for part in request.headers.get("x-forwarded-for", "").split(",")
        if part.strip()
    ]

    if len(forwarded) < hops:
        return direct

    return forwarded[-hops][:45]
