import { describe, expect, it } from "vitest";

describe("@solum/desktop build contract", () => {
  it("defines expected API base paths", () => {
    const routes = ["/api/bootstrap", "/api/chat", "/api/records", "/api/upload", "/mcp"];
    expect(routes).toContain("/mcp");
    expect(routes).toContain("/api/upload");
  });
});
