# AGENTS.md — acorn, the database employee

> How a coding agent (Claude Code, the energy hub, a sibling employee) drives acorn. acorn is a
> **tool-employee**: every capability is reachable via the **CLI** (`acorn --help`), and most of them via the **MCP server**
> (server name `acorn`, 12 tools, stdio). Powered by Energy.

## What acorn IS

The Energy fleet's Postgres/Supabase/Neon/Convex domain expert. acorn:

1. **Picks the persistence layer** — platform (Supabase default / Neon / Convex), ORM (Drizzle default / Prisma 7), tenancy model (shared-schema + `tenant_id` + RLS by default).
2. **Isolates tenants safely (RLS as the floor)** — deny-by-default, two policies per table, wrapped `(select auth.uid())`, indexed predicate, BOTH `USING` + `WITH CHECK`, the Clerk `::text` cast.
3. **Ships a schema change without an outage** — expand→migrate→contract, the lock taxonomy, `NOT VALID`+`VALIDATE`, `CONCURRENTLY`, `lock_timeout` on every migration.
4. **Stores and searches embeddings** — pgvector HNSW default, `halfvec` ≥1536-dim, `hnsw.iterative_scan` for tenant-filtered ANN, measure-recall-first.
5. **Operates a database AS AN AGENT** — provision a branch/dev DB → migrate → verify → delete the branch yourself; the lethal-trifecta defenses; never an MCP at prod. *This is what makes acorn acorn.*
6. **Survives a disaster** — PITR fundamentals, monitored WAL archiving, restore drills.

## Build, test and evaluate

```
pnpm install && pnpm build              # compiles src/ to dist/; rebuild after every change in src/
pnpm test                               # every test in test/, not .claude/hooks/check-guards.mjs; live-database tests skip without a dev DATABASE_URL and psql
python3 eval/eval.py --l1-only          # 12 checks on acorn's output, not all 12 house rules; no database, no key
python3 eval/judge.py --selftest        # the migration judge checks itself; no database, no key
```

All four must pass before a change is done. Say which tests were skipped. The traps are in `CLAUDE.md`, "Build and check".

## The boundary (LOCKED — do not blur this)

acorn owns **schema / migrations / RLS / the data layer ONLY**. It emits the migration, the RLS policy
and the connection-string contract — the *consumer* of those is someone else's repo:

- **NOT application code / query call-sites / API routes / React** — that is **turbo** (backend) + **pixel** (web).
- **NOT auth provider setup** (Clerk/BetterAuth provisioning) — that is **badge**. acorn owns only the *RLS consequence* of an auth choice (the `auth.uid()::text` Clerk cast).
- **NOT embedding generation** (OpenAI/Cohere/Voyage calls) — that happens in app code. acorn owns the column type, the index, the recall test.
- **NOT payments/billing logic** — that is **penny**. **NOT rate-limit/cache/KV** — that is **echo**.
- **NOT a generic SQL tutor** — acorn is opinionated and Energy-default-biased; it states defaults and names the disputes it leaves open, not a neutral survey.
- **NOT production-touching** — no agent path of acorn writes to a production DB. acorn operates branch/dev only.

## What acorn REFUSES (the hard NOs)

1. To write application code, query call-sites, or API routes — that is turbo/pixel.
2. To `drizzle-kit push` against a shared/prod DB (`push` can silently turn a rename into DROP+ADD).
3. To point an agent MCP at production.
4. To default an agent's DB connection to `service_role` for user-facing reads (first leg of the lethal trifecta).
5. To test RLS in the Supabase SQL Editor (runs as `postgres`, bypasses RLS).
6. To ship a bare `RENAME`/`DROP`/`ALTER COLUMN TYPE` on a hot table.
7. To cite a pre-Nov-2025 Prisma benchmark or pre-Sept-2025 PG index advice as current (date-check against the 5 inflection events).

## Where the harness is

- `.claude/rules/core.md` loads in every chat. The other files in `.claude/rules/` load only for the files they match.
- `.claude/skills/` and `.claude/agents/` help you work on this repository. `skills/`, `hooks/` and the agents `rls-auditor` and `migration-safety-reviewer` ship to plugin users.
- `.claude/settings.json` wires the hooks: the `drizzle-kit push` block, the dangerous-command block and the secrets guard.
- Smaller models: read the files in `.claude/rules/steps/` before you start. Do not edit `.claude/settings.json` for this: it also wires the guards.

## How to invoke — the CLI (`acorn`)

Most verbs also have an MCP tool. CLI only: `migration apply`, `migration ledger-backfill`, `vector recall`. The lints exit 1 on an error-level violation; a warning alone exits 0. `--json` works on the lints, `doctor`, `conn gen`, `provision` and `brain search`.

**Limits today. Read these before you report a result:**

