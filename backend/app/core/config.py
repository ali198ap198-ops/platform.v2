"""Application settings, read from the environment and backend/.env.

Development runs with the defaults below. In production
(ENVIRONMENT=production) the application refuses to start unless the
secrets and origins are set explicitly: see Settings.check_production.
"""

from pathlib import Path
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


DEVELOPMENT_JWT_SECRET = "development-only-change-this-secret-0123456789"
DEVELOPMENT_DATABASE_URL = "postgresql+psycopg://localhost/ai_platform"
MIN_SECRET_LENGTH = 32

# The regular and bold font the PDFs are set in, in PDF_FONT_DIR.
PDF_FONTS = ("DejaVuSans.ttf", "DejaVuSans-Bold.ttf")


class Settings(BaseSettings):

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_NAME: str = "Fältkoll"
    APP_VERSION: str = "0.2.0"

    ENVIRONMENT: Literal["development", "test", "production"] = "development"

    DATABASE_URL: str = DEVELOPMENT_DATABASE_URL
    TEST_DATABASE_URL: str = "postgresql+psycopg://localhost/ai_platform_test"

    JWT_SECRET_KEY: str = DEVELOPMENT_JWT_SECRET
    # Short-lived access token in the Authorization header; long-lived,
    # rotating refresh token in an httpOnly cookie.
    ACCESS_TOKEN_MINUTES: int = Field(default=15, ge=1, le=60)
    REFRESH_TOKEN_DAYS: int = Field(default=30, ge=1, le=90)
    # Secure cookies are only sent over HTTPS. Off for local http only.
    COOKIE_SECURE: bool = False

    # Path prefix under which the reverse proxy serves the API ("/api" in
    # the Docker setup, empty when the API is reached directly).
    API_ROOT_PATH: str = ""

    # Browser origins allowed to call the API, comma separated.
    CORS_ORIGINS: Annotated[list[str], NoDecode] = ["http://localhost:5173"]

    # Failed logins before a pause, per e-mail address and per IP address,
    # within LOGIN_WINDOW_MINUTES.
    LOGIN_MAX_FAILURES_PER_EMAIL: int = Field(default=5, ge=1)
    LOGIN_MAX_FAILURES_PER_IP: int = Field(default=20, ge=1)
    LOGIN_WINDOW_MINUTES: int = Field(default=15, ge=1)
    # Number of reverse proxies in front of the API whose X-Forwarded-For
    # is trusted to give the client's IP address. 0 when exposed directly.
    TRUSTED_PROXY_HOPS: int = Field(default=0, ge=0, le=5)

    LOG_LEVEL: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"
    LOG_FORMAT: Literal["json", "text"] = "text"

    # The interactive API documentation (/docs). Off in production.
    API_DOCS: bool = True

    # Which language model answers the assistant: "ollama" (local),
    # "openai" (any OpenAI-compatible chat API, e.g. an EU-hosted model) or
    # "none" (rule-based: facts and links only, no model).
    AI_PROVIDER: Literal["ollama", "openai", "none"] = "ollama"
    # Seconds to wait for the model before answering with the facts alone.
    AI_TIMEOUT_SECONDS: float = Field(default=120.0, gt=0, le=600)

    OLLAMA_BASE_URL: str = "http://localhost:11434"
    OLLAMA_MODEL: str = "llama3.1:8b"

    # For AI_PROVIDER=openai: the API's base URL (ending in /v1), its key
    # and the model name.
    OPENAI_BASE_URL: str = "https://api.openai.com/v1"
    OPENAI_API_KEY: str = ""
    OPENAI_MODEL: str = ""

    # Uploaded files (part images, work order photos, knowledge documents).
    # A volume that the backup includes in the Docker setup.
    STORAGE_DIR: Path = Path("storage")

    # Labour rate per hour, excluding VAT, on the invoice basis.
    WORKSHOP_HOURLY_RATE: float = Field(default=895.0, ge=0)

    # Prices, excluding VAT, of travel registered on a work order. Travel
    # time is billed at the labour rate unless WORKSHOP_TRAVEL_RATE is set.
    # A call-out fee or mileage rate that is not set leaves those rows
    # unpriced on the invoice basis, for the office to price.
    WORKSHOP_TRAVEL_RATE: float | None = Field(default=None, ge=0)
    WORKSHOP_CALLOUT_FEE: float | None = Field(default=None, ge=0)
    # Per kilometre.
    WORKSHOP_MILEAGE_RATE: float | None = Field(default=None, ge=0)

    # VAT in percent on the invoice basis.
    WORKSHOP_VAT_PERCENT: float = Field(default=25.0, ge=0, le=100)

    # The four prices and the VAT rate above are the defaults of a company
    # that has not set its own in the app (workshop_settings).

    # The workshop's time zone (IANA name). Decides which day it is, e.g.
    # whether a batch is past its best-before date.
    WORKSHOP_TIMEZONE: str = "Europe/Stockholm"

    # TrueType fonts for the PDFs (PDF_FONTS: DejaVu Sans, which covers
    # most European languages; Debian's fonts-dejavu-core). Without them
    # the PDFs use a built-in font that prints characters outside Western
    # European ones as "?". Production refuses to start without them.
    PDF_FONT_DIR: Path = Path("/usr/share/fonts/truetype/dejavu")

    # E-mail from the app (documents to customers and technicians). Empty
    # SMTP_HOST: outside production the mail is only written to the log
    # (and kept for the tests); in production sending is switched off and
    # the app says so. MAIL_FROM is the sender address, e.g.
    # noreply@havra.se; the company's name is shown as the sender and its
    # e-mail (Företaget) gets the replies.
    SMTP_HOST: str = ""
    SMTP_PORT: int = Field(default=587, ge=1, le=65535)
    SMTP_USERNAME: str = ""
    SMTP_PASSWORD: str = ""
    # starttls (port 587), ssl (port 465) or none (a local relay only).
    SMTP_SECURITY: Literal["starttls", "ssl", "none"] = "starttls"
    MAIL_FROM: str = ""
    SMTP_TIMEOUT_SECONDS: float = Field(default=20, gt=0, le=120)

    @field_validator("WORKSHOP_TRAVEL_RATE", "WORKSHOP_CALLOUT_FEE", "WORKSHOP_MILEAGE_RATE",
                     mode="before")
    @classmethod
    def empty_price_is_unset(cls, value):
        # Docker Compose passes a variable missing from .env as "".
        return None if isinstance(value, str) and not value.strip() else value

    @field_validator("WORKSHOP_TIMEZONE")
    @classmethod
    def check_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError) as error:
            raise ValueError(f"WORKSHOP_TIMEZONE is not a known time zone: {value}") from error
        return value

    @model_validator(mode="before")
    @classmethod
    def split_origins(cls, values):
        origins = values.get("CORS_ORIGINS") if isinstance(values, dict) else None
        if isinstance(origins, str):
            values["CORS_ORIGINS"] = [
                origin.strip().rstrip("/") for origin in origins.split(",") if origin.strip()
            ]
        return values

    @model_validator(mode="after")
    def check_production(self):
        if self.ENVIRONMENT != "production":
            return self

        problems = []
        if (
            self.JWT_SECRET_KEY == DEVELOPMENT_JWT_SECRET
            or len(self.JWT_SECRET_KEY) < MIN_SECRET_LENGTH
        ):
            problems.append(
                f"JWT_SECRET_KEY must be set to a random value of at least "
                f"{MIN_SECRET_LENGTH} characters"
            )
        if self.DATABASE_URL == DEVELOPMENT_DATABASE_URL:
            problems.append("DATABASE_URL must be set")
        if not self.COOKIE_SECURE:
            problems.append("COOKIE_SECURE must be true (the site runs on HTTPS)")
        if not self.CORS_ORIGINS or any(
            origin == "*" or not origin.startswith("https://")
            for origin in self.CORS_ORIGINS
        ):
            problems.append("CORS_ORIGINS must list the site's https:// origins")
        if self.API_DOCS:
            problems.append("API_DOCS must be false")
        if self.SMTP_HOST and "@" not in self.MAIL_FROM:
            problems.append("MAIL_FROM must be the sender's e-mail address when SMTP_HOST is set")
        if not all((self.PDF_FONT_DIR / name).is_file() for name in PDF_FONTS):
            problems.append(f"PDF_FONT_DIR must hold {' and '.join(PDF_FONTS)}")

        if problems:
            raise ValueError("Invalid production configuration: " + "; ".join(problems))

        return self


settings = Settings()
