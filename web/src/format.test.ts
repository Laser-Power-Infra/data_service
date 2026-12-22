import { describe, expect, it } from "vitest";
import { formatDuration, formatIST, statusInfo } from "./format";

describe("format", () => {
  it("formats a time in IST", () => {
    expect(formatIST("2026-12-18T11:15:12.000Z")).toBe("18 Dec 2026, 16:45:12");
    expect(formatIST(null)).toBe("—");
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
    expect(statusInfo("running")).toMatchObject({ label: "Running", color: "#0969da" });
    expect(statusInfo(null)).toMatchObject({ label: "Never run", color: "#6e7781" });
  });
});
