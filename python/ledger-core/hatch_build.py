"""Adds the conformance suites of the repository to the sdist and the wheel. A wheel built from
the sdist finds them in the package."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from hatchling.builders.hooks.plugin.interface import BuildHookInterface


class CustomBuildHook(BuildHookInterface):  # type: ignore[type-arg]
    def initialize(self, version: str, build_data: dict[str, Any]) -> None:
        suites = Path(self.root, "..", "..", "conformance").resolve()
        if not (suites / "store").is_dir():
            return
        target = "ledger_core/conformance/suites" if self.target_name == "wheel" else "src/ledger_core/conformance/suites"
        build_data["force_include"][str(suites)] = target
