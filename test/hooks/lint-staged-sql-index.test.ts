// test/hooks/lint-staged-sql-index.test.ts — the hook must lint what is staged, not what is on disk.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../../hooks/lint-staged-sql.sh", import.meta.url));

// Stands in for the built CLI: `node dist/index.js migration lint <file>` fails on the word UNSAFE.
const STUB = `process.exit(require("fs").readFileSync(process.argv[4], "utf8").includes("UNSAFE") ? 1 : 0);\n`;

describe("lint-staged-sql — staged content", () => {
  let repo: string;
  const sqlFile = () => join(repo, "migrations", "1.sql");
  const stage = (sql: string) => {
    writeFileSync(sqlFile(), sql);
    execFileSync("git", ["-C", repo, "add", "migrations/1.sql"]);
  };
  const runHook = () => spawnSync("bash", [join(repo, "hooks", "lint-staged-sql.sh")], { encoding: "utf8" }).status;

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "acorn-staged-"));
    for (const d of ["hooks", "dist", "migrations"]) mkdirSync(join(repo, d));
    copyFileSync(HOOK, join(repo, "hooks", "lint-staged-sql.sh"));
    writeFileSync(join(repo, "dist", "index.js"), STUB);
    execFileSync("git", ["init", "-q", repo]);
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it("fails when the staged version is unsafe and only the working copy was fixed", () => {
    stage("-- UNSAFE\n");
    writeFileSync(sqlFile(), "-- fixed\n");
    expect(runHook()).toBe(1);
  });

  it("fails when the unsafe staged file is gone from disk", () => {
    stage("-- UNSAFE\n");
    rmSync(sqlFile());
    expect(runHook()).toBe(1);
  });

  it("passes when the staged version is clean", () => {
    stage("-- clean\n");
    expect(runHook()).toBe(0);
  });
});
