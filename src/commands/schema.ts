// src/commands/schema.ts — `acorn schema "<brief>"`: THE acceptance command (the CLI surface).
//
// This is the employee's headline verb: a one-line domain brief → tenancy decision + migrations + RLS
// policies + typed schema, applied to a fresh ephemeral DB, RLS verified by tests. The multi-step ROUTING
// LOOP that orchestrates design → migration-gen → rls-gen → apply → eval is the DISPATCH component (D1,
// `src/dispatch/schema-flow.ts`). This command is a thin CLI shell over `runSchemaFlow`: it parses argv,
// runs the loop (which logs each step in order — the §8 "verifiable step ordering" criterion), and prints
// the generated artifacts. The apply leg (step 4) is delegated to the sandbox (E3); without a branch/dev
// DATABASE_URL the loop reports the precondition honestly rather than faking an apply.

import { Command } from "commander";
import chalk from "chalk";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runSchemaFlow, type Provider } from "../dispatch/schema-flow.js";
import { resolveSandbox, applyAndVerify, type SandboxProvider } from "../sandbox/branch-lifecycle.js";
import { applySql, runRlsAsRole, type SqlRunResult } from "../sandbox/provision.js";

/** A table the --verify-rls anon probe may read: `table` or `schema.table`, plain identifiers only (no SQL). */
const PROBE_TABLE = /^[A-Za-z_][A-Za-z0-9_$]*(\.[A-Za-z_][A-Za-z0-9_$]*)?$/;

/**
 * What --verify-rls asks as anon: how many rows it sees in `table`, whether RLS applies to it there, and how many
 * policies open the table to it with USING (true). On an empty table, as on every fresh database, the count alone
 * is 0 with and without RLS.
 */
export function anonProbeSql(table: string): string {
  const forAnon =
    `SELECT pg_get_expr(polqual, polrelid) AS allows FROM pg_policy WHERE polrelid = '${table}'::regclass AND polpermissive AND polcmd IN ('r', '*') ` +
    `AND EXISTS (SELECT 1 FROM unnest(polroles) AS role WHERE role = 0 OR pg_has_role('anon', role, 'USAGE'))`;
  return (
    `SELECT count(*) AS n, row_security_active('${table}') AS rls, (SELECT count(*) FROM (${forAnon}) AS p WHERE allows = 'true') AS open, ` +
    `(SELECT count(*) FROM (${forAnon}) AS p) AS policies FROM ${table}`
  );
}

/**
 * The --verify-rls verdict on the answer to `anonProbeSql` (CVE-2025-48757 defense). Exit 0 when anon is denied the
 * table (no GRANT, the stronger guarantee), or reads 0 rows while RLS is on. Exit 1 when anon reads any row, or would
 * read the next one. Exit 2 when the probe could not run (e.g. no such table), because then nothing was verified.
 */
export function anonProbeVerdict(table: string, anon: SqlRunResult): { exitCode: 0 | 1 | 2; line: string } {
  if (!anon.ok) {
    // Only a denied table or schema: "permission denied to set role" means that nothing ran as anon.
    if (/permission denied for\b/i.test(anon.stderr)) {
      return { exitCode: 0, line: `RLS verified on ${table}: anon is denied (no GRANT to the public key), probed as anon, not the SQL Editor.` };
    }
    const reason = anon.stderr.trim().split("\n")[0] || `psql exit ${anon.code}`;
    return { exitCode: 2, line: `RLS not verified on ${table}: the anon probe failed: ${reason}` };
  }
  const [, rows, rls, open, policies] = /^[ \t]*(\d+)[ \t]*\|[ \t]*([tf])[ \t]*\|[ \t]*(\d+)[ \t]*\|[ \t]*(\d+)[ \t]*$/m.exec(anon.stdout) ?? [];
  if (rows === undefined) {
    return { exitCode: 2, line: `RLS not verified on ${table}: could not read the answer to the anon probe.` };
  }
  if (rows !== "0") {
    return { exitCode: 1, line: `RLS FAILED on ${table}: anon can read ${rows} row(s). Fix its policies or GRANTs.` };
  }
  if (rls !== "t" || open !== "0") {
    const why = rls === "t" ? "a policy with USING (true) lets anon in" : "RLS is off";
    return { exitCode: 1, line: `RLS FAILED on ${table}: ${why}. anon sees no rows only because the table is empty, and will read every row you add.` };
  }
  if (policies !== "0") {
    return { exitCode: 2, line: `RLS not verified on ${table}: anon sees no rows now, but ${policies} policy(ies) can let anon in, and this check does not read their conditions. Limit them to a role (TO authenticated), or make sure by hand that each condition is false for anon.` };
  }
  return { exitCode: 0, line: `RLS verified on ${table}: RLS is on, no policy lets anon in, and anon SELECT returns 0 rows, probed as anon, not the SQL Editor.` };
}

