"""The presenter of the demo, with its policy."""

from __future__ import annotations

from rewards import presenter

from .users import account_allowed

PRESENTER = presenter(account_allowed)
