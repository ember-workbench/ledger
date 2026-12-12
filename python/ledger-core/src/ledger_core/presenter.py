"""Presenters give the client some fields of an entity."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from typing import Any

from .casing import camelize
from .entity import Entity


class Presenter:
    """A presenter gives the client some fields of an entity. The client does not get the
    entity, so the entity can change with no change to the client::

        Presenter("account", category="account", fields={"balance": "integer"},
                  allowed=lambda user, id: id in user.account_ids,
                  present=lambda account, at: {"balance": account.balance})

    `allowed` is the policy of the HTTP route and of the entity topic. A presenter with no
    policy is not served over HTTP."""

    def __init__(
        self,
        name: str,
        *,
        category: str,
        present: Callable[[Any, datetime], dict[str, Any]],
        fields: dict[str, str] | None = None,
        allowed: Callable[[Any, str], bool] | None = None,
    ) -> None:
        self.name = str(name)
        self.category = camelize(category)
        self.fields = dict(fields or {})
        self.policy = allowed
        self._present = present

    def allowed(self, user: Any, entity_id: str) -> bool:
        return self.policy is not None and self.policy(user, entity_id) is True

    def __call__(self, entity: Entity, at: datetime) -> dict[str, Any]:
        return {camelize(key): value for key, value in self._present(entity, at).items()}

    def contract_fields(self) -> list[dict[str, str]]:
        return [{"name": camelize(name), "type": str(kind)} for name, kind in self.fields.items()]
