# Tracker regression tests

The browser suite runs the tracker on localhost with synthetic records. It blocks
external browser requests and redirects Supabase calls to a localhost REST adapter.
The adapter runs real PostgreSQL functions and triggers with the corresponding
Supabase roles. The suite covers the public bookmark, LP and management views,
workbook import and replay, required call outcomes, history, scorecard saves and
drill-downs, exports, network recovery, and Chromium mobile emulation.

From the repository root, point the PostgreSQL client at a local disposable
instance. Use separate empty databases for the SQL and browser suites.

```bash
createdb core_sql
psql -X -d core_sql -v ON_ERROR_STOP=1 -f scripts/sql/test-core-execution.sql
createdb core_browser
psql -X -d core_browser -v ON_ERROR_STOP=1 -f scripts/e2e/seed.sql

npm ci --prefix scripts/e2e
npx --prefix scripts/e2e playwright install chromium
export PGURL=postgres://localhost/core_browser
node scripts/e2e/mock-supabase.cjs &
adapter=$!
trap 'kill "$adapter"' EXIT
curl --fail http://127.0.0.1:54321/__log
git show origin/backup-pre-core-20261124:index.html > /tmp/core-baseline.html
BASELINE_HTML=/tmp/core-baseline.html node scripts/e2e/core-e2e.cjs
```

Set `CHROME` to use a locally installed Chromium executable. Use a freshly
seeded browser database on each run. Results are written to `/tmp/core-e2e`
unless `E2E_OUT` is set. GitHub Actions runs both suites on each pull request and
on pushes to main.
