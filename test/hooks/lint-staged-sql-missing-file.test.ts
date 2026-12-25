// test/hooks/lint-staged-sql-missing-file.test.ts: a file that is not there was not linted, so never exit 0.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../../hooks/lint-staged-sql.sh", import.meta.url));

describe("lint-staged-sql: files given by name", () => {
  let repo: string;
  const runHook = (...files: string[]) =>
    spawnSync("bash", [join(repo, "hooks", "lint-staged-sql.sh"), ...files], { encoding: "utf8" });

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "acorn-missing-"));
    for (const d of ["hooks", "dist"]) mkdirSync(join(repo, d));
    copyFileSync(HOOK, join(repo, "hooks", "lint-staged-sql.sh"));
    writeFileSync(join(repo, "dist", "index.js"), "process.exit(0);\n"); // a CLI that finds nothing wrong
    writeFileSync(join(repo, "ok.sql"), "-- clean\n");
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it("fails and names the file when it does not exist", () => {
    const res = runHook(join(repo, "ok.sql"), join(repo, "typo.sql"));
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("typo.sql");
  });

  it("still passes a clean file that exists", () => {
    expect(runHook(join(repo, "ok.sql")).status).toBe(0);
  });
});
