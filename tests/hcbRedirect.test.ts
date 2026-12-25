import { describe, expect, test } from "bun:test";
import { resolveHcbRedirectUri } from "../modules/hcbRedirect";

describe("resolveHcbRedirectUri", () => {
  test("uses the live host in production", () =>
    expect(
      resolveHcbRedirectUri({
        HCA_REDIRECT_URI: "https://hqclaude.saahild.com/oauth/callback",
      }),
    ).toBe("https://hqclaude.saahild.com/auth/hcb"));
  test("uses port 3000 locally", () => {
    for (const env of [
      {},
      { HCA_REDIRECT_URI: "http://localhost:3100/oauth/callback" },
    ])
      expect(resolveHcbRedirectUri(env)).toBe("http://localhost:3000/auth/hcb");
  });
  test("can be overridden", () =>
    expect(
      resolveHcbRedirectUri({ HCB_DASH_REDIRECT_URI: "http://x/auth/hcb" }),
    ).toBe("http://x/auth/hcb"));
});
