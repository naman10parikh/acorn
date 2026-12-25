// test/safe-migration-type-column.test.ts: a column named `type` must not be taken for a type change.

import { describe, it, expect } from "vitest";
import { safeMigration } from "../src/transform/safe-migration.js";

const lines = (sql: string): string[] => safeMigration(sql).sql.split("\n");

describe("safeMigration: a column named type", () => {
  it("keeps SET DEFAULT and DROP NOT NULL as live statements", () => {
    const setDefault = "ALTER TABLE public.events ALTER COLUMN type SET DEFAULT 'click';";
    const dropNotNull = "ALTER TABLE public.events ALTER COLUMN type DROP NOT NULL;";
    expect(lines(setDefault)).toContain(setDefault);
    expect(lines(dropNotNull)).toContain(dropNotNull);
  });

  it("still replaces a real type change with the scaffold", () => {
    for (const change of ["amount TYPE bigint", '"amountDue" SET DATA TYPE bigint', "type TYPE text", "größe TYPE bigint", '"a""b" TYPE bigint']) {
      const sql = `ALTER TABLE public.events ALTER COLUMN ${change};`;
      expect(lines(sql)).not.toContain(sql);
      expect(lines(sql).join("\n")).toContain("acorn (P11)");
    }
  });
});
