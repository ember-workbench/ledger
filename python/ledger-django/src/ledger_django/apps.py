from __future__ import annotations

from typing import Any

from django.apps import AppConfig


class LedgerConfig(AppConfig):
    name = "ledger_django"
    verbose_name = "Ledger"
    default_auto_field = "django.db.models.BigAutoField"

    def ready(self) -> None:
        from django.core.signals import setting_changed

        from . import reset
        from .scribe import register

        register()

        def changed(setting: str, **_kwargs: Any) -> None:
            if setting in ("LEDGER", "SCRIBE"):
                reset()
                register()

        setting_changed.connect(changed, weak=False, dispatch_uid="ledger_django.reset")
