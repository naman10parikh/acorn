// test/psql-checked-address.test.ts: psql must go where the address that prodGuard checked says, so a variable that
// names another server or database must not reach it. A stand-in psql prints the PG variables it was given.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { applySql } from "../src/sandbox/provision.js";

describe("applySql sends psql to the checked address", () => {
  let dir: string;
  const run = () => applySql("postgresql://u@localhost:5432/app", "SELECT 1;");

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "acorn-psql-env-"));
    const psql = join(dir, "psql");
    writeFileSync(psql, '#!/bin/sh\n[ "$1" = "--version" ] && exit 0\ncat >/dev/null\nenv | grep "^PG"\nexit 0\n');
    chmodSync(psql, 0o755);
    vi.stubEnv("PATH", `${dir}${delimiter}${process.env.PATH ?? ""}`);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(["PGHOSTADDR", "PGSERVICE", "PGHOST", "PGPORT", "PGDATABASE"])("%s does not reach psql", (name) => {
    vi.stubEnv(name, "elsewhere");
    const res = run();
    expect(res.ok, res.stderr).toBe(true);
    expect(res.stdout).not.toContain(`${name}=`);
  });

  it("the password and the SSL mode still reach psql", () => {
    vi.stubEnv("PGPASSWORD", "from-the-environment");
    vi.stubEnv("PGSSLMODE", "require");
    const seen = run().stdout;
    expect(seen).toContain("PGPASSWORD=from-the-environment");
    expect(seen).toContain("PGSSLMODE=require");
  });
});