/**
 * Make the generated migration safe to re-apply (idempotent), so the acceptance test's SECOND `acorn schema
 * --apply` reports "no migrations to apply" (PLAN §5 step 2 / G7 — the cross-provider-restore idempotency
 * lesson). CREATE TABLE → CREATE TABLE IF NOT EXISTS; each CREATE POLICY gets a preceding DROP POLICY IF
 * EXISTS; ENABLE ROW LEVEL SECURITY is already idempotent. Deterministic text transform, NO LLM.
 */
function makeIdempotent(sql: string): string {
  let out = sql.replace(/\bCREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS)/gi, "CREATE TABLE IF NOT EXISTS ");
  // Prepend a DROP POLICY IF EXISTS before each named CREATE POLICY "name" ON table.
  out = out.replace(
    /CREATE\s+POLICY\s+("?[\w]+"?)\s+ON\s+([\w.""]+)/gi,
    (_m, name: string, table: string) => `DROP POLICY IF EXISTS ${name} ON ${table};\nCREATE POLICY ${name} ON ${table}`,
  );
  return out;
}

/** A stable migration id from the SQL content (the ledger key — same schema → same id → re-run is a no-op). */
function migrationId(sql: string): string {
  return "acorn_" + createHash("sha256").update(sql).digest("hex").slice(0, 16);
}

