"""Application settings, loaded from environment variables (and `.env` in development)."""

from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_DEV_SECRET = "dev-only-secret-change-me"  # noqa: S105 - rejected outside development


class Settings(BaseSettings):
    # Without `hide_input_in_errors` a server that does not start prints the end of the last setting,
    # which may be a key.
    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore", hide_input_in_errors=True
    )

    # --- runtime ---
    environment: Literal["development", "test", "production"] = "development"
    log_level: str = "INFO"
    secret_key: str = _DEV_SECRET
    # Comma-separated list of browser origins allowed to call the API directly (CORS).
    frontend_origins: str = "http://localhost:3000"
    sentry_dsn: str | None = None
    # Number of reverse proxies in front of the app whose X-Forwarded-For entry is trusted.
    trusted_proxy_hops: int = 0
    # Shared with the frontend's proxy, which stamps the visitor's address on the requests it
    # forwards. The stamp is honoured only when this secret matches; unset disables it.
    proxy_shared_secret: str | None = None

    # --- database ---
    database_url: str = "sqlite:///./dev.db"
    db_pool_size: int = 5

    # --- object storage ---
    storage_backend: Literal["local", "s3"] = "local"
    local_storage_dir: str = "./storage"
    s3_endpoint_url: str | None = None
    s3_region: str = "auto"
    s3_access_key_id: str | None = None
    s3_secret_access_key: str | None = None
    s3_bucket: str | None = None

    # --- LLM ---
    groq_api_key: str | None = None
    groq_model: str = "openai/gpt-oss-120b"
    llm_reasoning_effort: Literal["low", "medium", "high"] = "low"
    # Largest request (prompt + completion allowance) the provider accepts. Groq's free tier
    # rejects any single request above its tokens-per-minute limit, so prompts are sized to fit.
    llm_request_token_budget: int = 7600
    llm_max_rate_limit_wait_seconds: int = 90
    # What the provider charges for a million tokens, in US dollars. With all three set, the usage
    # page shows an estimate of what the requests of an account cost; without them it shows none.
    model_price_input_per_million: float | None = Field(default=None, ge=0)
    model_price_cached_input_per_million: float | None = Field(default=None, ge=0)
    model_price_output_per_million: float | None = Field(default=None, ge=0)

    # --- sessions ---
    session_ttl_hours: int = 24 * 7
    session_cookie_name: str = "awa_session"
    csrf_cookie_name: str = "awa_csrf"

    # --- dataset limits ---
    max_upload_mb: int = 20
    max_rows: int = 250_000
    max_columns: int = 200
    max_cells: int = 5_000_000
    max_datasets_per_user: int = 25
    user_storage_quota_mb: int = 100
    # Memory budget for recently used datasets kept parsed in the worker process.
    frame_cache_mb: int = 160

    # --- analysis limits ---
    # Requests to the AI model that all accounts together may cause in 24 hours; 0 for no limit.
    # Groq's free tier allows a fixed number a day, and without this a few accounts could use it up
    # and leave everyone else with analyses that stop half-way.
    daily_model_call_limit: int = 100
    daily_analysis_limit: int = 10
    max_concurrent_analyses_per_user: int = 1
    worker_concurrency: int = 1
    worker_enabled: bool = True
    analysis_timeout_seconds: int = 420
    max_tool_calls: int = 16
    max_agent_rounds: int = 5

    # --- workflows ---
    # Off: the routes answer 404 and no workflow runs.
    workflows_enabled: bool = False
    # Keys that encrypt the sign-in details of connections, separated by commas. The first one
    # encrypts and all of them decrypt, so a new key goes in front. Without a key there are no
    # connections, and workflows can use the datasets of this site only.
    credentials_keys: str = ""
    max_workflows_per_user: int = 50
    max_connections_per_user: int = 20
    max_setups_per_user: int = 20
    max_active_runs_per_user: int = 3
    daily_run_limit: int = 100
    # Older runs that have ended are deleted with their tables.
    max_runs_kept_per_user: int = 500
    # Tables that the steps of a run hand on to each other are deleted after this time.
    run_data_days: int = 14
    max_triggers_per_workflow: int = 5
    max_triggers_per_user: int = 20
    # Whether this server is awake at every minute. Shown with every trigger and used for nothing
    # else: on a host that sleeps, a schedule runs when the server next wakes up.
    schedules_exact: bool = False
    # For each webhook address.
    webhook_requests_per_minute: int = 30
    # The assistant of the builder, which proposes changes to a draft. It needs workflows and the
    # AI model, and one request to it takes up to three requests to the model.
    assistant_enabled: bool = True
    daily_assistant_limit: int = 20
    assistant_timeout_seconds: int = 150

    # --- rate limits (requests per minute) ---
    rate_limit_auth_per_minute: int = 10
    rate_limit_api_per_minute: int = 240
    rate_limit_upload_per_minute: int = 10

    @field_validator(
        "model_price_input_per_million",
        "model_price_cached_input_per_million",
        "model_price_output_per_million",
        mode="before",
    )
    @classmethod
    def _no_price(cls, value: object) -> object:
        # A variable that is set but left empty means that there is no price, not a start that fails.
        return None if isinstance(value, str) and not value.strip() else value

    @field_validator("database_url")
    @classmethod
    def _normalise_database_url(cls, value: str) -> str:
        # Providers hand out postgres:// or postgresql:// URLs; route both to psycopg 3.
        for prefix in ("postgres://", "postgresql://"):
            if value.startswith(prefix):
                return "postgresql+psycopg://" + value[len(prefix) :]
        return value

    @model_validator(mode="after")
    def _validate_production(self) -> Settings:
        if self.environment == "production":
            if self.secret_key == _DEV_SECRET or len(self.secret_key) < 32:
                raise ValueError("SECRET_KEY must be set to a random value of at least 32 characters")
            if self.proxy_shared_secret is not None and len(self.proxy_shared_secret) < 32:
                raise ValueError("PROXY_SHARED_SECRET must be at least 32 characters when set")
            if self.database_url.startswith("sqlite"):
                raise ValueError("DATABASE_URL must point to PostgreSQL in production")
            if self.storage_backend != "s3":
                raise ValueError("STORAGE_BACKEND must be 's3' in production (local disk is ephemeral)")
        if self.storage_backend == "s3":
            missing = [
                name
                for name in ("s3_endpoint_url", "s3_access_key_id", "s3_secret_access_key", "s3_bucket")
                if not getattr(self, name)
            ]
            if missing:
                raise ValueError(f"S3 storage is enabled but these settings are missing: {missing}")
        return self

    @property
    def is_production(self) -> bool:
        return self.environment == "production"

    @property
    def cors_origins(self) -> list[str]:
        return [origin.strip().rstrip("/") for origin in self.frontend_origins.split(",") if origin.strip()]

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * 1024 * 1024

    @property
    def model_calls_per_analysis(self) -> int:
        """The most requests a normal turn makes: the plan, the tool rounds, the report and its correction."""
        return self.max_agent_rounds + 3

    @property
    def user_storage_quota_bytes(self) -> int:
        return self.user_storage_quota_mb * 1024 * 1024


@lru_cache
def get_settings() -> Settings:
    return Settings()
