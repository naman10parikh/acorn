// test/contract/mcp-unreadable-sql-path.test.ts: a path the MCP server cannot read is an error, never a clean
// lint. The path text used to be linted as if it were SQL, which always passed.

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { TOOL_BY_NAME } from "../../src/mcp/tools.js";

const call = (name: string, sql: string): unknown => TOOL_BY_NAME.get(name)!.handler({ sql });
const failed = (name: string, sql: string): boolean => (call(name, sql) as { failed: boolean }).failed;

const UNREADABLE = [
  "supabase/migrations/0042_no_such_file.sql", // missing file
  "/no/such/dir/0042.sql", // outside the package
  "no/such/migrations", // missing folder
  "no_such_folder",
  ".", // a folder with no .sql file in it
  "package.json", // exists in the package, but is not .sql
  "/Users/ann/My Project/migrations/0001_init.sql", // a space
  "/Users/ann/My Project/migrations",
  "C:\\Users\\Ann Lee\\migrations",
  "/Users/josé/app/migrations", // another alphabet
  "My Project/migrations", // a space, and nothing in front that only a path has
  "Ann's Project (old)/migrations",
  "db migrations",
  "Create App/supabase/migrations", // begins with a word that can begin a statement
];

describe("MCP sql argument: a path that cannot be read", () => {
  for (const name of ["acorn_rls_lint", "acorn_migration_lint", "acorn_migration_safe"]) {
    it(`${name} refuses it instead of reporting a result`, () => {
      for (const path of UNREADABLE) {
        expect(() => call(name, path), path).toThrow(/nothing was checked/);
      }
    });
  }

  it("still reads a .sql file and a folder inside the package", () => {
    expect(failed("acorn_rls_lint", "test/fixtures/no-rls.sql")).toBe(true);
    expect(failed("acorn_rls_lint", "test/fixtures")).toBe(true);
  });

  it("reads each file of a folder to its end, also when its last statement has no semicolon", () => {
    const dir = mkdtempSync(join("test", "fixtures", "my folder "));
    try {
      writeFileSync(join(dir, "1.sql"), "CREATE TABLE a (id int)");
      writeFileSync(join(dir, "2.sql"), "CREATE TABLE b (id int)");
      const { violations } = call("acorn_rls_lint", relative(".", dir)) as { violations: { table: string }[] };
      expect(violations.map((v) => v.table)).toEqual(["a", "b"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a folder as the command does: 2 before 10, and a file that undoes another one drops nothing", () => {
    const dir = mkdtempSync(join("test", "fixtures", "undo-"));
    const open = (files: Record<string, string>): string[] => {
      for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
      const { violations } = call("acorn_rls_lint", relative(".", dir)) as { violations: { table: string }[] };
      for (const name of Object.keys(files)) rmSync(join(dir, name));
      return violations.map((v) => v.table);
    };
    try {
      expect(open({ "001_t.sql": "CREATE TABLE t (id int);", "001_t_down.sql": "DROP TABLE t;" })).toEqual(["t"]);
      expect(open({ "2_t.sql": "DROP TABLE IF EXISTS t;", "10_t.sql": "CREATE TABLE t (id int);" })).toEqual(["t"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("still lints inline SQL", () => {
    expect(failed("acorn_rls_lint", "create table public.t (id uuid);")).toBe(true);
    expect(failed("acorn_rls_lint", "select 1")).toBe(false);
    expect(failed("acorn_migration_lint", "BEGIN;")).toBe(false);
    expect(failed("acorn_rls_lint", "CREATE TABLE t (path text DEFAULT 'a/b')")).toBe(true);
    expect(failed("acorn_migration_lint", "ALTER TABLE users ALTER COLUMN email SET NOT NULL")).toBe(true);
    expect(failed("acorn_migration_lint", "ALTER TABLE users ALTER COLUMN email SET NOT NULL -- see docs/users")).toBe(true);
    expect(failed("acorn_rls_lint", "select paid/total from orders")).toBe(false);
    expect(failed("acorn_rls_lint", "-- a/b\ncreate table public.t (id uuid);")).toBe(true);
    expect(failed("acorn_rls_lint", "/* see docs/rls */ create table public.t (id uuid);")).toBe(true);
    expect(failed("acorn_rls_lint", "\\set ON_ERROR_STOP on\ncreate table public.t (id uuid);")).toBe(true);
  });
});
