// test/verify-rls-any-table.test.ts: `acorn schema --apply --verify-rls` may say "RLS verified" only when a row that someone
// adds later stays hidden from anon. Tried on 1000 generated tables, through the command itself. A stand-in for psql answers
// what the probe asks, as Postgres would for that table. The seed is fixed, so a failure repeats and prints its table.

import { it, expect, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaCommand } from "../src/commands/schema.js";

const table = vi.hoisted(() => ({ now: { anonMayRead: true, rls: false, rows: 0, openTo: [] as string[], guardedTo: [] as string[] } }));

// No line in the run log for each of them.
vi.mock("node:fs", async (original) => ({ ...(await original<typeof import("node:fs")>()), appendFileSync: () => undefined }));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawnSync: (_psql: string, _args: string[], opts: { input?: string }) => {
    const sql = opts.input ?? "";
    if (!sql.includes("SET LOCAL ROLE anon")) return { status: 0, stdout: "", stderr: "" };
    const { anonMayRead, rls, rows, openTo, guardedTo } = table.now;
    if (!anonMayRead) return { status: 3, stdout: "", stderr: "ERROR:  permission denied for table notes\n" };
    const forAnon = (roles: string[]): number => roles.filter((role) => role === "anon" || role === "public").length;
    const open = forAnon(openTo);
    const cells: (string | number)[] = [!rls || open > 0 ? rows : 0];
    if (sql.includes("row_security_active(")) cells.push(rls ? "t" : "f");
    if (sql.includes("pg_policy")) cells.push(open);
    if (sql.includes("AS policies")) cells.push(open + forAnon(guardedTo)); // guarded: a policy with a condition, which 0 rows do not test
    return { status: 0, stdout: `---\n ${cells.join(" | ")}\n(1 row)\n\n`, stderr: "" };
  },
}));

it("--verify-rls says verified for every table that hides its next row from anon, and for no other", () => {
  let seed = 20261228;
  const int = (n: number): number => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((seed / 0x80000000) * n);
  };
  const dir = mkdtempSync(join(tmpdir(), "acorn-verify-"));
  const savedExit = process.exitCode;
  let out = "";
  vi.stubEnv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/postgres");
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => Boolean((out += String(chunk))));
  const wrong: string[] = [];
  try {
    for (let i = 0; i < 1000; i++) {
      const roles = ["anon", "public", "authenticated", "service_role"];
      const [openTo, guardedTo] = [roles.filter(() => int(4) === 0), roles.filter(() => int(4) === 0)];
      table.now = { anonMayRead: int(5) > 0, rls: int(2) === 1, rows: [0, 0, 1, 7, 12345][int(5)], openTo, guardedTo };
      const hidden = !table.now.anonMayRead || (table.now.rls && ![...openTo, ...guardedTo].some((role) => role === "anon" || role === "public"));
      out = "";
      schemaCommand().parse(["orgs have notes", "--provider", "postgres", "--apply", "--verify-rls", "--rls-table", "public.notes"], { from: "user" });
      const verified = out.includes("RLS verified on public.notes") && process.exitCode === 0;
      if (verified !== hidden) wrong.push(`verified: ${verified}, for ${JSON.stringify(table.now)}`);
    }
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = savedExit;
    rmSync(dir, { recursive: true, force: true });
  }
  expect(wrong.slice(0, 5)).toEqual([]);
});
