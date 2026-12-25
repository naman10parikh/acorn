// test/cli/schema-no-apply.test.ts — without --apply, `acorn schema` must not report the apply step as done.

import { describe, it, expect, vi, afterEach } from "vitest";
import { schemaCommand } from "../../src/commands/schema.js";

describe("acorn schema without --apply, with DATABASE_URL set", () => {
  const exitCodeBefore = process.exitCode;

  afterEach(() => {
    process.exitCode = exitCodeBefore;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("reports the apply step as deferred", () => {
    vi.stubEnv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/postgres");
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);

    schemaCommand().parse(["orgs have members"], { from: "user" });

    const out = stdout.mock.calls.map((c) => String(c[0])).join("");
    expect(out).not.toContain("applying to the configured");
    expect(out).toMatch(/→ apply to branch\n\s+deferred/);
  });
});
