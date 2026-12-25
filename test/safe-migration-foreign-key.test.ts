// test/safe-migration-foreign-key.test.ts: quoted and unnamed foreign keys get the NOT VALID form.

import { describe, it, expect } from "vitest";
import { safeMigration } from "../src/transform/safe-migration.js";

describe("safeMigration: ADD FOREIGN KEY", () => {
  it("splits a quoted constraint name into NOT VALID + VALIDATE", () => {
    const { sql } = safeMigration(
      'ALTER TABLE "Post" ADD CONSTRAINT "Post_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id");',
    );
    expect(sql).toContain('REFERENCES "User"("id") NOT VALID;');
    expect(sql).toContain('ALTER TABLE "Post" VALIDATE CONSTRAINT "Post_authorId_fkey";');
  });

  it("keeps a quoted table or constraint name with a hyphen or a space whole", () => {
    const { sql } = safeMigration(
      'ALTER TABLE public."my orders" ADD CONSTRAINT "fk-orders-user" FOREIGN KEY (user_id) REFERENCES users(id);',
    );
    expect(sql).toContain('ALTER TABLE public."my orders" VALIDATE CONSTRAINT "fk-orders-user";');
  });

  it("does not emit a live VALIDATE with a placeholder for an unnamed key", () => {
    const { sql } = safeMigration("ALTER TABLE orders ADD FOREIGN KEY (user_id) REFERENCES users(id);");
    expect(sql).toContain("REFERENCES users(id) NOT VALID;");
    expect(sql).not.toContain("<constraint>");
  });
});
