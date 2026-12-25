// test/cockpit/ask-rls-lint-length.test.ts — the cockpit must not give a verdict on cut-off SQL.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../../cockpit/server.mjs", import.meta.url));
let child: ChildProcess;
let base: string;

function freePort(): Promise<number> {
  return new Promise((done) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => done(port));
    });
  });
}

beforeAll(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [SERVER], { env: { ...process.env, ACORN_WEB_PORT: String(port) } });
  await new Promise<void>((ready, fail) => {
    child.stdout!.once("data", () => ready());
    child.once("exit", () => fail(new Error("cockpit did not start")));
  });
});
afterAll(() => {
  child.kill();
});

describe("cockpit /api/ask rls-lint", () => {
  it("refuses SQL it would have to cut, instead of reporting it clean", async () => {
    const sql = "-- filler\n".repeat(900) + "create table public.leaky (id uuid primary key);";
    const res = await fetch(`${base}/api/ask`, { method: "POST", body: JSON.stringify({ mode: "rls-lint", input: sql }) });
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toMatch(/8000/);
  }, 30000);
});
