"""Configuration management for TeleHarvest."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

SAFETY_PRESETS: dict[str, tuple[float, float]] = {
    "safe": (1.5, 3.5),
    "balanced": (0.8, 2.0),
    "fast": (0.4, 1.2),
}


def _parse_bool(val: Any) -> bool:
    if isinstance(val, bool):
        return val
    return str(val).strip().lower() in ("1", "true", "yes", "on")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Telegram default API credentials
    tg_api_id: int | None = Field(default=None, alias="TG_API_ID")
    tg_api_hash: str = Field(default="", alias="TG_API_HASH")

    @field_validator("tg_api_id", mode="before")
    @classmethod
    def _empty_int_to_none(cls, val: Any) -> Any:
        if val is None or (isinstance(val, str) and not val.strip()):
            return None
        return val

    # Server & Security
    host: str = Field(default="127.0.0.1", alias="HOST")
    port: int = Field(default=8765, alias="PORT")
    data_dir: Path = Field(default=Path("./data"), alias="DATA_DIR")
    api_token: str = Field(default="", alias="API_TOKEN")
    cors_origins: str = Field(
        default="http://127.0.0.1:8765,http://localhost:8765,http://127.0.0.1:5173,http://localhost:5173",
        alias="CORS_ORIGINS",
    )
    allow_private_webhooks: bool = Field(default=False, alias="ALLOW_PRIVATE_WEBHOOKS")

    # Scraper safety defaults
    safety_preset: str = Field(default="safe", alias="SAFETY_PRESET")
    default_min_delay: float = Field(default=1.2, alias="DEFAULT_MIN_DELAY")
    default_max_delay: float = Field(default=2.8, alias="DEFAULT_MAX_DELAY")
    max_media_size_mb: int = Field(default=50, alias="MAX_MEDIA_SIZE_MB")
    flood_wait_max_sleep: int = Field(default=300, alias="FLOOD_WAIT_MAX_SLEEP")

    # AI defaults
    # "auto" tries every configured provider in order and moves on when one is rate-limited.
    ai_provider: str = Field(default="auto", alias="AI_PROVIDER")
    gemini_api_key: str = Field(default="", alias="GEMINI_API_KEY")
    gemini_model: str = Field(default="gemini-flash-lite-latest", alias="GEMINI_MODEL")
    openai_api_key: str = Field(default="", alias="OPENAI_API_KEY")
    openai_base_url: str = Field(default="https://api.openai.com/v1", alias="OPENAI_BASE_URL")
    openai_model: str = Field(default="gpt-4o-mini", alias="OPENAI_MODEL")
    ollama_base_url: str = Field(default="http://127.0.0.1:11434", alias="OLLAMA_BASE_URL")
    ollama_model: str = Field(default="llama3.2", alias="OLLAMA_MODEL")
    # Free OpenAI-compatible providers (no card needed for their free tiers)
    groq_api_key: str = Field(default="", alias="GROQ_API_KEY")
    groq_model: str = Field(default="openai/gpt-oss-120b", alias="GROQ_MODEL")
    openrouter_api_key: str = Field(default="", alias="OPENROUTER_API_KEY")
    openrouter_model: str = Field(default="openrouter/free", alias="OPENROUTER_MODEL")
    cloudflare_account_id: str = Field(default="", alias="CLOUDFLARE_ACCOUNT_ID")
    cloudflare_api_token: str = Field(default="", alias="CLOUDFLARE_API_TOKEN")
    cloudflare_model: str = Field(default="@cf/openai/gpt-oss-20b", alias="CLOUDFLARE_MODEL")
    # Local (offline, unlimited) engines from `pip install tgscrape[local]`: used first when installed.
    prefer_local_ai: bool = Field(default=True, alias="PREFER_LOCAL_AI")
    local_whisper_model: str = Field(default="small", alias="LOCAL_WHISPER_MODEL")

    # Webhook optional signing secret
    webhook_secret: str = Field(default="", alias="WEBHOOK_SECRET")

    def parsed_cors_origins(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    def apply_runtime_settings(self, rt: dict[str, str]) -> None:
        """Apply persisted SQLite `app_settings` values onto this Settings instance."""
        if not rt:
            return

        # Apply safety preset first so explicit min/max delay overrides still win
        preset_raw = (rt.get("safety_preset") or "").strip().lower()
        has_explicit_min = bool(str(rt.get("default_min_delay", "")).strip())
        has_explicit_max = bool(str(rt.get("default_max_delay", "")).strip())
        if preset_raw in SAFETY_PRESETS:
            self.safety_preset = preset_raw
            preset_min, preset_max = SAFETY_PRESETS[preset_raw]
            if not has_explicit_min:
                self.default_min_delay = preset_min
            if not has_explicit_max:
                self.default_max_delay = preset_max

        if has_explicit_min:
            try:
                self.default_min_delay = max(0.0, float(rt["default_min_delay"]))
            except (ValueError, TypeError):
                pass
        if has_explicit_max:
            try:
                self.default_max_delay = max(self.default_min_delay, float(rt["default_max_delay"]))
            except (ValueError, TypeError):
                pass
        if self.default_max_delay < self.default_min_delay:
            self.default_max_delay = self.default_min_delay

        for int_key in ("max_media_size_mb", "flood_wait_max_sleep"):
            raw = rt.get(int_key)
            if raw is not None and str(raw).strip() != "":
                try:
                    setattr(self, int_key, max(1, int(float(raw))))
                except (ValueError, TypeError):
                    pass

        # Telegram app credentials saved from the UI (one pair is reused for every account)
        raw_id = str(rt.get("tg_api_id") or "").strip()
        raw_hash = str(rt.get("tg_api_hash") or "").strip()
        if raw_id.isdigit() and raw_hash:
            self.tg_api_id = int(raw_id)
            self.tg_api_hash = raw_hash

        if "allow_private_webhooks" in rt and str(rt["allow_private_webhooks"]).strip() != "":
            self.allow_private_webhooks = _parse_bool(rt["allow_private_webhooks"])
        if "prefer_local_ai" in rt and str(rt["prefer_local_ai"]).strip() != "":
            self.prefer_local_ai = _parse_bool(rt["prefer_local_ai"])

        str_fields = (
            "ai_provider",
            "gemini_api_key",
            "gemini_model",
            "openai_api_key",
            "openai_base_url",
            "openai_model",
            "ollama_base_url",
            "ollama_model",
            "groq_api_key",
            "groq_model",
            "openrouter_api_key",
            "openrouter_model",
            "cloudflare_account_id",
            "cloudflare_api_token",
            "cloudflare_model",
            "local_whisper_model",
            "webhook_secret",
            "cors_origins",
            "api_token",
        )
        for key in str_fields:
            raw = rt.get(key)
            if raw is not None and str(raw).strip() != "":
                setattr(self, key, str(raw).strip())

    def telegram_app(self) -> tuple[int, str] | None:
        """The default api_id/api_hash pair (from .env or saved in the UI), if configured."""
        if self.tg_api_id and (self.tg_api_hash or "").strip():
            return int(self.tg_api_id), self.tg_api_hash.strip()
        return None

    def resolved_data_dir(self) -> Path:
        p = self.data_dir.expanduser().resolve()
        p.mkdir(parents=True, exist_ok=True)
        return p

    @property
    def db_path(self) -> Path:
        return self.resolved_data_dir() / "tgscrape.db"

    @property
    def sessions_dir(self) -> Path:
        d = self.resolved_data_dir() / "sessions"
        d.mkdir(parents=True, exist_ok=True)
        return d

    @property
    def media_dir(self) -> Path:
        d = self.resolved_data_dir() / "media"
        d.mkdir(parents=True, exist_ok=True)
        return d

    @property
    def exports_dir(self) -> Path:
        d = self.resolved_data_dir() / "exports"
        d.mkdir(parents=True, exist_ok=True)
        return d


settings = Settings()
