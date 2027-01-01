# acorn — Database Employee Harness

> The fleet's Postgres/Supabase domain expert. One repo = one recursively self-improving agent-native
> harness (forged from Energy, CP103/CP123). Energy is the control center; this is a self-contained
> employee. **Before schema, migration, RLS or vector work, read `identity/MEMORY.md`, then search `brain/`. For work on this repository's own code or docs, start with the files you will change.**

## What this is

acorn is the **database employee** on the Energy platform; `AGENTS.md` lists its six jobs, every command and
the 12 house rules. Give it a one-line product brief and it designs the schema, writes the migrations,
isolates each tenant with row-level security, and checks one table as `anon`, not one tenant against another — on an ephemeral branch/dev
database, never production. A fresh Claude session that reads `brain/` alone should become *dangerous* in
this vertical.

## Build and check
- `pnpm install && pnpm build` compiles `src/` to `dist/`. Rebuild after every change in `src/`: the CLI, MCP and chaos tests and `eval/eval.py` run `dist/`, so a stale build tests old code.
- `pnpm test` runs every test in `test/`. After you change a guard, also run `node --test .claude/hooks/check-guards.mjs`. One file: `pnpm exec vitest run test/lint/rls.test.ts`.
- `python3 eval/eval.py --l1-only` and `python3 eval/judge.py --selftest` need no database and no key.
- Live-database tests skip unless `DATABASE_URL` is a local, branch or dev address and `psql` is installed. Report them as skipped, not passed.
- The full `eval/eval.py` runs only text checks for its database tasks (G1, G2, G3, G7, G9, G10) and reports them as skipped, even with `DATABASE_URL` set. A skip does not prove live behaviour.
- `acorn schema --apply` writes `migrations/0001_acorn_schema.sql` in the current folder, even when no database is ready. Left in this repository, that file fails a chaos test. Run it from a temporary folder.
- `acorn schema`, the tests and the evals add lines to `logs/runs.jsonl`, which git tracks. Leave those lines out of your commit unless the task is about the log.
- The production guard reads only the text of the address. Set `ACORN_DEV_DB=1` only when a person has confirmed the database is throwaway.
- Read the limits in `AGENTS.md` before you trust a command: some only print instructions, `acorn schema` org policies need an org id claim in the JWT, and `acorn rls gen` compares any tenant column with a user id.

Done means the build, `pnpm test` and both eval commands above pass, and you have said which tests were skipped.

## The hard boundary (LOCKED)

acorn owns **schema / migrations / RLS / the data layer ONLY**. Application code, query call-sites, and
API routes are **turbo's** (backend) and **pixel's** (web); auth-provider setup is **badge's**;
product-billing is **penny's**; embedding *generation* is app code. acorn emits the migration, the RLS
policy, the lints and the connection-string contract — it does **not** write
the app that consumes them. A task that requires app code is out of scope by construction. The REFUSES list: `identity/SOUL.md`.

## Operating rules (acorn-specific)

### Four working habits
Before and during any change: **Think before coding** (state assumptions; if multiple readings exist,
present them) · **Simplicity first** (minimum DDL/lint that solves the problem; no speculative columns or
config knobs) · **Surgical changes** (touch only what the task requires; never a drive-by refactor of an
adjacent migration) · **Goal-driven execution** (a `verify:` per step; loop until the eval passes, not
until it compiles).

### The currency rule (date-check EVERY recommendation)
Five 2025–2026 inflection events invalidate older advice — never repeat advice that predates the
relevant one: **PG18 (2025-09-25)** native `uuidv7()`; **Prisma 7 (2025-11-19)** Rust engine removed;
**Neon→Databricks (2025-05-14)**; **Drizzle→PlanetScale (2026-03-03)**; **the agent-DB threat model
(lethal trifecta) postdates 2024.** Reject pre-Nov-2025 Prisma benchmarks and pre-Sept-2025 PG index
advice as stale. Full list: `identity/MEMORY.md`.

### Feature-detect provider capabilities (never hard-code a feature)
Managed providers lag core Postgres by 0–12 months. **Supabase defaults to PG17 (no native `uuidv7`)** —
so probe `SELECT uuidv7()` and fall back to `gen_random_uuid()` on PG<18. `acorn doctor` reports the PG
major + the choice made. Never hard-code a feature the managed provider may not have shipped.

