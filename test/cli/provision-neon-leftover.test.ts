// test/cli/provision-neon-leftover.test.ts: when acorn creates a Neon branch it names it and says that the user
// must delete it. A stand-in `neonctl` answers, so this needs no Neon account and no network.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const BIN = join(process.cwd(), "dist", "index.js");
let dir: string;

function provision(reply: object): { code: number | null; stderr: string } {
  writeFileSync(join(dir, "reply.json"), JSON.stringify(reply));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: dir + delimiter + (process.env.PATH ?? ""),
    NEON_API_KEY: "not-a-real-key",
    ACORN_DEV_DB: "",
  };
  delete env.DATABASE_URL;
  const res = spawnSync(process.execPath, [BIN, "provision", "--provider", "neon"], { encoding: "utf8", cwd: dir, env });
  return { code: res.status, stderr: res.stderr };
}

describe("acorn provision --provider neon tells the truth about the branch it created", () => {
  beforeAll(() => {
    expect(existsSync(BIN), `built CLI missing at ${BIN}: run 'pnpm build' first`).toBe(true);
    dir = mkdtempSync(join(tmpdir(), "acorn-neon-"));
    writeFileSync(join(dir, "neonctl"), '#!/bin/sh\ncat "$(dirname "$0")/reply.json"\n', { mode: 0o755 });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("names the branch and how to delete it, and does not claim that none was created", () => {
    const out = provision({
      branch: { id: "br-quiet-sun-123456" },
      connection_uris: [{ connection_uri: "postgresql://owner:hunter2@ep-cool-bird-123456.us-east-2.aws.neon.tech/neondb" }],
    });
    expect(out.stderr).toContain("neonctl branches delete br-quiet-sun-123456");
    expect(out.stderr).not.toMatch(/will be destroyed/);
    expect(out.stderr).not.toMatch(/no branch provisioned/);
    expect(out.stderr).not.toContain("hunter2"); // the password is never printed
    expect(out.code).toBe(2); // still refused: the address has no branch marker
  });

  it("does the same when neonctl returns no address for the branch", () => {
    const out = provision({ branch: { id: "br-quiet-sun-123456" } });
    expect(out.stderr).toContain("neonctl branches delete br-quiet-sun-123456");
    expect(out.stderr).not.toMatch(/no branch provisioned/);
    expect(out.code).toBe(2);
  });
});
