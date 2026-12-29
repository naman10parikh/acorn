// src/mcp/tools.ts — acorn's 12 MCP tools as pure handler functions over the B2/B3 internals.
//
// C1 (HARNESS-OVERRIDES §7): acorn ships its OWN MCP server exposing the database vertical's operations —
// NOT the inherited 4-server template, NOT a Supabase-remote-MCP passthrough. Each tool here wraps acorn's
// *expertise* (lint / generate / verify / plan) so a sibling agent (turbo, the energy hub) can call e.g.
// `acorn_rls_lint` over JSON-RPC. The handlers reuse the EXACT same deterministic functions the CLI calls
// (src/lint/*, src/gen/*, src/transform/*, src/brain/search) — one source of truth, no LLM in the lints.
//
// Constitutional rule (TOOL-MATRIX §4 security rules, SCENARIO #2): no handler here opens a database, with or
// without DATABASE_URL. acorn_schema, acorn_rls_test, acorn_provision and acorn_doctor return the plan or
// contract + the precondition rather than faking a live result. Live work is in the CLI (src/sandbox/). A
// handler that ever connects must be read-only-at-role, branch/dev-only and project-scoped, and must TREAT
// RETURNED ROWS AS UNTRUSTED.

import { lintRls } from "../lint/rls.js";
import { lintMigration, migrationOutageRisks } from "../lint/migration.js";
import { readScripts, readSql, sqlFilesIn, type Script } from "../lint/sql-files.js";
import { safeMigration } from "../transform/safe-migration.js";
import { genRlsPolicy, type AuthMode } from "../gen/rls-policy.js";
import { genConnString, type ConnProvider, type ConnRuntime } from "../gen/conn-string.js";
import { planVector, type VectorProvider } from "../gen/vector-plan.js";
import { decideTenancy } from "../gen/tenancy.js";
import { searchBrain } from "../brain/search.js";
import { existsSync, statSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Allowlist root for file-path arguments (BLOCKER fix, adversary finding #1). MCP callers reach acorn over
// the JSON-RPC wire and do NOT share its filesystem, so an unconstrained `existsSync(value)→readFileSync`
// would let any client exfiltrate any file acorn can read (incl. .env secrets). We only ever read a path
// that resolves INSIDE the repo. Compiled layout is <repo>/dist/mcp/tools.js → repo is two dirs up.
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** An optional explicit migrations dir; still must resolve inside REPO_ROOT to be honoured. */
const ALLOWED_ROOT = (() => {
  const env = process.env.ACORN_MIGRATIONS_DIR;
  if (typeof env === "string" && env.length > 0) {
    const abs = resolve(REPO_ROOT, env);
    if (abs === REPO_ROOT || abs.startsWith(REPO_ROOT + "/")) return abs;
  }
  return REPO_ROOT;
})();
/** True only if `abs` is the allowlist root itself or strictly inside it (mirrors the cockpit guard). */
function isContained(abs: string): boolean {
  return abs === ALLOWED_ROOT || abs.startsWith(ALLOWED_ROOT + "/");
}

/** A JSON-RPC tool definition surfaced by `tools/list`. */
export interface ToolDef {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  /** the handler: validated args in, a JSON-serialisable result out. */
  readonly handler: (args: Record<string, unknown>) => unknown;
}

// ── small arg helpers (defensive: MCP args arrive untrusted over the wire) ──────
function str(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== "string") throw new Error(`'${key}' must be a string`);
  return v;
}
function optStr(args: Record<string, unknown>, key: string, dflt: string): string {
  const v = args[key];
  return typeof v === "string" ? v : dflt;
}
function num(args: Record<string, unknown>, key: string): number {
  const v = args[key];
  const n = typeof v === "number" ? v : Number.parseInt(String(v), 10);
  if (!Number.isFinite(n)) throw new Error(`'${key}' must be a number`);
  return n;
}

/**
 * Resolve `sql` that may be a literal SQL string OR a path to a .sql file/dir. Mirrors the CLI's
 * `acorn rls lint <file|dir>` ergonomics so an agent can pass either. A path is only read if it (a) resolves
 * INSIDE the repo allowlist root (containment — `..`/absolute escapes are rejected) AND (b) is a .sql file,
 * or a directory (only its .sql children are read). Anything else — non-existent, out-of-tree, or a non-.sql
 * file like `.env`/`/etc/passwd` — is refused when it is a bare path, and is otherwise inline SQL (the lints/rewriters are
 * pure text transforms, so a non-SQL string is just analysed, never echoed as file content). This is the
 * BLOCKER fix: an MCP caller can no longer turn a tool arg into an arbitrary file read.
 */
function resolveSql(value: string): string {
  return resolveScripts(value).map((s) => (typeof s === "string" ? s : s.undo)).join("\n;\n"); // the last statement of a file needs no ";"
}

/** The same, one script for each file of a folder, in the order that they run in. */
function resolveScripts(value: string): Script[] {
  try {
    // Reject anything that isn't a path we'd accept BEFORE touching the filesystem: it must end in .sql
    // (file) or be an existing dir, and it must resolve inside the allowlist root. Resolving first then
    // checking the prefix collapses `..` traversal (e.g. `../../etc/passwd` → /etc/passwd, not contained).
    const abs = resolve(ALLOWED_ROOT, value);
    if (isContained(abs) && existsSync(abs)) {
      const st = statSync(abs);
      // Only .sql files are readable as paths — `.env`, `.pem`, etc. fall through to the check below.
      if (st.isFile() && abs.endsWith(".sql")) return [readSql(abs)];
      if (st.isDirectory()) {
        const files = sqlFilesIn(abs);
        if (files.length > 0) return readScripts(files);
      }
    }
  } catch {
    // unreadable: fall through to the check below
  }
  // One word made only of path characters, or one line that ends in .sql or starts as only a path can (/, ~, ., \, C:),
  // is a file or folder name and not SQL. So is one line with a slash and nothing that SQL has around one, and one line
  // that does not begin with the first word of a Postgres command. Linting that text would report a clean pass on
  // something nobody read. The message is the same whether or not the path exists, so it does not reveal which files exist.
  const text = value.trim();
  const path = /^(?:(?:[\w.~:\\/-]|[^\x00-\x7f])+|[^;\n]*\.sql|(?:[~.\\]|\/(?!\*)|[a-z]:[\\/]).*|(?!select\b|.*--)[^;\n()'"=,*]*[\\/][^;\n()'"=,*]*)$/i;
  if (path.test(text) || (/^[^;\n]+$/.test(text) && !SQL_START.test(text))) {
    throw new Error("'sql' looks like a path with no .sql this server can read, so nothing was checked. It reads files only inside its own package: pass the SQL text inline.");
  }
  return [value];
}

/** A comment, or the first word of each command that Postgres has. */
const SQL_START = new RegExp(
  "^(?:--|/\\*|\\(|(?:abort|alter|analy[sz]e|begin|call|checkpoint|close|cluster|comment|commit|copy|create|deallocate|declare|delete|" +
    "discard|do|drop|end|execute|explain|fetch|grant|import|insert|listen|load|lock|merge|move|notify|prepare|reassign|refresh|" +
    "reindex|release|reset|revoke|rollback|savepoint|security|select|set|show|start|table|truncate|unlisten|update|" +
    "vacuum|values|with)\\b)",
  "i",
);

/** The 12 acorn tools (PLAN §4 MCP list). CLI only: `migration apply`, `migration ledger-backfill`, `vector recall`. */
export const TOOLS: readonly ToolDef[] = [
  {
    name: "acorn_schema",
    description:
      "A one-line domain brief → the tenancy decision + the ordered step names. It returns no SQL and never opens a database, even when DATABASE_URL is set. To write the SQL, apply it to a branch/dev DB and check RLS, run the CLI: `acorn schema \"<brief>\" --apply --verify-rls`.",
    inputSchema: {
      type: "object",
      properties: {
        brief: { type: "string", description: "a one-line domain brief, e.g. 'a multi-tenant helpdesk: orgs have members; members file tickets'" },
        provider: { type: "string", enum: ["supabase", "neon", "postgres"], description: "the target provider (default supabase)" },
        apply: { type: "boolean", description: "(ignored: this tool never applies anything; use the CLI)" },
      },
      required: ["brief"],
    },
    handler: (args) => {
      const brief = str(args, "brief");
      const provider = optStr(args, "provider", "supabase");
      const tenants = /\b(enterprise|regulated|hospital|bank|residency)\b/i.test(brief) ? 300 : 10_000;
      // Same words as step 1 of src/dispatch/schema-flow.ts, so MCP and the CLI pick the same tenancy.
      const decision = decideTenancy({ tenants, regulated: /\b(regulated|residency|hospital|bank)\b/i.test(brief) });
      const steps = ["design (tenancy + columns)", "migration generation", "rls-policy generation", "apply to branch", "eval / verify"];
      return {
        provider,
        tenancy: { model: decision.model, rationale: decision.rationale, notes: decision.notes },
        steps,
        applied: false,
        precondition:
          "This tool never opens a database, even when DATABASE_URL is set. This is the deterministic design, not a fake apply. To apply it, run `acorn schema \"<brief>\" --apply --verify-rls` with a branch/dev DATABASE_URL.",
      };
    },
  },
  {
    name: "acorn_rls_lint",
    description:
      "Flag every public.* table without RLS; unwrapped auth.uid(); missing WITH CHECK; recursive-policy risk; missing predicate index; the Clerk ::text cast (P1-P9). Deterministic SQL-text analysis, NO LLM. `sql` may be inline SQL or a path to a .sql file/dir.",
    inputSchema: {
      type: "object",
      properties: {
        sql: { type: "string", description: "inline SQL OR a path to a .sql file or directory" },
        json: { type: "boolean", description: "(ignored — the MCP result is always structured)" },
      },
      required: ["sql"],
    },
    handler: (args) => {
      const result = lintRls(resolveScripts(str(args, "sql")));
      return {
        violations: result.violations.map((v) => ({ rule: v.rule, table: v.table, line: v.line, severity: v.severity, message: v.message })),
        failed: result.failed,
      };
    },
  },
  {
    name: "acorn_rls_gen",
    description:
      "Emit the gated 2-policy block for a tenant table: a service_role gate (documentation of intent) + a per-tenant policy using the WRAPPED (select auth.uid()), BOTH USING and WITH CHECK, plus the predicate index and the Clerk ::text cast when auth=clerk (SCENARIO B2 — the cast is mandatory or the policy silently denies all).",
    inputSchema: {
      type: "object",
      properties: {
        table: { type: "string" },
        tenant_col: { type: "string", description: "the tenant-scoping column, e.g. org_id, user_id" },
        auth: { type: "string", enum: ["clerk", "supabase-jwt"], description: "the auth provider (drives the ::text cast)" },
      },
      required: ["table", "tenant_col", "auth"],
    },
    handler: (args) => {
      const auth = (optStr(args, "auth", "supabase-jwt") === "clerk" ? "clerk" : "supabase-jwt") as AuthMode;
      const policy_sql = genRlsPolicy({ table: str(args, "table"), tenantCol: str(args, "tenant_col"), auth });
      return { policy_sql };
    },
  },
  {
    name: "acorn_rls_test",
    description:
      "NOT BUILT: explains how to test a policy as the UN-PRIVILEGED role (anon | authenticated) on a branch/dev DB. It does not run the policy and never opens a database, even when DATABASE_URL is set, so `isolated` is always null. NEVER test in the Supabase SQL Editor (it runs as postgres and bypasses ALL RLS, the flagship rule).",
    inputSchema: {
      type: "object",
      properties: {
        sql: { type: "string", description: "the policy SQL (inline or path)" },
        as: { type: "string", enum: ["anon", "authenticated"], description: "the un-privileged role to test as" },
      },
      required: ["sql", "as"],
    },
    handler: (args) => {
      const as = optStr(args, "as", "authenticated");
      return {
        isolated: null,
        rows: null,
        as,
        precondition:
          "RLS tests run as the un-privileged role (SET ROLE " +
          as +
          " + request.jwt.claims), NEVER the SQL Editor. This tool never opens a database, even when DATABASE_URL is set: nothing was tested, and this is not a fake pass. To test for real, start one with `docker run -d -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:5432:5432 supabase/postgres:15.8.1.135`, then add your policy to test/integration/rls.test.ts, which today checks only its own table.",
      };
    },
  },
  {
    name: "acorn_migration_lint",
    description:
      "Flag the 5 outage-makers (P10-P15) with the Postgres lock class each takes: bare ADD CONSTRAINT CHECK / SET NOT NULL / ADD FK, ALTER COLUMN TYPE, CREATE INDEX w/o CONCURRENTLY, bare RENAME/DROP, missing lock_timeout. Deterministic, NO LLM. `sql` may be inline or a path.",
    inputSchema: {
      type: "object",
      properties: {
        sql: { type: "string", description: "inline migration SQL OR a path to a .sql file" },
        json: { type: "boolean", description: "(ignored — the MCP result is always structured)" },
      },
      required: ["sql"],
    },
    handler: (args) => {
      const sql = resolveSql(str(args, "sql"));
      const failed = lintMigration(sql).failed;
      return { outage_risks: migrationOutageRisks(sql).map((r) => ({ rule: r.rule, lock_class: r.lockClass, line: r.line, severity: r.severity, message: r.message })), failed };
    },
  },
  {
    name: "acorn_migration_safe",
    description:
      "Rewrite unsafe DDL into the safe form: bare CHECK/NOT NULL/FK → NOT VALID + VALIDATE; CREATE INDEX → CONCURRENTLY; inject SET lock_timeout; expand/contract scaffold for RENAME/ALTER TYPE (G5, SCENARIO #4 — the 84M-row/4h12m outage the two-step did in 42min/$0). Deterministic text rewrite, NO LLM.",
    inputSchema: {
      type: "object",
      properties: { sql: { type: "string", description: "the migration SQL to rewrite (inline or path)" } },
      required: ["sql"],
    },
    handler: (args) => {
      const { sql, notes } = safeMigration(resolveSql(str(args, "sql")));
      return { rewritten_sql: sql, notes };
    },
  },
  {
    name: "acorn_vector_plan",
    description:
      "Choose HNSW + halfvec(≥1536-dim) + op-class, emit the CREATE TABLE/INDEX, inject hnsw.iterative_scan for tenant-filtered ANN, record embedding model+dim (OPINIONS §pgvector, SCENARIOS #9/#10). Deterministic, NO LLM.",
    inputSchema: {
      type: "object",
      properties: {
        dim: { type: "number", description: "embedding dimension, e.g. 1536" },
        provider: { type: "string", enum: ["supabase", "neon"] },
        table: { type: "string", description: "the embeddings table name (default documents)" },
      },
      required: ["dim", "provider"],
    },
    handler: (args) => {
      const provider = (optStr(args, "provider", "supabase") === "neon" ? "neon" : "supabase") as VectorProvider;
      const plan = planVector({ dim: num(args, "dim"), provider, table: optStr(args, "table", "documents") });
      return { table_sql: plan.tableSql, index_sql: plan.indexSql, notes: plan.notes };
    },
  },
  {
    name: "acorn_conn_gen",
    description:
      "Emit the MANDATORY two-connection-string contract: pooled :6543 (prepare:false) for the app + direct :5432 for migrations/seeds, with connection_limit≈1 for serverless. The #1 production breakage in the vertical (SCENARIO #11/#12). Deterministic, NO LLM.",
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: ["supabase", "neon"] },
        runtime: { type: "string", enum: ["serverless", "serverful"] },
      },
      required: ["provider", "runtime"],
    },
    handler: (args) => {
      const provider = (optStr(args, "provider", "supabase") === "neon" ? "neon" : "supabase") as ConnProvider;
      const runtime = (optStr(args, "runtime", "serverless") === "serverful" ? "serverful" : "serverless") as ConnRuntime;
      const c = genConnString(provider, runtime);
      return { pooled_url_template: c.pooledUrlTemplate, direct_url_template: c.directUrlTemplate, driver_flags: c.driverFlags, env: c.env, notes: c.notes };
    },
  },
  {
    name: "acorn_provision",
    description:
      "States the branch/dev-only provisioning contract (SCENARIO #8). It creates, migrates and verifies nothing, and never opens a database, even when DATABASE_URL is set. The CLI `acorn provision` checks that DATABASE_URL is a branch/dev address, or creates a Neon branch when NEON_API_KEY is set.",
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: ["supabase", "neon", "postgres"] },
        schema_path: { type: "string", description: "(ignored: this tool applies nothing)" },
      },
      required: ["provider"],
    },
    handler: (args) => {
      const provider = optStr(args, "provider", "supabase");
      return {
        branch_id: null,
        applied: false,
        provider,
        verify_report:
          "Branch/dev ONLY: acorn NEVER targets a prod DATABASE_URL (SCENARIO #8). This tool never opens a database, even when DATABASE_URL is set: nothing was provisioned or applied. Use the CLI: `acorn provision`, then `acorn migration apply --branch <file>`.",
      };
    },
  },
  {
    name: "acorn_backup_plan",
    description:
      "Emit a PITR/restore plan: monitored WAL-archive gaps (one missing 16MB segment breaks the chain), the Supabase PITR-add-on check (second-level PITR is a paid add-on; lower tiers are daily-only), Neon branch-at-timestamp Time-Travel, an explicit RPO/RTO + a restore-drill step (JTBD 6).",
    inputSchema: {
      type: "object",
      properties: { provider: { type: "string", enum: ["supabase", "neon", "postgres"] } },
      required: ["provider"],
    },
    handler: (args) => {
      const provider = optStr(args, "provider", "supabase");
      const isNeon = provider === "neon";
      const isPlain = provider === "postgres"; // self-managed: no PITR add-on and no automatic daily backup
      return {
        rpo: isNeon ? "near-zero (branch at timestamp T)" : isPlain ? "unlimited data loss until you set up backups: plain Postgres makes none by itself. With base backups + continuous WAL archiving, the loss is what was not yet archived; with pg_dump alone, everything since the last dump" : "second-level IF the Supabase PITR add-on is enabled; else last daily backup (data-loss window up to 24h)",
        rto: isNeon ? "instant branch-at-timestamp; inspect via Time-Travel BEFORE repointing main" : isPlain ? "restore the last base backup, then replay the archived WAL to the target time; with pg_dump alone, restore the last dump. Measure the time in a restore drill" : "restore-to-second with the add-on; else restore the last daily backup",
        wal_monitoring: "Monitor WAL-archive success — a single missing 16MB segment silently caps recovery at the gap. A never-restored backup is a hypothesis.",
        restore_drill: "Schedule a periodic restore drill that actually restores into a throwaway DB and verifies row counts — never assume backups work.",
        provider,
      };
    },
  },
  {
    name: "acorn_doctor",
    description:
      "Static health check: is the connection string shaped for the pooler. It never opens a database, even when DATABASE_URL is set, so PG major, uuidv7, pgvector version and RLS-coverage % are always null, never a fake value. For the live read-only probe, run the CLI `acorn doctor`.",
    inputSchema: {
      type: "object",
      properties: { database_url: { type: "string", description: "the connection string to check, as text only (defaults to $DATABASE_URL)" } },
      required: [],
    },
    handler: (args) => {
      const url = optStr(args, "database_url", process.env.DATABASE_URL ?? "");
      const connSane = url.length > 0 ? /:6543\b/.test(url) || /pgbouncer=true/.test(url) || /-pooler\./.test(url) : false;
      return {
        pg_major: null,
        has_uuidv7: null,
        pgvector_version: null,
        rls_coverage_pct: null,
        conn_string_sane: connSane,
        notes: [
          url.length > 0
            ? "This tool never opens a database, even when DATABASE_URL is set. For the live probe (PG major / uuidv7 / pgvector / RLS coverage), run the CLI `acorn doctor` on a branch/dev DB."
            : "No DATABASE_URL, and this tool never opens a database. For live probes, run the CLI `acorn doctor` on a branch/dev DB. Supabase defaults to PG17 (no native uuidv7); acorn feature-detects `SELECT uuidv7()` before using it, never hard-codes it (G15, PITFALL P34).",
        ],
      };
    },
  },
  {
    name: "acorn_brain_search",
    description:
      "BM25 search over acorn's expertise brain (brain/*.md — the Memory component). Returns ranked hits {file, score, excerpt} from the six brain artifacts. Use to retrieve acorn's stance/pitfall/scenario for a question (e.g. 'filtered ANN over-filter' → BATTLE-TESTED-SCENARIOS #9).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "number", description: "max hits (default 5)" },
      },
      required: ["query"],
    },
    handler: (args) => {
      const limit = typeof args.limit === "number" ? args.limit : 5;
      const hits = searchBrain(str(args, "query"), { limit });
      return { hits: hits.map((h) => ({ file: h.file, score: h.score, excerpt: h.excerpt })) };
    },
  },
];

/** Map for O(1) dispatch by tool name. */
export const TOOL_BY_NAME: ReadonlyMap<string, ToolDef> = new Map(TOOLS.map((t) => [t.name, t]));
