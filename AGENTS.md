# Ledger

Ledger is the event sourcing module of Ember Workbench. The servers are Rails, Django, FastAPI
and Node. The client is `@ledger-ts/ember`. See `README.md` and `docs/plan.md`.

## Gates

Run the gate of each part that you change.

| Part | Command |
| --- | --- |
| Node, the kit check | `pnpm install && pnpm lint && pnpm typecheck && pnpm test` |
| Ruby | `cd ruby/ledger-rails && bundle install && bundle exec rubocop && bundle exec rake test` |
| Python | `cd python && uv sync --all-packages && uv run ruff check && uv run pytest` |
| Rewards, Rails | `cd examples/rewards/rails && bundle exec rubocop && bundle exec rake test` |
| Rewards, Django | `cd examples/rewards/django && uv run pytest` |
| Demo app in Chromium | `pnpm --filter rewards-demo-app e2e` |
| Site | `pnpm site:test && pnpm site:check && pnpm format:site` |

To also run the stores on PostgreSQL and MySQL, set `LEDGER_DATABASE_URL` and `LEDGER_MYSQL_URL`.

## Release

The Workbench release kit is in `scripts/release-kit/` (a copy) and `release-kit.json`. Do not
edit the copy or `.github/workflows/release.yml`. Change `release-kit.json`, then run
`node scripts/release-kit/release-kit.mjs`.

Release with:

```
bash ~/.claude/skills/oss-release/release.sh
```

The release publishes the npm packages, the gem `ledger-rails`, and the PyPI packages `ledger-py-core`,
`ledger-django` and `ledger-fastapi`. The versions of the gem and the PyPI packages are in their
own files: a release publishes only a version that the registry does not have.

The CI job of the Rewards demo does not run the Django demo server yet. Run it locally (see
`examples/rewards/README.md`).
