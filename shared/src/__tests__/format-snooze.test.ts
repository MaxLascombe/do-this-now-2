import { describe, expect, it } from "vitest";

import { formatMedianSnoozes, formatSnoozeCount } from "../format";

describe("formatSnoozeCount", () => {
  it("shows nothing for a task never snoozed", () => {
    expect(formatSnoozeCount(0)).toBeNull();
    expect(formatSnoozeCount(undefined)).toBeNull();
  });

  it("pluralises", () => {
    expect(formatSnoozeCount(1)).toBe("snoozed 1 time");
    expect(formatSnoozeCount(3)).toBe("snoozed 3 times");
  });
});

describe("formatMedianSnoozes", () => {
  it("dashes when there is no data", () => {
    expect(formatMedianSnoozes(null)).toBe("—");
    expect(formatMedianSnoozes(undefined)).toBe("—");
  });

  it("keeps whole medians whole and halves to one decimal", () => {
    expect(formatMedianSnoozes(2)).toBe("2");
    expect(formatMedianSnoozes(0)).toBe("0");
    expect(formatMedianSnoozes(1.5)).toBe("1.5");
  });
});
