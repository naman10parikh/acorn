// test/cli/verify-rls.test.ts — `acorn schema --verify-rls` fails the run when anon can read rows.
//
// The verdict is checked on canned psql results (always runs), and on a real anon probe of a table anon can
// read (DB-gated, like test/integration/rls.test.ts: it runs in the acceptance job and skips locally). The
// live leg works in its own schema and drops it, so it never touches the tables the acceptance job applies.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { anonProbeSql, anonProbeVerdict } from "../../src/commands/schema.js";
import { applySql, prodGuard, psqlAvailable, runRlsAsRole } from "../../src/sandbox/provision.js";

const BIN = join(process.cwd(), "dist", "index.js");
const ok = (stdout: string) => ({ ok: true, stdout, stderr: "", code: 0 });
/** What psql prints for `anonProbeSql`: the rows anon sees, whether RLS is on, the policies that let it read all, and all policies that let it in. */
const answer = (rows: number, rls: "t" | "f", open = 0, policies = open) =>
  ok(` n | rls | open | policies \n---+-----+------+----------\n ${rows} | ${rls}   |    ${open} |        ${policies}\n(1 row)\n\n`);
const failed = (stderr: string) => ({ ok: false, stdout: "", stderr, code: 3 });

describe("--verify-rls verdict on the anon probe (no DB)", () => {
  it("anon reading rows fails the run (exit 1) and names the table", () => {
    const v = anonProbeVerdict("public.tickets", answer(3, "f"));
    expect(v.exitCode).toBe(1);
    expect(v.line).toMatch(/public\.tickets/);
    expect(v.line).toMatch(/3 row/);
  });

  it("anon reading 0 rows passes when RLS is on (exit 0)", () => {
    const v = anonProbeVerdict("app.notes", answer(0, "t"));
    expect(v.exitCode).toBe(0);
    expect(v.line).toMatch(/verified on app\.notes/);
  });

  it("0 rows prove nothing on an empty table that has no RLS, or that a policy opens to anon (exit 1)", () => {
    const off = anonProbeVerdict("public.notes", answer(0, "f"));
    expect(off.exitCode).toBe(1);
    expect(off.line).toMatch(/FAILED on public\.notes: RLS is off/);
    const open = anonProbeVerdict("public.notes", answer(0, "t", 1));
    expect(open.exitCode).toBe(1);
    expect(open.line).toMatch(/USING \(true\)/);
  });

  it("a policy that may let anon in is not proven by an empty table (exit 2)", () => {
    const v = anonProbeVerdict("public.notes", answer(0, "t", 0, 1));
    expect(v.exitCode).toBe(2);
    expect(v.line).toMatch(/not verified/);
  });

  it("a probe that never became anon is not a pass (exit 2)", () => {
    const v = anonProbeVerdict("public.notes", failed('ERROR:  permission denied to set role "anon"'));
    expect(v.exitCode).toBe(2);
    expect(v.line).toMatch(/not verified/);
  });

  it("anon denied by a missing GRANT passes (exit 0)", () => {
    const v = anonProbeVerdict("public.tickets", failed("ERROR:  permission denied for table tickets"));
    expect(v.exitCode).toBe(0);
  });

  it("a probe that could not run is not a pass (exit 2)", () => {
    const v = anonProbeVerdict("public.nope", failed('ERROR:  relation "public.nope" does not exist'));
    expect(v.exitCode).toBe(2);
    expect(v.line).toMatch(/not verified/);
  });
});

describe("--rls-table (no DB)", () => {
  it("rejects a value that is not a plain table name, exit 2", () => {
    expect(existsSync(BIN), `built CLI missing at ${BIN} — run 'pnpm build' first`).toBe(true);
    const res = spawnSync(
      "node",
      [BIN, "schema", "orgs have members", "--apply", "--verify-rls", "--rls-table", "public.t; drop table x"],
      { encoding: "utf8" },
    );
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/--rls-table must be a plain table name/);
  });
});

const DB = process.env.DATABASE_URL;
const HAVE_DB = Boolean(DB) && psqlAvailable() && prodGuard(DB).allowed;

describe.skipIf(!HAVE_DB)("--verify-rls on a live table anon can read (DATABASE_URL present)", () => {
  const schema = "acorn_probe_" + Math.random().toString(36).slice(2, 8);
  const table = `${schema}.leaky`;

  beforeAll(() => {
    const res = applySql(
      DB!,
      `CREATE SCHEMA ${schema};
       CREATE TABLE ${table} (id int);
       INSERT INTO ${table} VALUES (1), (2);
       CREATE TABLE ${schema}.empty_open (id int);
       CREATE TABLE ${schema}.empty_policy (id int);
       ALTER TABLE ${schema}.empty_policy ENABLE ROW LEVEL SECURITY;
       CREATE POLICY everyone ON ${schema}.empty_policy USING (true);
       CREATE TABLE ${schema}.empty_closed (id int);
       ALTER TABLE ${schema}.empty_closed ENABLE ROW LEVEL SECURITY;
       CREATE POLICY own ON ${schema}.empty_closed TO authenticated USING (true);
       GRANT USAGE ON SCHEMA ${schema} TO anon;
       GRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO anon;`,
    );
    expect(res.ok, res.stderr).toBe(true);
  });

  afterAll(() => {
    applySql(DB!, `DROP SCHEMA IF EXISTS ${schema} CASCADE;`);
  });

  it("the real anon probe sees 2 rows, so the run fails (exit 1)", () => {
    const v = anonProbeVerdict(table, runRlsAsRole(DB!, "anon", anonProbeSql(table)));
    expect(v.exitCode).toBe(1);
    expect(v.line).toMatch(/2 row/);
  });

  it("the real anon probe tells an open empty table from a closed one", () => {
    const verdict = (name: string) => anonProbeVerdict(name, runRlsAsRole(DB!, "anon", anonProbeSql(`${schema}.${name}`))).exitCode;
    expect([verdict("empty_open"), verdict("empty_policy"), verdict("empty_closed")]).toEqual([1, 1, 0]);
  });
});
