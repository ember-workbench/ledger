"""The SQL table of docs/sql-table.md. A Rails app and a Node worker can use the same table."""

from __future__ import annotations

from django.db import models


class StoredMessage(models.Model):
    global_position = models.BigAutoField(primary_key=True)
    message_id = models.CharField(max_length=64)
    stream_name = models.CharField(max_length=255)
    category = models.CharField(max_length=255)
    position = models.BigIntegerField()
    type = models.CharField(max_length=255)
    data = models.JSONField()
    metadata = models.JSONField()
    time = models.DateTimeField()
    group_hash = models.BigIntegerField()
    correlation = models.CharField(max_length=255, null=True)
    causation_id = models.CharField(max_length=64, null=True)

    class Meta:
        db_table = "ledger_messages"
        constraints = [
            models.UniqueConstraint(fields=["message_id"], name="ledger_messages_message_id"),
            models.UniqueConstraint(fields=["stream_name", "position"], name="ledger_messages_stream_position"),
        ]
        indexes = [
            models.Index(fields=["category", "global_position"], name="ledger_messages_category"),
            models.Index(fields=["causation_id"], name="ledger_messages_causation_id"),
        ]

    def __str__(self) -> str:
        return f"{self.stream_name}/{self.position} {self.type}"


class CategoryLock(models.Model):
    """One row for each category. Only MySQL uses it: the write locks the row of its category."""

    category = models.CharField(max_length=255, primary_key=True)

    class Meta:
        db_table = "ledger_messages_locks"
