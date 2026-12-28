// test/prod-names.test.ts: prodGuard and the drizzle-kit push hook must give one answer for one database name.
// Every address here is local, so the name is the only reason to refuse it.

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { prodGuard } from "../src/sandbox/provision.js";

const HOOK = fileURLToPath(new URL("../hooks/block-prod-push.sh", import.meta.url));
const address = (name: string): string => `postgresql://u:pw@localhost:5432/${name}`;

/** The hook's answer to a push at this address: exit 2 blocks it, exit 0 lets it run. */
function hookExit(name: string): number | null {
  const res = spawnSync("bash", [HOOK], {
    input: JSON.stringify({ tool_input: { command: "npx drizzle-kit push" } }),
    env: { PATH: process.env.PATH, LANG: "en_US.UTF-8", DATABASE_URL: address(name) },
    encoding: "utf8",
  });
  return res.status;
}

const PRODUCTION = [
  "prod1", "myprod", "MyProd2", "proddb", "app%2Dprod", "%70rod",
  "app_prd", "prd1", "myprd", "app%2Dprd",
  "production", "myproduction", "productiondb",
  "caf%E9_prod", "a\\c_prod", // half a character and a backslash must not end the shell's reading early
];
// Words that only look like it, and two names that say the database is not production.
const NOT_PRODUCTION = [
  "product", "products1", "app%2Dproduct", "produce", "producer", "productivity", "prodigy",
  "reproduce", "reproducible", "reproduction", "nonprod", "app%2Dpreprod2",
];

describe("one list of names, one answer from prodGuard and from the push hook", () => {
  it.each(PRODUCTION)("prodGuard REFUSES %s, even with the dev override", (name) => {
    const r = prodGuard(address(name), { devOverride: true });
    expect(r.allowed).toBe(false);
    expect(r.reason).toMatch(/production marker/i);
  });

  it.each(PRODUCTION)("the push hook BLOCKS %s", (name) => {
    expect(hookExit(name)).toBe(2);
  });

  it.each(NOT_PRODUCTION)("prodGuard ALLOWS %s", (name) => {
    expect(prodGuard(address(name), { devOverride: false }).allowed).toBe(true);
  });

  it.each(NOT_PRODUCTION)("the push hook ALLOWS %s", (name) => {
    expect(hookExit(name)).toBe(0);
  });
});