export function schemaCommand(): Command {
  return new Command("schema")
    .argument("<brief>", "a one-line domain brief, e.g. 'a multi-tenant helpdesk: orgs have members; members file tickets'")
    .option("--provider <p>", "supabase | neon | postgres", "supabase")
    .option("--apply", "apply the generated migrations to a fresh ephemeral DB")
    .option("--verify-rls", "after applying, read a table as anon; exit 1 if anon sees rows, or would see the next one")
    .option("--rls-table <table>", "the table --verify-rls reads as anon", "public.tickets")
    .option("--dry-run", "print the ordered routing plan without applying")
    .description("THE acceptance command: brief → tenancy + migrations + RLS + typed schema, applied to a fresh ephemeral DB, RLS verified by tests")
    .action((brief: string, opts: { provider: string; apply?: boolean; verifyRls?: boolean; rlsTable: string; dryRun?: boolean }) => {
      // An empty/whitespace-only brief is a user error — reject it cleanly instead of fabricating a
      // placeholder schema (which silently invents a `records` table). acorn needs a real domain brief.
      if (brief.trim().length === 0) {
        process.stderr.write(
          "acorn schema: empty brief — give a one-line domain description, e.g.\n" +
            "  acorn schema \"a multi-tenant helpdesk: orgs have members; members file tickets\"\n",
        );
        process.exitCode = 2;
        return;
      }
      if (!PROBE_TABLE.test(opts.rlsTable)) {
        process.stderr.write(`acorn schema: --rls-table must be a plain table name such as public.tickets (got "${opts.rlsTable}").\n`);
        process.exitCode = 2;
        return;
      }
      const provider = (["supabase", "neon", "postgres"].includes(opts.provider) ? opts.provider : "supabase") as Provider;
      // --dry-run (or no --apply) runs the deterministic chain only and reports the apply step as deferred.
      const dryRun = opts.dryRun === true || !opts.apply;

      process.stdout.write(chalk.bold(`acorn schema (provider: ${provider}) — routing loop:\n`));
      const result = runSchemaFlow({ brief, provider, dryRun, databaseUrl: process.env.DATABASE_URL });

      process.stdout.write(`\n${chalk.bold("tenancy")}: ${chalk.cyan(result.tenancyModel)}\n`);

      const combinedSql = `-- acorn schema migration (generated)\n${result.migrationSql}\n\n-- acorn RLS policies\n${result.rlsSql}\n`;

      // --apply against a branch/dev DB → actually apply via the sandbox (E3) + verify RLS as the un-privileged
      // role. The combined migration + RLS SQL is applied to the ephemeral DB; prodGuard refuses a prod URL.
      let applyExit: number | null = null;
      if (opts.apply && !dryRun) {
        // Persist the generated SQL to migrations/ so `acorn rls lint migrations/` (the acceptance step) lints
        // exactly what was applied (generate → apply → lint the artifact). A numbered file (idempotent name).
        const migDir = join(process.cwd(), "migrations");
        try {
          mkdirSync(migDir, { recursive: true });
          // Never replace a different migration (or a hand edit of one): take the next free number instead.
          let num = 1;
          let migFile = "0001_acorn_schema.sql";
          while (existsSync(join(migDir, migFile)) && readFileSync(join(migDir, migFile), "utf8") !== combinedSql) {
            num += 1;
            migFile = `${String(num).padStart(4, "0")}_acorn_schema.sql`;
          }
          writeFileSync(join(migDir, migFile), combinedSql);
          process.stdout.write(chalk.dim(`  • wrote migrations/${migFile} (${result.migrationSql.split("\n").length} lines migration + RLS)\n`));
        } catch (err) {
          process.stderr.write(`  ! could not write migrations/: ${(err as Error).message}\n`);
        }
        const sandboxProvider = (provider === "postgres" ? "postgres" : provider) as SandboxProvider;
        const outcome = resolveSandbox(sandboxProvider);
        for (const n of outcome.notes) process.stdout.write(chalk.dim(`  • ${n}\n`));
        if (outcome.ready) {
          const dbUrl = process.env.DATABASE_URL as string;
          const migId = migrationId(combinedSql);
          // The ORM-style ledger (the SCENARIO #6 lesson): a tiny ledger table tracks applied migration ids so
          // a re-apply is a no-op ("no migrations to apply") instead of colliding. Idempotent by construction.
          // RLS-enable the ledger too (acorn's own bookkeeping — no policy = deny-all to anon/authenticated,
          // only service_role/postgres touches it; keeps `doctor` RLS-coverage honest at 100% for the schema).
          const ledgerSetup =
            `CREATE TABLE IF NOT EXISTS public.__acorn_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());\n` +
            `ALTER TABLE public.__acorn_migrations ENABLE ROW LEVEL SECURITY;`;
          applySql(dbUrl, ledgerSetup);
          const already = applySql(dbUrl, `SELECT 1 FROM public.__acorn_migrations WHERE id = '${migId}';`);
          const isApplied = already.ok && /\b1\b/.test(already.stdout) && /\(1 row\)/.test(already.stdout);

          if (isApplied) {
            // The idempotency assertion (PLAN §5 step 2 / G7): the second run is a clean no-op.
            process.stdout.write(chalk.green(`  ✓ no migrations to apply — ${migId} already in the ledger (idempotent re-run, 0 collisions).\n`));
            applyExit = 0;
          } else {
            // No authenticated probe here: a bare `SELECT 1` as authenticated proves nothing about isolation.
            // The RLS evidence is the anon probe below.
            // One transaction: an error partway must not leave tables behind without their RLS.
            const av = applyAndVerify(outcome, dbUrl, `BEGIN;\n${makeIdempotent(combinedSql)}\nCOMMIT;\n`);
            if (av.applied) {
              // Record the migration id in the ledger so the next --apply is a no-op.
              applySql(dbUrl, `INSERT INTO public.__acorn_migrations (id) VALUES ('${migId}') ON CONFLICT DO NOTHING;`);
              process.stdout.write(chalk.green(`  ✓ ${av.detail} (ledger id ${migId})\n`));
              applyExit = 0;
            } else {
              process.stdout.write(chalk.yellow(`  ! ${av.detail}\n`));
              applyExit = 2;
            }
          }
          // --verify-rls: read --rls-table as anon, on a fresh apply and on an idempotent re-run alike. A
          // denied read, or 0 rows with RLS on, passes; a row that anon sees or would see fails the run (exit 1);
          // a probe that cannot run exits 2.
          if (opts.verifyRls && applyExit === 0) {
            const verdict = anonProbeVerdict(
              opts.rlsTable,
              runRlsAsRole(dbUrl, "anon", anonProbeSql(opts.rlsTable)),
            );
            const paint = verdict.exitCode === 0 ? chalk.green : verdict.exitCode === 1 ? chalk.red : chalk.yellow;
            process.stdout.write(paint(`  ${verdict.exitCode === 0 ? "✓" : verdict.exitCode === 1 ? "✗" : "!"} ${verdict.line}\n`));
            applyExit = verdict.exitCode;
          }
        } else {
          process.stdout.write(chalk.yellow(`  ! apply deferred — ${outcome.guard.reason} (not a fake apply).\n`));
          applyExit = 2;
        }
      } else {
        process.stdout.write(
          chalk.dim(
            `\n(migration + RLS SQL generated; re-run with --apply against a branch/dev DB to apply + verify-RLS via the sandbox (E3), or run the acceptance CI job.)\n`,
          ),
        );
      }

      // Honest exit: a real apply → 0; --apply with no branch DB → 2 (deferred, not a clean apply); a failed
      // self-check → 1; --verify-rls with a table that is open to anon → 1, or with a probe that could not run → 2.
      // The dry-run/design-only path succeeds when the deterministic self-check passed.
      if (applyExit !== null) process.exitCode = applyExit;
      else if (opts.apply && !result.applied) process.exitCode = 2;
      else if (!result.selfCheckPassed) process.exitCode = 1;
    });
}
