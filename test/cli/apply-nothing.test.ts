// test/cli/apply-nothing.test.ts — `acorn migration apply --branch` must never report an apply when there was
// no SQL to run. A stand-in psql that always succeeds replaces the database, so this needs no Postgres.
// Spawns the built CLI: run `pnpm build` first.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const BIN = join(process.cwd(), "dist", "index.js");
let dir: string;

function apply(args: string[]): { code: number | null; stderr: string } {
  const env = {
    ...process.env,
    PATH: `${join(dir, "bin")}${delimiter}${process.env.PATH ?? ""}`,
    DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/postgres",
  };
  const res = spawnSync(process.execPath, [BIN, "migration", "apply", "--branch", ...args], { encoding: "utf8", env, cwd: dir });
  return { code: res.status, stderr: res.stderr ?? "" };
}

const lastRun = (): { status: string } =>
  JSON.parse(readFileSync(join(dir, "logs", "runs.jsonl"), "utf8").trim().split("\n").at(-1) as string) as { status: string };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "acorn-apply-"));
  mkdirSync(join(dir, "bin"));
  const psql = join(dir, "bin", "psql");
  writeFileSync(psql, '#!/bin/sh\n[ "$1" = "--version" ] && exit 0\ncat >/dev/null\nexit 0\n');
  chmodSync(psql, 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("migration apply --branch with nothing to apply", () => {
  it("no file: exits 2, claims no apply and logs it as deferred", () => {
    const out = apply([]);
    expect(out.code).toBe(2);
    expect(out.stderr).toMatch(/no migration file given/);
    expect(out.stderr).not.toMatch(/migrations applied/);
    expect(lastRun().status).toBe("deferred");
  });

  it("a file with only comments: exits 2 and claims no apply", () => {
    const f = join(dir, "empty.sql");
    writeFileSync(f, "-- todo: write this migration\n");
    const out = apply([f]);
    expect(out.code).toBe(2);
    expect(out.stderr).toMatch(/no SQL statement/);
    expect(out.stderr).not.toMatch(/migrations applied/);
  });

  it("a file with a statement is still applied, exit 0", () => {
    const f = join(dir, "real.sql");
    writeFileSync(f, "CREATE TABLE public.t (id int);\n");
    const out = apply([f]);
    expect(out.code).toBe(0);
    expect(out.stderr).toMatch(/migrations applied/);
    expect(lastRun().status).toBe("ok");
  });
});
