// test/contract/mcp-backup-plan-postgres.test.ts: plain Postgres has no automatic daily backup and no Supabase
// add-on, so acorn_backup_plan must not promise either.

import { describe, it, expect } from "vitest";
import { TOOL_BY_NAME } from "../../src/mcp/tools.js";

const plan = (provider: string): { rpo: string; rto: string } =>
  TOOL_BY_NAME.get("acorn_backup_plan")!.handler({ provider }) as { rpo: string; rto: string };

describe("acorn_backup_plan", () => {
  it("postgres: promises no daily backup and no Supabase add-on", () => {
    const p = plan("postgres");
    expect(p.rpo + p.rto).not.toMatch(/Supabase|daily backup|add-on/i);
    expect(p.rpo).toMatch(/makes none by itself/);
    expect(p.rto).toMatch(/WAL/);
  });

  it("supabase and neon keep their own answers", () => {
    expect(plan("supabase").rpo).toMatch(/Supabase PITR add-on/);
    expect(plan("neon").rpo).toMatch(/branch at timestamp/);
  });
});
