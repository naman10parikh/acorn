// test/transform/safe-migration-rename-quotes.test.ts — a quoted column name keeps its quotes, because Postgres
// folds an unquoted name to lower case. Pure SQL text, no DB.

import { describe, it, expect } from "vitest";
import { safeMigration } from "../../src/transform/safe-migration.js";

describe("safeMigration — RENAME COLUMN keeps quoted names quoted", () => {
  it("backfills between the real mixed-case columns", () => {
    const { sql } = safeMigration('ALTER TABLE "User" RENAME COLUMN "fullName" TO "displayName";');
    expect(sql).toContain('ALTER TABLE "User" ADD COLUMN "displayName" <type>;');
    expect(sql).toContain('UPDATE "User" SET "displayName" = "fullName";');
    expect(sql).toContain('DROP COLUMN "fullName";');
  });
});
