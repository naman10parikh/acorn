// test/transform/safe-migration-short-forms.test.ts — Postgres makes COLUMN and the constraint name optional; the
// short forms take the same locks and need the same rewrite. Pure SQL text, no DB.

import { describe, it, expect } from "vitest";
import { safeMigration } from "../../src/transform/safe-migration.js";

describe("safeMigration — short forms of the locking statements", () => {
  it("rewrites SET NOT NULL without the word COLUMN", () => {
    const { sql } = safeMigration("ALTER TABLE public.users ALTER email SET NOT NULL;");
    expect(sql).toContain("CHECK (email IS NOT NULL) NOT VALID;");
    expect(sql).toContain("VALIDATE CONSTRAINT users_email_not_null;");
  });

  it("adds NOT VALID to a CHECK that has no name", () => {
    const { sql } = safeMigration("ALTER TABLE public.orders ADD CHECK (amount > 0);");
    expect(sql).toContain("ADD CHECK (amount > 0) NOT VALID;");
  });

  it("replaces a type change without the word COLUMN", () => {
    const { sql } = safeMigration("ALTER TABLE public.orders ALTER amount TYPE bigint;");
    expect(sql).toContain("-- original (do NOT ship as-is): ALTER TABLE public.orders ALTER amount TYPE bigint;");
    expect(sql).not.toMatch(/^ALTER TABLE/m);
  });

  it("still leaves a column or a table named type alone", () => {
    const column = "ALTER TABLE public.orders ALTER COLUMN type SET DEFAULT 'x';";
    expect(safeMigration(column).sql.split("\n")).toContain(column);
    const table = "ALTER TABLE type ADD COLUMN a int;";
    expect(safeMigration(table).sql.split("\n")).toContain(table);
  });
});
