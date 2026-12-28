// test/contract/mcp-unreadable-sql-path.test.ts: a path the MCP server cannot read is an error, never a clean
// lint. The path text used to be linted as if it were SQL, which always passed.

import { describe, it, expect } from "vitest";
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

  it("still lints inline SQL", () => {
    expect(failed("acorn_rls_lint", "create table public.t (id uuid);")).toBe(true);
    expect(failed("acorn_rls_lint", "select 1")).toBe(false);
    expect(failed("acorn_migration_lint", "BEGIN;")).toBe(false);
  });
});