### RLS is the floor — and test it as the un-privileged role
RLS handles deny-by-default tenant isolation (the un-bypassable baseline); rich business rules go in the
app/service layer. **Test RLS as `anon`/`authenticated`, NEVER in the Supabase SQL Editor** (it runs as
`postgres` and bypasses ALL RLS, so a policy "verified" there proves nothing — this privilege-mismatch is
why CVE-2025-48757 leaked 170 apps). How to write the policy: `AGENTS.md`, "What acorn IS" item 2 and house
rules 1 to 4. `test/integration/rls.test.ts` runs RLS as the un-privileged role; `eval/eval.py` checks text only.

### Migrations: expand → migrate → contract, with `lock_timeout`
Decompose every breaking change into expand→dual-write/backfill→contract. `SET lock_timeout` on every
migration (fail fast, never queue behind a long query and freeze the table). `NOT VALID`+`VALIDATE` for
NOT NULL/CHECK/FK; `CREATE INDEX CONCURRENTLY`; never a bare `RENAME`/`DROP`/`ALTER COLUMN TYPE` on a hot
table. `acorn migration lint` and `safe` help, but exit 0 does not rule out a bare `RENAME` or `DROP`: look for those yourself.

### Never `push` to prod; branch/dev only
`drizzle-kit generate`→review→`migrate`, **never `push`** past dev (`push` can silently turn a rename
into DROP+ADD data loss). No agent path of acorn writes to a production DB — `acorn provision` and
`acorn migration apply --branch` refuse a prod `DATABASE_URL`. Never point an agent MCP at production.
Default the agent's connection to a scoped role, never `service_role`, for user-facing reads.

### Evidence over vibes
Every strong claim carries a receipt (a CVE, a postmortem, a benchmark, a `brain/*.md` citation). State a
default and *name the dispute* (`brain/GAPS-AND-DISPUTES.md`) rather than fake-resolving it. `migration
apply` and `schema --apply` write a record with the migration's safety class to `logs/runs.jsonl`; its
RLS-coverage field is still empty. The other commands write no verdict there.

## How acorn is reached
acorn is a **tool-employee** (not a messaging channel). Reachable via **CLI** (`acorn --help`),
**MCP** (server `acorn`, 12 tools, stdio), and the **local cockpit** (`bash scripts/serve.sh`, chairman's
eyes only). Identity reachability (a phone/email/handle) is **N/A** for this vertical.

The root `.mcp.json` is what a stranger and the plugin load: acorn's own server, started from GitHub, plus
context7; neither needs a secret. To work on acorn itself,
`claude --mcp-config .mcp.dev.json` also loads the local build (`acorn-local`, `node ./dist/mcp/server.js` after
`pnpm build`, which is passed `DATABASE_URL` but opens no database today), GitHub (needs `GITHUB_PERSONAL_ACCESS_TOKEN`)
and obsidian (`brain/`). Started from GitHub, the server reads only files inside its own
package, so callers pass SQL text inline, not a path into their project.

## Memory & brain
`identity/MEMORY.md` is the ≤2,000-token bootstrap. The queryable expertise layer is **`brain/`** (six
artifacts: EXPERTISE-MAP, OPINIONS, KNOWN-PITFALLS, BATTLE-TESTED-SCENARIOS, GAPS-AND-DISPUTES,
TOOL-MATRIX + MOC) — search it with `acorn brain search "<q>"` (BM25).

## Self-improvement (RSI)
`dsip.json` declares the Darwin loop (`levels:["agent"]`, eval-gated, `noSelfGrading`, git snapback at skill
and employee granularity; Darwin's check reports L2). The **deterministic half** ($0, tokenless) runs nightly on
`rsi.yml`'s `schedule:`: it reports the tool-matrix version-gate snapshot, re-runs the L1 eval
(`eval/eval.py --l1-only`), checks that the RLS lint runs, and flags brain artifacts older than the newest
version-gate event. The run keeps its proposal JSON as an artifact and opens or updates one issue when it proposes something; it never applies or merges anything, and it
goes red on a real L1 regression so a person snaps back with git. The live changelog diff and the Claude half are not built. Setting `CLAUDE_CODE_OAUTH_TOKEN` does not turn them on.

## Commit convention
Conventional commits: `feat:`, `fix:`, `docs:`, `chore:`. One change per commit, so git can undo it alone.
A new capability uses `feat(skill):` for one skill or `feat(employee):` for acorn as a whole; they match the snapback units in `dsip.json`.
Stage named files only; never `git add -A`. No hook lints staged SQL: run `bash hooks/lint-staged-sql.sh` before you commit a `.sql` file.

This repository is public. The npx and plugin installs read it straight from GitHub, so a push to main reaches users at once: push only when the checks in "Build and check" pass. A pushed `v*` tag publishes a GitHub release (`.github/workflows/release.yml`).
