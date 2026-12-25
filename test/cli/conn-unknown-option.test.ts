// test/cli/conn-unknown-option.test.ts — `acorn conn gen` must refuse a provider or runtime it does not know,
// not print Supabase strings for it. Spawns the built CLI: run `pnpm build` first.

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const BIN = join(process.cwd(), "dist", "index.js");
const conn = (args: string[]) => spawnSync(process.execPath, [BIN, "conn", "gen", "--json", ...args], { encoding: "utf8" });

describe("conn gen with an unknown option value", () => {
  it.each([
    ["--provider", "Neon"],
    ["--provider", "postgres"],
    ["--runtime", "Serverful"],
  ])("%s %s exits 2 and prints no connection string", (flag, value) => {
    const out = conn([flag, value]);
    expect(out.status).toBe(2);
    expect(out.stdout).toBe("");
    expect(out.stderr).toContain(value);
  });

  it("the known values still work", () => {
    const neon = conn(["--provider", "neon", "--runtime", "serverful"]);
    expect(neon.status).toBe(0);
    expect(neon.stdout).toContain("neon.tech");
    expect(conn([]).stdout).toContain("supabase.com:6543");
  });
});
