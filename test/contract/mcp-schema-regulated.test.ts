// test/contract/mcp-schema-regulated.test.ts: acorn_schema picks one database per tenant for a regulated brief,
// as `acorn schema` does.

import { describe, it, expect } from "vitest";
import { TOOL_BY_NAME } from "../../src/mcp/tools.js";

const model = (brief: string): string =>
  (TOOL_BY_NAME.get("acorn_schema")!.handler({ brief }) as { tenancy: { model: string } }).tenancy.model;

describe("acorn_schema tenancy", () => {
  it("a regulated brief gets database-per-tenant", () => {
    for (const word of ["regulated", "residency", "hospital", "bank"]) {
      expect(model(`a ${word} records app: orgs have patients`), word).toBe("database-per-tenant");
    }
  });

  it("other briefs are unchanged", () => {
    expect(model("an enterprise helpdesk: orgs have members")).toBe("schema-per-tenant");
    expect(model("a helpdesk: orgs have members")).toBe("shared-schema-rls");
  });
});
