// src/sandbox/provision.ts — acorn's sandbox primitives (E3, SANDBOX/INFRA component).
//
// HARNESS-OVERRIDES §11 (OVERRIDE — the vertical's runtime IS a database): acorn's true sandbox is an
// ephemeral Postgres (a Neon branch ≤500ms / a Supabase branch / a `supabase/postgres` container in an E2B
// microVM). This module holds the SAFETY-CRITICAL, DB-agnostic primitives:
//   • prodGuard()      — the load-bearing invariant: REFUSE a production-looking DATABASE_URL. Pure +
//                        unit-testable WITHOUT a DB (the integration test asserts it always blocks prod).
//   • psqlAvailable()  — is the `psql` system client present? (the zero-npm-dep way to talk to Postgres —
//                        psql is a system binary like actionlint/gh, NOT a project dependency).
//   • applySql()       — run a .sql script against a branch/dev DB via psql (used by apply + the RLS tests).
//   • runRlsAsRole()   — run a probe SET ROLE to the UN-PRIVILEGED role (authenticated/anon) + a query — the
//                        flagship invariant (NEVER the SQL Editor / postgres / service_role).
//
// NO LLM, NO npm DB driver. When `psql` or a branch DB is absent (local dev: docker daemon down, no psql),
// the callers report the precondition HONESTLY (skip) — they never fabricate an apply or a query result.
// The prod-write refusal is enforced at THIS layer, before any psql call, so it holds even with a live DB.

import { spawnSync } from "node:child_process";

/**
 * Does the text name a production database? URL escapes are undone first, then each run of letters is read on its
 * own, so `prod1`, `app_prd`, `myprod` and `app%2Dprod` all count. More letters after the marker make another word
 * (`product`, `prodigy`), unless they are `db`. `nonprod` and `preprod` say that the database is not production.
 * hooks/block-prod-push.sh holds the same two patterns: change both. test/prod-names.test.ts compares the answers.
 */
