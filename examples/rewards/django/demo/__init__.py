"""The Django server of the demo: Scribe and Ledger, the demo routes, and the host in a thread of
the web process. The views keep their rows in memory, so the host must run in the process of the
routes. The Rails and Node demos serve the same routes (../README.md).

    uv run python manage.py demo_server 8000
"""
