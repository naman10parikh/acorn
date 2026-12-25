// test/transform/safe-migration-original-comment.test.ts — the "original" that must not ship stays a comment on
// every line. Pure SQL text, no DB.

import { describe, it, expect } from "vitest";
import { safeMigration } from "../../src/transform/safe-migration.js";

describe("safeMigration — a statement that spans lines is commented out whole", () => {
  it("comments every line of a two-line ALTER COLUMN TYPE", () => {
    const { sql } = safeMigration("ALTER TABLE public.orders\n  ALTER COLUMN amount TYPE numeric(12,2);");
    const live = sql.split("\n").filter((l) => !l.startsWith("--"));
    expect(live).toHaveLength(1);
    expect(live[0]).toContain("SET lock_timeout");
  });

  it("comments every line of a two-line RENAME COLUMN", () => {
    const { sql } = safeMigration("ALTER TABLE public.users\n  RENAME COLUMN full_name TO display_name;");
    const live = sql.split("\n").filter((l) => !l.startsWith("--"));
    expect(live.some((l) => /RENAME COLUMN/.test(l))).toBe(false);
  });
});
