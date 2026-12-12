import { describe, expect, it } from "vitest";
import { addDays, parisDay, parisParts, parisToUtc } from "../../app/lib/paris-time";

describe("Europe/Paris wall clock", () => {
  it("converts winter and summer local times to UTC", () => {
    expect(parisToUtc("2026-12-12", "08:00").toISOString()).toBe("2026-12-12T07:00:00.000Z");
    expect(parisToUtc("2026-07-01", "08:00").toISOString()).toBe("2026-07-01T06:00:00.000Z");
  });

  it("handles both DST transition days", () => {
    expect(parisToUtc("2026-03-29", "08:00").toISOString()).toBe("2026-03-29T06:00:00.000Z");
    expect(parisToUtc("2026-03-28", "18:00").toISOString()).toBe("2026-03-28T17:00:00.000Z");
    expect(parisToUtc("2026-10-25", "08:00").toISOString()).toBe("2026-10-25T07:00:00.000Z");
    expect(parisToUtc("2026-10-24", "18:00").toISOString()).toBe("2026-10-24T16:00:00.000Z");
    // 02:30 does not exist on 2026-03-29: resolved forward, never NaN.
    expect(Number.isFinite(parisToUtc("2026-03-29", "02:30").getTime())).toBe(true);
  });

  it("projects instants to the Paris calendar day", () => {
    expect(parisDay(new Date("2026-12-12T23:30:00Z"))).toBe("2026-12-13");
    expect(parisParts(new Date("2026-07-01T22:15:00Z"))).toMatchObject({ day: "2026-07-02", time: "00:15" });
    expect(addDays("2026-02-27", 2)).toBe("2026-03-01");
    expect(addDays("2026-01-01", -1)).toBe("2025-12-31");
  });
});
