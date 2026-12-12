#!/usr/bin/env python
"""The Django commands of the demo: `uv run python manage.py demo_server 8000`."""

import os
import sys

if __name__ == "__main__":
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "demo.settings")
    from django.core.management import execute_from_command_line

    execute_from_command_line(sys.argv)
