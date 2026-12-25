// test/commands/schema-migration-file.test.ts: a second `acorn schema --apply` must not destroy the first migration file.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaCommand } from "../../src/commands/schema.js";

describe("acorn schema --apply keeps earlier migration files", () => {
  let dir: string;
  const savedUrl = process.env.DATABASE_URL;
  const savedExit = process.exitCode;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "acorn-migfile-"));
    delete process.env.DATABASE_URL;
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (savedUrl !== undefined) process.env.DATABASE_URL = savedUrl;
    process.exitCode = savedExit;
    rmSync(dir, { recursive: true, force: true });
  });

  const run = (brief: string) => schemaCommand().parse([brief, "--provider", "postgres", "--apply"], { from: "user" });

  it("writes a different brief to the next number, and reuses the file for the same brief", () => {
    run("orgs have members");
    const first = readFileSync(join(dir, "migrations", "0001_acorn_schema.sql"), "utf8");

    run("teams have projects");
    expect(readFileSync(join(dir, "migrations", "0001_acorn_schema.sql"), "utf8")).toBe(first);
    expect(readFileSync(join(dir, "migrations", "0002_acorn_schema.sql"), "utf8")).toContain("public.teams");

    run("orgs have members");
    expect(readdirSync(join(dir, "migrations")).sort()).toEqual(["0001_acorn_schema.sql", "0002_acorn_schema.sql"]);
  });
});
