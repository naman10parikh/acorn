// src/commands/rls.ts — the `acorn rls` command group: lint · gen · test.
//
// lint  → deterministic RLS lint (P1-P9) over a .sql file or dir; exit non-zero on a violation. (B3)
// gen   → emit the gated 2-policy block for a tenant table (Clerk ::text cast on --auth clerk). (B3)
// test  → run a policy as the UN-PRIVILEGED role against an ephemeral DB — the flagship rule. (E3 owns
//         the live-DB harness; the shell here states the contract + delegates / reports the precondition.)

import { Command } from "commander";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { lintRls } from "../lint/rls.js";
import { genRlsPolicy, type AuthMode } from "../gen/rls-policy.js";
import { toResult, type Violation } from "../lint/types.js";
import { renderLint, emitSql } from "../cli/render.js";

export function rlsCommand(): Command {
  const rls = new Command("rls").description("row-level security: lint policies, generate the gated block, test as the un-privileged role");

  rls
    .command("lint")
    .argument("<path>", "a .sql file or a directory of .sql files")
    .option("--json", "emit JSON for agent consumption")
    .description("flag every public.* table without RLS; unwrapped auth.uid(); missing WITH CHECK; recursion risk; missing predicate index (P1-P9)")
    .action((path: string, opts: { json?: boolean }) => {
      const files = collectSql(path);
      if (files.length === 0) {
        // Nothing was linted, so never report a pass.
        process.stderr.write(`acorn rls lint: no .sql files directly in ${path} (subfolders are not searched)\n`);
        process.exitCode = 2;
        return;
      }
      const all: Violation[] = [];
      const sqls = files.map((f) => readFileSync(f, "utf8"));
      sqls.forEach((sql, i) => {
        for (const v of lintRls(sql).violations) {
          // One migration may create a table and another turn RLS on: P1 holds only when no file enables it.
          // A file that drops the table or turns RLS off undoes an earlier file, so only later files count then.
          if (v.rule === "P1") {
            const keeps = endsWithRls(sql, v.table, true);
            if (sqls.some((other, j) => (j > i || keeps) && endsWithRls(other, v.table, false))) continue;
          }
          all.push(v);
        }
      });
      const code = renderLint(toResult(all), { json: opts.json, label: `rls lint (${files.length} file${files.length === 1 ? "" : "s"})` });
      process.exitCode = code;
    });

  rls
    .command("gen")
    .argument("<table>", "the tenant table (e.g. tickets)")
    .requiredOption("--tenant-col <col>", "the tenant-scoping column (e.g. org_id, user_id)")
    .option("--auth <mode>", "clerk | supabase-jwt", "supabase-jwt")
    .description("emit the gated 2-policy block (service_role gate + per-tenant (select auth.uid()), USING+WITH CHECK, Clerk ::text cast)")
    .action((table: string, opts: { tenantCol: string; auth: string }) => {
      const auth = (opts.auth === "clerk" ? "clerk" : "supabase-jwt") as AuthMode;
      emitSql(genRlsPolicy({ table, tenantCol: opts.tenantCol, auth }));
    });

  rls
    .command("test")
    .argument("<file>", "the .sql policy file to test")
    .option("--as <role>", "anon | authenticated", "authenticated")
    .description("run the policy as the UN-PRIVILEGED role against an ephemeral DB; assert isolation. NEVER the SQL Editor.")
    .action((file: string, opts: { as: string }) => {
      // The live ephemeral-DB harness is the sandbox component (E3). The shell states the flagship contract
      // and the precondition so a caller (or CI) knows exactly what 'green' requires.
      process.stderr.write(
        `acorn rls test — runs ${file} as role '${opts.as}' (NEVER the Supabase SQL Editor — it runs as postgres and bypasses ALL RLS).\n` +
          `Requires an ephemeral Postgres (the sandbox component): start one with\n` +
          `  docker run -d -e POSTGRES_PASSWORD=postgres -p 5432:5432 supabase/postgres:15.8.1.135\n` +
          `then the integration test (test/integration/rls.test.ts) asserts: user A reads only A's rows; an anon SELECT returns 0; a foreign-tenant INSERT is rejected by WITH CHECK.\n`,
      );
      // Not wired yet (E3): nothing was tested, so never exit 0, with or without a DATABASE_URL.
      process.exitCode = 2;
    });

  return rls;
}

/** Is RLS on for `table` after this SQL, given whether it was on before? Asks the P1 rule, so both read the SQL alike. */
function endsWithRls(sql: string, table: string, before: boolean): boolean {
  const name = `public."${table.replace(/"/g, '""')}"`;
  const create = `CREATE TABLE ${name} (id int);`; // again at the end: a table that this SQL dropped comes back without RLS
  const start = before ? `${create}ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;` : create;
  return !lintRls(`${start}\n${sql}\n;${create}`).violations.some((v) => v.rule === "P1" && v.table === table);
}

/** Gather .sql files from a path that may be a single file or a directory. */
function collectSql(path: string): string[] {
  let st;
  try {
    st = statSync(path);
  } catch {
    process.stderr.write(`acorn rls lint: path not found: ${path}\n`);
    process.exit(2);
  }
  if (st.isFile()) return [path];
  const out: string[] = [];
  for (const entry of readdirSync(path)) {
    if (entry.endsWith(".sql")) out.push(join(path, entry));
  }
  return out.sort();
}
