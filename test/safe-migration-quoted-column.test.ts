// test/safe-migration-quoted-column.test.ts: SET NOT NULL on a quoted column keeps the quotes in the CHECK.

import { describe, it, expect } from "vitest";
import { safeMigration } from "../src/transform/safe-migration.js";

describe("safeMigration: SET NOT NULL on a quoted column", () => {
  it("names the same column in the CHECK and a plain constraint name", () => {
    const { sql } = safeMigration('ALTER TABLE "User" ALTER COLUMN "userId" SET NOT NULL;');
    expect(sql).toContain('ADD CONSTRAINT User_userId_not_null CHECK ("userId" IS NOT NULL) NOT VALID;');
    expect(sql).toContain('ALTER TABLE "User" VALIDATE CONSTRAINT User_userId_not_null;');
  });
});
