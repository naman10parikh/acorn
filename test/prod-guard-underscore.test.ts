// test/prod-guard-underscore.test.ts: prodGuard must see a production marker joined by an underscore.

import { describe, it, expect } from "vitest";
import { prodGuard } from "../src/sandbox/provision.js";

describe("prodGuard: a prod marker joined by an underscore", () => {
  it("REFUSES app_prod, prod_db and app_prd, even with the dev override", () => {
    for (const name of ["app_prod", "prod_db", "app_prd"]) {
      const r = prodGuard(`postgresql://u:pw@10.0.0.5:5432/${name}`, { devOverride: true });
      expect(r.allowed, name).toBe(false);
      expect(r.reason).toMatch(/production marker/i);
    }
  });

  it("REFUSES app_prod behind a localhost tunnel", () => {
    expect(prodGuard("postgresql://u:pw@localhost:5433/app_prod", { devOverride: false }).allowed).toBe(false);
  });

  it("still ALLOWS a local database whose name only starts with prod", () => {
    expect(prodGuard("postgresql://u:pw@localhost:5432/product_dev", { devOverride: false }).allowed).toBe(true);
  });
});
