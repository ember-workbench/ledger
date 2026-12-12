"""A table of the test app for an inline view."""

from __future__ import annotations

from django.db import models


class PointsBalance(models.Model):
    account_id = models.CharField(max_length=100, unique=True)
    balance = models.IntegerField()
    version = models.BigIntegerField()

    class Meta:
        app_label = "ledger_django_testapp"
