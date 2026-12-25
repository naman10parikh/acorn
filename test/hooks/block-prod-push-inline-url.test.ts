// test/hooks/block-prod-push-inline-url.test.ts — a target written in the command must pass the guard too.

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../../hooks/block-prod-push.sh", import.meta.url));
const LOCAL = "postgres://localhost:5432/dev";

function run(command: string): number | null {
  const res = spawnSync("bash", [HOOK], {
    input: JSON.stringify({ tool_input: { command } }),
    env: { PATH: process.env.PATH, DATABASE_URL: LOCAL },
    encoding: "utf8",
  });
  return res.status;
}

describe("block-prod-push — inline targets", () => {
  it("BLOCKS a prod DATABASE_URL set in the command, even when the environment is local", () => {
    expect(run("DATABASE_URL=postgres://u:pw@db.acme-prod.com/app npx drizzle-kit push")).toBe(2);
  });

  it("BLOCKS a prod --url flag, even when the environment is local", () => {
    expect(run("npx drizzle-kit push --dialect postgresql --url postgres://u:pw@db.acme-prod.com/app")).toBe(2);
  });

  it("still ALLOWS a local push, with or without an inline local address", () => {
    expect(run("npx drizzle-kit push")).toBe(0);
    expect(run(`DATABASE_URL="${LOCAL}" npx drizzle-kit push`)).toBe(0);
  });
});
