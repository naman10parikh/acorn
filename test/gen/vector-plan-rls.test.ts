// test/gen/vector-plan-rls.test.ts — the vector plan must pass acorn's own RLS lint (house rule 1).

import { describe, it, expect } from "vitest";
import { planVector } from "../../src/gen/vector-plan.js";
import { lintRls } from "../../src/lint/rls.js";

describe("planVector — the emitted table is not open to anon", () => {
  it("enables row-level security, so the plan has no RLS lint error", () => {
    const plan = planVector({ dim: 1536, provider: "supabase", table: "chunks" });
    expect(plan.tableSql).toContain("ALTER TABLE public.chunks ENABLE ROW LEVEL SECURITY;");
    expect(lintRls(`${plan.tableSql}\n${plan.indexSql}`).failed).toBe(false);
  });
});
