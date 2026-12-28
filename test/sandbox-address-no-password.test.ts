// test/sandbox-address-no-password.test.ts: the address acorn prints and logs never holds a part of the password, also
// when the password has a raw # or ?, which psql accepts.

import { describe, it, expect } from "vitest";
import { resolveSandbox } from "../src/sandbox/branch-lifecycle.js";

describe("resolveSandbox: the printed address", () => {
  it.each(["2024#Secret", "2024?Secret", "secret"])("holds no part of the password %s", (password) => {
    const { branchId } = resolveSandbox("postgres", `postgresql://u:${password}@localhost:5432/app?application_name=me@work`);
    expect(branchId).toBe("postgresql://localhost:5432/app");
  });
});
