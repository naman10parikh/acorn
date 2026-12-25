// test/cli/doctor-not-reached.test.ts — `acorn doctor` must say why it has no live values. A refused address is
// not "unreachable", and a database nobody reached is not "missing pgvector". A stand-in psql replaces the
// database, so this needs no Postgres. Spawns the built CLI: run `pnpm build` first.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const BIN = join(process.cwd(), "dist", "index.js");
let bin: string;

function doctor(url: string, args: string[] = []): { code: number | null; stdout: string } {
  const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`, DATABASE_URL: url };
  const res = spawnSync(process.execPath, [BIN, "doctor", ...args], { encoding: "utf8", env });
  return { code: res.status, stdout: res.stdout ?? "" };
}

beforeAll(() => {
  bin = mkdtempSync(join(tmpdir(), "acorn-doctor-"));
  const psql = join(bin, "psql");
  // Present on PATH, but every connection fails, like a closed port.
  writeFileSync(psql, '#!/bin/sh\n[ "$1" = "--version" ] && exit 0\ncat >/dev/null\nexit 2\n');
  chmodSync(psql, 0o755);
});
afterAll(() => rmSync(bin, { recursive: true, force: true }));

describe("doctor on a database it did not reach", () => {
  it("a production marker is reported as refused, not as unreachable", () => {
    const out = doctor("postgresql://u:pw@db.example.com:5432/app_prod", ["--json"]);
    expect(out.code).toBe(0);
    const report = JSON.parse(out.stdout) as { probed: boolean; pg_major: number | null; notes: string[] };
    const notes = report.notes.join(" ");
    expect(report.probed).toBe(false);
    expect(report.pg_major).toBeNull();
    expect(notes).toMatch(/production marker/);
    expect(notes).not.toMatch(/unreachable|read-only-probed/);
  });

  it("an unreachable database is not reported as missing pgvector", () => {
    const out = doctor("postgresql://u:pw@127.0.0.1:1/db");
    expect(out.stdout).toMatch(/unreachable/);
    expect(out.stdout).not.toMatch(/not installed/);
  });
});
