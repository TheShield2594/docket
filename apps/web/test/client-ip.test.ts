import { describe, expect, it } from "vitest";
import { clientIp } from "../lib/client-ip";

describe("clientIp", () => {
  it("is what the proxy added, whatever the visitor sent themselves", () => {
    expect(clientIp("203.0.113.9")).toBe("203.0.113.9");
    expect(clientIp("1.1.1.1, 203.0.113.9")).toBe("203.0.113.9");
  });
  it("looks past as many proxies as there are", () => {
    expect(clientIp("1.1.1.1, 203.0.113.9, 10.0.0.2", "2")).toBe("203.0.113.9");
    expect(clientIp("203.0.113.9", "2")).toBe("203.0.113.9");
    expect(clientIp("1.1.1.1, 203.0.113.9", "nonsense")).toBe("203.0.113.9");
    expect(clientIp("1.1.1.1, 203.0.113.9", "0")).toBe("203.0.113.9");
  });
  it("is the same for everyone when nothing says", () => {
    expect(clientIp(null)).toBe("unknown");
    expect(clientIp(" , ")).toBe("unknown");
  });
});
