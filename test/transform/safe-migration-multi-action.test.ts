// test/transform/safe-migration-multi-action.test.ts — one ALTER TABLE can carry several actions; each needs its
// own safe rewrite. Pure SQL text, no DB.

import { describe, it, expect } from "vitest";
import { safeMigration } from "../../src/transform/safe-migration.js";

describe("safeMigration — several actions in one ALTER TABLE", () => {
  it("checks the column that gets SET NOT NULL, not the first column named", () => {
    const { sql } = safeMigration(
      "ALTER TABLE public.orders ALTER COLUMN note SET DEFAULT '', ALTER COLUMN amount SET NOT NULL;",
    );
    expect(sql).toContain("CHECK (amount IS NOT NULL) NOT VALID;");
    expect(sql).not.toContain("note IS NOT NULL");
    expect(sql).toContain("ALTER TABLE public.orders ALTER COLUMN note SET DEFAULT '';");
  });

  it("makes every constraint NOT VALID and leaves the other actions alone", () => {
    const { sql } = safeMigration(
      "ALTER TABLE public.orders\n  ADD CONSTRAINT a CHECK (x > 0), -- first, of two\n  ADD CONSTRAINT b CHECK (y IN (1, 2)), ADD COLUMN c int;",
    );
    expect(sql).toContain("CHECK (x > 0) NOT VALID;");
    expect(sql).toContain("CHECK (y IN (1, 2)) NOT VALID;");
    expect(sql).toContain("VALIDATE CONSTRAINT a;");
    expect(sql).toContain("VALIDATE CONSTRAINT b;");
    expect(sql).toContain("ALTER TABLE public.orders ADD COLUMN c int;");
  });

  it("does not lose NOT VALID inside a closing line comment", () => {
    const { sql } = safeMigration("ALTER TABLE t ADD CONSTRAINT a CHECK (x > 0) -- keep positive");
    expect(sql).toMatch(/-- keep positive\n NOT VALID;/);
  });
});
