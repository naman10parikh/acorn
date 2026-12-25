// test/cli/rls-lint-empty-dir.test.ts — `acorn rls lint <dir>` must not pass when it linted no file.

import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rlsCommand } from "../../src/commands/rls.js";

describe("acorn rls lint on a folder with no .sql file at its top level", () => {
  const exitCodeBefore = process.exitCode;
  let dir = "";

  afterEach(() => {
    process.exitCode = exitCodeBefore;
    vi.restoreAllMocks();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("exits 2, because nothing was checked", () => {
    dir = mkdtempSync(join(tmpdir(), "acorn-rls-lint-"));
    mkdirSync(join(dir, "20250101_init"));
    writeFileSync(join(dir, "20250101_init", "migration.sql"), "CREATE TABLE public.users (id uuid PRIMARY KEY);\n");
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);

    rlsCommand().parse(["lint", dir], { from: "user" });

    expect(process.exitCode).toBe(2);
    expect(stderr.mock.calls.map((c) => String(c[0])).join("")).toMatch(/no \.sql files/);
  });
});
