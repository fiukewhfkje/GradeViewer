import { describe, expect, it } from "vitest";
import { parseSemesterCredits } from "../src/GpaSummary";

describe("semester credits", () => {
  it.each([
    "",
    "  ",
    "0",
    "-1",
    "NaN",
    "Infinity",
    "101",
    "100.01",
    null,
    undefined,
  ])("rejects %j", (value) => {
    expect(parseSemesterCredits(value)).toBeUndefined();
  });

  it.each([
    ["0.5", 0.5],
    ["3", 3],
    ["100", 100],
  ] as const)("accepts %s", (value, expected) => {
    expect(parseSemesterCredits(value)).toBe(expected);
  });
});