function namesProduction(text: string): boolean {
  const plain = text.replace(/%([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return plain
    .toLowerCase()
    .split(/[^a-z]+/)
    .some((word) => /production|(prod|prd)(db)?$/.test(word) && !/^((non|pre)(prod|prd)(db)?|reproductions?)$/.test(word));
}

/**
 * Decide whether a DATABASE_URL is safe for acorn to MUTATE (apply migrations / write). acorn operates
 * BRANCH/DEV ONLY — it must never apply to production (OPINIONS §Backup, SCENARIO #8). This is deny-by-
 * default: a URL is allowed ONLY if it is positively recognized as ephemeral/local/branch.
 *
 * Allowed (branch/dev): localhost / 127.0.0.1 / a docker-network host / a Neon endpoint
 * with a branch marker (`br-` or `branch`; `-pooler` is not one, because production uses it too) / an explicit ACORN_DEV_DB=1 override (the operator vouches it's a throwaway).
 * Refused (prod): everything else, and ANY url with an obvious prod marker (`prod`, `production`, a bare
 * Supabase project pooler host with no branch marker).
 */
export interface ProdGuardResult {
  readonly allowed: boolean;
  readonly reason: string;
}

export function prodGuard(databaseUrl: string | undefined, opts?: { devOverride?: boolean }): ProdGuardResult {
  const devOverride = opts?.devOverride ?? process.env.ACORN_DEV_DB === "1";

  if (!databaseUrl || databaseUrl.trim().length === 0) {
    return { allowed: false, reason: "no DATABASE_URL — acorn never guesses a target; provide a branch/dev URL." };
  }

  const url = databaseUrl.toLowerCase();

  // Hard refuse on any explicit production marker, even if a dev override is set (belt + suspenders).
  if (namesProduction(databaseUrl)) {
    return { allowed: false, reason: "DATABASE_URL contains a production marker (prod/production) — acorn refuses to mutate production (SCENARIO #8). Use a branch/dev DB." };
  }

  // Judge the host psql will connect to, not the whole text: a marker in the password, the role or the database name
  // says nothing about the target, `?host=`, `?hostaddr=` or a `?service=` file replaces the host (psql ignores spaces
  // around the name), and a comma lists more, also written %2C. psql reads text without postgres:// as key=value pairs.
  const host = /^postgres(?:ql)?:\/\/(?:[^@/]*@)?([^/?]*)/.exec(url)?.[1] ?? "";
  const project = /^postgres(?:ql)?:\/\/[^.:@/]*\.([^:@/]*)/.exec(url)?.[1] ?? ""; // a pooler user is role.project
  const query = [...new URLSearchParams(url.split("?").slice(1).join("&")).keys()].map((key) => key.trim());
  const oneHost = !/[,%]/.test(host) && !query.some((key) => ["host", "hostaddr", "service"].includes(key));

  // Positively-recognized ephemeral/local targets.
  const isLocal =
    oneHost && /^postgres(?:ql)?:\/\/[^@/]*@(?:(?:localhost|127\.0\.0\.1|0\.0\.0\.0|postgres|db|host\.docker\.internal)[:\/]|\[::1\])/.test(url);
  const isNeonBranch = oneHost && /\.neon\.tech(:|$)/.test(host) && /(br-|branch)/.test(host);
  const isSupabaseBranch = oneHost && /\.supabase\.(co|com)(:|$)/.test(host) && /(branch|-dev|preview)/.test(`${project}@${host}`);

  if (isLocal) return { allowed: true, reason: "local/containerized Postgres (localhost / docker host) — safe to mutate (ephemeral)." };
  if (isNeonBranch) return { allowed: true, reason: "Neon branch endpoint — safe to mutate (branch is throwaway, merged/destroyed on completion)." };
  if (isSupabaseBranch) return { allowed: true, reason: "Supabase database branch — safe to mutate (per-PR branch)." };

  if (devOverride) {
    return { allowed: true, reason: "ACORN_DEV_DB=1 override — operator vouches this is a throwaway dev DB (acorn still refuses any prod marker)." };
  }

  return {
    allowed: false,
    reason:
      "DATABASE_URL is not recognized as a branch/dev target (not localhost, not a Neon/Supabase branch). " +
      "acorn refuses to mutate it (could be production). Use a branch/dev DB, or set ACORN_DEV_DB=1 if you are CERTAIN it is throwaway.",
  };
}

/** Is the `psql` system client on PATH? (the zero-dep way acorn talks to Postgres.) */
export function psqlAvailable(): boolean {
  const res = spawnSync("psql", ["--version"], { encoding: "utf8" });
  return res.status === 0;
}

export interface SqlRunResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;
}

/**
 * Run a SQL script against a branch/dev DB via psql. ENFORCES prodGuard first — a prod URL is refused
 * before psql is ever invoked. Returns the captured result; the caller decides pass/fail. `ON_ERROR_STOP`
 * makes a mid-script failure non-zero (no half-applied state slips through silently).
 */
export function applySql(databaseUrl: string, sql: string, opts?: { devOverride?: boolean }): SqlRunResult {
  const guard = prodGuard(databaseUrl, opts);
  if (!guard.allowed) {
    return { ok: false, stdout: "", stderr: `acorn: refused — ${guard.reason}`, code: null };
  }
  if (!psqlAvailable()) {
    return { ok: false, stdout: "", stderr: "acorn: psql not on PATH — install postgresql-client to apply against a branch/dev DB.", code: null };
  }
  // psql must go where the checked address says: PGHOSTADDR and PGSERVICE replace the host even of a full address,
  // and the others fill in a part it leaves out. PGSERVICEFILE can stay: it does nothing until a service is named.
  const env = { ...process.env, PGHOSTADDR: undefined, PGSERVICE: undefined, PGHOST: undefined, PGPORT: undefined, PGDATABASE: undefined };
  const res = spawnSync("psql", [databaseUrl, "-v", "ON_ERROR_STOP=1", "-X", "-q"], {
    input: sql,
    encoding: "utf8",
    env,
  });
  return { ok: res.status === 0, stdout: res.stdout ?? "", stderr: res.stderr ?? "", code: res.status };
}

/**
 * Run a query AS THE UN-PRIVILEGED ROLE — the flagship invariant (test RLS as authenticated/anon, NEVER as
 * postgres/service_role/the SQL Editor; OPINIONS top, SCENARIOS top). Wraps the query in a transaction that
 * SET ROLE <role> + (for authenticated) sets the request.jwt.claims GUC so auth.uid() resolves, then runs
 * the probe and ROLLBACKs (read-only-at-role by construction). Returns the probe output for the caller to
 * assert isolation against.
 */
export function runRlsAsRole(
  databaseUrl: string,
  role: "authenticated" | "anon",
  probeSql: string,
  opts?: { jwtSub?: string; devOverride?: boolean },
): SqlRunResult {
  const sub = role === "authenticated" && opts?.jwtSub ? opts.jwtSub : "";
  // Build the role-scoped probe. Supabase's auth.uid() resolves the JWT subject from a session GUC — but the
  // GUC NAME differs across supabase/postgres image versions: some read the per-claim `request.jwt.claim.sub`
  // (e.g. 15.8.1.x: `current_setting('request.jwt.claim.sub')`), others the JSON-blob `request.jwt.claims`
  // (`->>'sub'`). We set BOTH (transaction-local) so auth.uid() resolves regardless of the image. Verified on
  // supabase/postgres:15.8.1.135 (its auth.uid() reads request.jwt.claim.sub). For anon there are no claims.
  // BEGIN/ROLLBACK keeps it side-effect-free (read-only-at-role by construction).
  const subEsc = sub.replace(/'/g, "''");
  const claimsJson = JSON.stringify({ sub }).replace(/'/g, "''");
  const wrapped = [
    "BEGIN;",
    sub ? `SELECT set_config('request.jwt.claim.sub', '${subEsc}', true);` : "-- anon: no jwt claim.sub",
    sub ? `SELECT set_config('request.jwt.claims', '${claimsJson}', true);` : "-- anon: no jwt claims blob",
    `SET LOCAL ROLE ${role};`,
    probeSql.trim().endsWith(";") ? probeSql.trim() : probeSql.trim() + ";",
    "ROLLBACK;",
  ].join("\n");
  return applySql(databaseUrl, wrapped, opts);
}
