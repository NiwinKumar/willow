"""Runtime settings. Every value comes from the environment (see docs/LOCAL_DEV.md)."""

from functools import lru_cache
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    project_id: str = "willow-511508"
    bucket: str = "willow-511508-captures"
    engine_mode: Literal["fixture", "http"] = "fixture"
    engine_url: str | None = None
    gemini_model: str = "gemini-3.8-flash"
    # Answers when the main model is slow or failing (app/gemini.py): about 1.3 s a call against
    # about 4 s, checked by the same schemas and validators. Empty: no second model.
    gemini_fallback_model: str = "gemini-3.5-flash-lite"
    # Wisp reading its checked answer aloud (app/voice.py)
    gemini_tts_model: str = "gemini-2.5-flash-preview-tts"
    # Model Armor screening of Wisp questions (app/armor.py); empty: off
    model_armor_template: str = ""
    model_armor_location: str = "us-central1"
    # "block": a flagged question is refused; "log": screened and logged, nothing refused
    model_armor_mode: Literal["block", "log"] = "block"
    # Keep Gemini answers in Firestore across instances (app/kept.py). On in production only.
    keep_gemini_answers: bool = False
    vertex_location: str = "global"
    bq_dataset: str = "willow_insights"
    allowed_origins: str = "http://localhost:5173"
    demo_user_id: str = "demo_willow"
    # Signed upload URLs are signed with IAM signBlob as this account (no key files).
    signing_service_account: str = "sa-api@willow-511508.iam.gserviceaccount.com"
    upload_url_ttl_seconds: int = 900
    # Torch close-ups (app/light.py): sessions may say light="torch". Off: such a session is
    # refused, so nothing records torch close-ups until the device test has passed.
    torch_closeup: bool = False
    # "firebase": verify Firebase ID tokens. "dev": trust the X-Dev-Uid header (local only).
    auth_mode: Literal["firebase", "dev"] = "firebase"
    # Local end-to-end runs only (needs auth_mode=dev): upload links point at this api, which
    # writes to the real bucket with your ADC, so no signing permission is needed on a laptop.
    dev_uploads: bool = False
    # Local runs only (needs auth_mode=dev): keep everything in this process's memory, not the
    # project's Firestore, with one demo campaign that has ten days of history (app/dev_seed.py).
    dev_store: Literal["firestore", "memory"] = "firestore"
    dev_public_url: str = "http://localhost:8080"
    # Check-in reminders (app/reminders.py). Web Push is off unless all three VAPID values are set
    # (Secret Manager in production, never committed); without them reminders are calendar only.
    vapid_public_key: str | None = None
    vapid_private_key: str | None = None
    vapid_subject: str | None = None  # "mailto:..." or an https URL the push services can reach
    # The web app, for the calendar event's link and notification clicks.
    app_url: str = "https://willow-511508.web.app"
    # POST /v1/internal/reminders accepts Cloud Scheduler's OIDC token only with this audience and
    # this service account's email. Unset audience: the route answers 503 (except AUTH_MODE=dev).
    reminders_audience: str | None = None
    scheduler_service_account: str = "sa-scheduler@willow-511508.iam.gserviceaccount.com"
    # POST /v1/internal/autopilot (AutoCampaign's nightly check, app/autopilot.py): the same
    # scheduler service account, with this audience. Unset: 503 (except AUTH_MODE=dev).
    autopilot_audience: str | None = None
    # The durable engine queue (app/tasks_queue.py, infra/README.md "Scale"). "tasks": an analyze
    # request that finds no free slot in ENGINE_SLOTS becomes a Cloud Task that calls
    # tasks_url (POST /v1/internal/analyze-task) later, so the check-in is measured even if the
    # person closes the app. Unset: the in-memory line only, as before.
    engine_queue: str = ""
    tasks_queue: str = "engine-analyze"
    tasks_location: str = "us-central1"
    # Full URL of the internal route; also the OIDC audience of the task's token by default.
    tasks_url: str | None = None
    # The token's audience when it is not the route's URL (a private Cloud Run service accepts
    # only its own service URL as audience). Unset: tasks_url.
    tasks_audience: str | None = None
    tasks_service_account: str = "sa-tasks@willow-511508.iam.gserviceaccount.com"
    # Dispatches the queue runs at once (its --max-concurrent-dispatches): the estimate only.
    tasks_concurrency: int = 8
    # A reminder goes out on the first run at or after the scheduled time, up to this long after it.
    reminder_window_minutes: int = 30
    # The validation survey's Google Sheet (app/survey_sheet.py), shared with the signing service
    # account as an editor. Unset: responses are kept in Firestore only.
    survey_sheet_id: str | None = None

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    @property
    def origins(self) -> list[str]:
        return [o.strip() for o in self.allowed_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
