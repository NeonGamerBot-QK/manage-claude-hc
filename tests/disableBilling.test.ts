import { describe, expect, test } from "bun:test";
import { parseDisableBilling } from "../modules/config";

describe("parseDisableBilling", () => {
  test("is on for true or 1", () => {
    expect(parseDisableBilling("true")).toBe(true);
    expect(parseDisableBilling("1")).toBe(true);
  });
  test("is off when unset or anything else", () => {
    expect(parseDisableBilling(undefined)).toBe(false);
    expect(parseDisableBilling("false")).toBe(false);
  });
});
