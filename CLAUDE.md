# Ledger

Ledger is the event sourcing module of Ember Workbench. The servers are Rails, Django, FastAPI
and Node. The client is `@ledger-ts/ember`. See `README.md` and `docs/plan.md`.

## Gates

Run the gate of each part that you change.

| Part | Command |
| --- | --- |
| Node, the kit check | `pnpm install && pnpm typecheck && pnpm test` |
| Ruby | `cd ruby/ledger-rails && bundle install && bundle exec rake test` |
| Python | `cd python && uv sync --all-packages && uv run pytest` |
| Rewards, Rails | `cd examples/rewards/rails && bundle exec rake test` |
| Rewards, Django | `cd examples/rewards/django && uv run pytest` |
| Demo app in Chromium | `pnpm --filter rewards-demo-app e2e` |
| Site | `pnpm site:test && pnpm site:check && pnpm format:site` |

To also run the stores on PostgreSQL and MySQL, set `LEDGER_DATABASE_URL` and `LEDGER_MYSQL_URL`.

## Release

The Workbench release kit is in `scripts/release-kit/` (a copy) and `release-kit.json`. Do not
edit the copy or `.github/workflows/release.yml`. Change `release-kit.json`, then run
`node scripts/release-kit/release-kit.mjs`.

The Python packages are not on PyPI yet, and `release-kit.json` has no `pypi` key. Release with:

```
bash ~/.claude/skills/oss-release/release.sh --skip-pypi
```

To add PyPI later, add the `pypi` key (`python/ledger-core`, `python/ledger-django`,
`python/ledger-fastapi`), run the kit again, and remove `--skip-pypi`.
