from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_NAME: str = "AI Platform"
    APP_VERSION: str = "0.1.0"

    ENVIRONMENT: str = "development"

    DEPLOYMENT_MODE: str = "customer_local"

    AI_PROVIDER: str = "ollama"

    OLLAMA_BASE_URL: str = "http://localhost:11434"
    OLLAMA_MODEL: str = "llama3.1:8b"

    JWT_SECRET_KEY: str = "development-only-change-this-secret"

    DATABASE_URL: str = "postgresql+psycopg://localhost/ai_platform"

    TEST_DATABASE_URL: str = "postgresql+psycopg://localhost/ai_platform_test"

    DEBUG: bool = True

    # Labour rate per hour, excluding VAT, on the invoice basis.
    WORKSHOP_HOURLY_RATE: float = 895.0


settings = Settings()