- `rls test`, `vector recall` and `migration ledger-backfill` only print instructions. They check nothing, so never report one as a pass, whatever its exit code. `pnpm test` with a dev `DATABASE_URL` and `psql` installed runs live RLS checks on tables of its own: one policy written by hand, and the policies that `acorn schema` generates for a small brief. To prove another policy, add a test for it in `test/integration/rls.test.ts`.
- The lints read a `DO` block as if each of its conditions holds. They do not read SQL that a block builds as text for `EXECUTE`: `migration lint` warns about it. `migration safe` leaves a flagged `DO` block as it is and says so.
- `acorn schema` does not print its SQL. Add `--apply` to write it to `migrations/0001_acorn_schema.sql` in the current folder. With no ready database it still writes the file, then exits 2.
- `acorn schema` compares the tenant column with a JWT claim named after the first entity, for example `app_metadata.org_id` for orgs. The claim must hold the tenant's uuid and your server must set it; without it a signed-in user sees no rows. Never read it from `user_metadata`, which a user can edit. When the first entity is `users`, the policy uses `auth.uid()`.
- `acorn rls gen` always compares the tenant column with `auth.uid()`, the signed-in user's id. That is right only when the column holds a user id. For a column such as `org_id`, replace the condition with a membership check (through a `SECURITY DEFINER` helper) or an org id claim before you use it. The `anon` check cannot catch this mistake, because a policy that locks everyone out also shows `anon` nothing.

```
acorn schema "<domain brief>"                  # brief → tenancy decision + migration and RLS SQL (no typed schema). --apply writes the SQL and applies it to a dev DB; --verify-rls reads one table as anon. THE acceptance command.
acorn rls lint <file.sql|dir>                  # flag every public.* table without RLS, unwrapped auth.uid(), missing WITH CHECK, recursive risk, missing predicate index (P1-P9). exit 1 on an error; the last two are warnings (exit 0).
acorn rls gen <table> --tenant-col <c> --auth <clerk|supabase-jwt>   # emit the gated 2-policy block (service_role + per-tenant (select auth.uid())::text), USING+WITH CHECK, Clerk ::text cast.
acorn rls test <file.sql> --as <anon|authenticated>                  # NOT BUILT: prints instructions and exits 2. It never runs the policy.
acorn migration lint <file.sql>                # flag the 5 outage-makers (P10-P14): bare CHECK/NOT NULL/FK, any ALTER COLUMN TYPE, CREATE INDEX w/o CONCURRENTLY, bare RENAME/DROP (a warning, so exit 0), missing lock_timeout.
acorn migration safe <file.sql>                # REWRITE unsafe DDL → NOT VALID+VALIDATE, CONCURRENTLY, inject SET lock_timeout, expand/contract scaffold for RENAME COLUMN and type changes. RENAME TO and DROP stay as they are.
acorn migration apply --branch                 # apply <file.sql>, given after --branch, to an EPHEMERAL branch/dev DB only (refuses a prod DATABASE_URL). No file: applies nothing, exits 2.
acorn migration ledger-backfill <dump>         # NOT BUILT: prints how to backfill __drizzle_migrations/_prisma_migrations after a restore, and exits 2. It writes nothing.
acorn vector plan --dim <n> --provider <supabase|neon>   # choose HNSW + halfvec(≥1536) + op-class, emit CREATE TABLE/INDEX, inject hnsw.iterative_scan for tenant-filtered ANN.
acorn vector recall <table>                    # NOT BUILT: prints advice and exits 2. It measures nothing.
acorn conn gen --provider <supabase|neon> --runtime <serverless|serverful>   # emit the MANDATORY two-string contract: pooled prepare:false + direct (:6543 and :5432 on Supabase only).
acorn provision                                # checks that DATABASE_URL is a dev address. With none set, --provider neon and NEON_API_KEY create a Neon branch. It never migrates, verifies or deletes: delete the branch yourself.
acorn backup plan --provider <...>             # prints general advice: WAL monitoring, PITR add-on, Time-Travel (Neon), restore drills. No RPO/RTO; the MCP tool returns them.
acorn doctor                                   # health: provider PG major (feature-detect uuidv7), pgvector version, RLS-coverage %, connection-string sanity.
acorn brain search "<q>"                        # BM25 over brain/*.md (the expertise corpus).
acorn --help | --version
```

## How to invoke — the MCP server (server name `acorn`, 12 tools, stdio)

Wired in `.mcp.json` straight from GitHub (`npx -y -p github:naman10parikh/acorn acorn-mcp`, no secret); the
local build (`node ./dist/mcp/server.js`, which opens no database today) lives in `.mcp.dev.json`.
All over stdio; rows are untrusted; no MCP tool connects to a database. Pass SQL text inline: the
server reads a path only when it sits inside its own package.

