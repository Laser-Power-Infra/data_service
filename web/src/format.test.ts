import { describe, expect, it } from "vitest";
import { formatDuration, formatIST, formatSlot, statusInfo } from "./format";

describe("format", () => {
  it("formats a time in IST", () => {
    expect(formatIST("2026-12-18T11:15:12.000Z")).toBe("18 Dec 2026, 16:45:12");
    expect(formatIST(null)).toBe("—");
  });

  it("shows daily-times slots and leaves other specs alone", () => {
    expect(formatSlot("0 45 7,11,16 * * *")).toBe("07:45, 11:45, 16:45 IST");
    expect(formatSlot("@every 1h")).toBe("@every 1h");
    expect(formatSlot("0 */5 * * * *")).toBe("0 */5 * * * *");
    expect(formatSlot("")).toBe("—");
  });

  it("formats durations", () => {
    expect(formatDuration(850)).toBe("850 ms");
    expect(formatDuration(65000)).toBe("1 m 05 s");
    expect(formatDuration(12000)).toBe("12 s");
    expect(formatDuration(null)).toBe("—");
  });

  it("maps status to label and colour", () => {
    expect(statusInfo("success")).toMatchObject({ label: "Pass", color: "#1a7f37" });
    expect(statusInfo("failed")).toMatchObject({ label: "Fail", color: "#cf222e", title: "Failed" });
    expect(statusInfo("timeout")).toMatchObject({ label: "Fail", color: "#cf222e", title: "Timed out" });
    expect(statusInfo(null)).toMatchObject({ label: "Never run", color: "#6e7781" });
  });
});
