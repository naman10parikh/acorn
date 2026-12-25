// test/commands/schema-apply-atomic.test.ts: the generated migration and its RLS must reach psql as one transaction.
// A stand-in `psql` on PATH records what acorn sends, so no database is needed.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { schemaCommand } from "../../src/commands/schema.js";

describe("acorn schema --apply is all or nothing", () => {
  let dir: string;
  const saved = { url: process.env.DATABASE_URL, path: process.env.PATH, exit: process.exitCode };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "acorn-atomic-"));
    const psql = join(dir, "psql");
    writeFileSync(
      psql,
      `#!/bin/sh\nif [ "$1" = "--version" ]; then exit 0; fi\n{ cat; echo; echo "=== end of script ==="; } >> "${join(dir, "sent.log")}"\n`,
    );
    chmodSync(psql, 0o755);
    process.env.PATH = `${dir}${delimiter}${saved.path ?? ""}`;
    process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/postgres";
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.env.PATH = saved.path;
    if (saved.url === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved.url;
    process.exitCode = saved.exit;
    rmSync(dir, { recursive: true, force: true });
  });

  it("wraps the tables and their RLS in one BEGIN and COMMIT", () => {
    schemaCommand().parse(["orgs have members", "--provider", "postgres", "--apply"], { from: "user" });
    const scripts = readFileSync(join(dir, "sent.log"), "utf8").split("=== end of script ===");
    const migration = scripts.find((s) => s.includes("public.members"))?.trim() ?? "";
    expect(migration).toContain("ENABLE ROW LEVEL SECURITY");
    expect(migration.startsWith("BEGIN;")).toBe(true);
    expect(migration.endsWith("COMMIT;")).toBe(true);
  });
});