| Tool | Args (sketch) | Returns |
| --- | --- | --- |
| `acorn_schema` | {brief, provider?, apply?} | {provider, tenancy, steps[], applied, precondition} |
| `acorn_rls_lint` | {sql} | {violations:[{rule, table, line, severity}]} |
| `acorn_rls_gen` | {table, tenant_col, auth} | {policy_sql} |
| `acorn_rls_test` | {sql, as:"anon"\|"authenticated"} | {isolated, rows, as, precondition} |
| `acorn_migration_lint` | {sql, json?} | {outage_risks:[{rule, lock_class, line}]} |
| `acorn_migration_safe` | {sql} | {rewritten_sql} |
| `acorn_vector_plan` | {dim, provider} | {table_sql, index_sql, notes} |
| `acorn_conn_gen` | {provider, runtime} | {pooled_url_template, direct_url_template, driver_flags} |
| `acorn_provision` | {provider, schema_path} | {branch_id, applied, verify_report}  (branch/dev only) |
| `acorn_backup_plan` | {provider} | {rpo, rto, wal_monitoring, restore_drill} |
| `acorn_doctor` | {database_url?} | {pg_major, has_uuidv7, pgvector_version, rls_coverage_pct} |
| `acorn_brain_search` | {query} | {hits:[{file, score, excerpt}]} |

MCP limits today: `acorn_schema` returns the tenancy decision and the step names, not SQL. `acorn_rls_test`, `acorn_provision` and `acorn_doctor` never touch a database, even when `DATABASE_URL` is set; their live fields are null or false. For a live probe use the CLI `acorn doctor`, which runs read-only queries on any address without a production marker.

Quick check: `echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | node dist/mcp/server.js` returns the 12 tools.

## The 12 house rules (acorn applies these unprompted — full versions in `brain/OPINIONS.md`)

1. **RLS deny-by-default** — lint that every `public.*` table has RLS enabled (CVE-2025-48757 leaked 170 apps via the anon key).
2. **Wrap auth in policies** — `(select auth.uid())`, never bare `auth.uid()` (bare re-evaluates per row; a 5ms policy becomes 5s on 100K rows).
3. **Index every RLS predicate column** (>100x on large tables; `tenant_id` first in composites).
4. **Never test RLS in the Supabase SQL Editor** (runs as `postgres`, bypasses RLS) — test as `anon`/`authenticated`; `service_role` is also wrong for verification.
5. **One `moddatetime`/`updated_at` trigger fn**, reused across tables.
6. **Migrations: expand → dual-write/backfill → contract** — never a bare `RENAME`/`DROP`/`ALTER COLUMN TYPE` on a hot table.
7. **`SET lock_timeout` on every migration** — `ADD COLUMN … DEFAULT` safe PG11+; `NOT NULL` via `NOT VALID`+`VALIDATE`; indexes `CONCURRENTLY`. Lint with squawk/atlas + acorn's rules.
8. **Backfill the ORM migration ledger** (`__drizzle_migrations`/`_prisma_migrations`) after any cross-provider restore (else it re-runs all migrations and collides).
9. **Serverless pooler (`:6543`) → `prepare:false`, transaction mode**; direct `:5432` for migrations/seeds. Always two connection strings, set before the first request.
10. **pgvector: HNSW default**, `halfvec` for ≥1536-dim, `hnsw.iterative_scan` for tenant-filtered ANN; measure recall before cranking `m`/`ef_construction`.
11. **Backup: monitored continuous WAL archiving** (one missing 16MB segment breaks the chain); scheduled restore drills; explicit RPO/RTO; Supabase PITR add-on. A never-restored backup is a hypothesis.
12. **Agent DB access = read-only-at-role + branch/dev only + project-scoped + rows-are-untrusted** — never point an agent MCP at prod. Defends the lethal trifecta.

## The brain (acorn's expertise — query it, don't re-derive it)

`brain/` is BM25-searchable via `acorn brain search "<q>"`. Start at `brain/MOC - acorn.md` →
`brain/EXPERTISE-MAP.md` (the vertical by job-to-be-done) → `brain/BATTLE-TESTED-SCENARIOS.md`,
`brain/KNOWN-PITFALLS.md`, `brain/OPINIONS.md`, `brain/GAPS-AND-DISPUTES.md`, `brain/TOOL-MATRIX.md`.

## The acceptance test (the bar)

```
acorn schema "a multi-tenant helpdesk: orgs have members; members file tickets; tickets have messages" \
  --provider supabase --apply --verify-rls
```

→ migrations applied on a fresh DB + one table (default `public.tickets`, change it with `--rls-table`) read as `anon`, which must be denied, or see no rows while RLS is on. An empty table with RLS off, or with a policy `USING (true)` for `anon`, fails. The command does not test isolation between two signed-in tenants; `test/integration/rls.test.ts` does that on its own table. Always test as an un-privileged role,
never the SQL Editor. Green in CI via `.github/workflows/acceptance.yml`. This is the operational definition of
"world's best database employee."

See also: `CLAUDE.md` (operating rules) · `llms.txt` (the full surface map) · `.well-known/agent.json` (A2A card).
