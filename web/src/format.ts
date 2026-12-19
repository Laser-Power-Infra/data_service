import type { RunStatus } from "./api";

const ist = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  dateStyle: "medium",
  timeStyle: "medium",
  hourCycle: "h23",
});

/** "2026-12-18T11:15:12.000Z" -> "18 Dec 2026, 16:45:12"; "—" when there is no time. */
export function formatIST(iso: string | null | undefined): string {
  return iso ? ist.format(new Date(iso)) : "—";
}

const pad = (n: string) => n.padStart(2, "0");

/** "0 45 7,11,16 * * *" -> "07:45, 11:45, 16:45 IST"; any other spec as written; "" -> "—". */
export function formatSlot(spec: string): string {
  const s = spec.trim();
  if (!s) return "—";
  const m = /^(\d+) (\d+) (\d+(?:,\d+)*) \* \* \*$/.exec(s);
  if (m && Number(m[2]) < 60 && Number(m[1]) < 60 && m[3].split(",").every((h) => Number(h) < 24)) {
    const sec = Number(m[1]) ? `:${pad(m[1])}` : "";
    return m[3].split(",").map((h) => `${pad(h)}:${pad(m[2])}${sec}`).join(", ") + " IST";
  }
  return s;
}

/** 850 -> "850 ms", 65000 -> "1 m 05 s", 12000 -> "12 s". */
export function formatDuration(ms: number | null | undefined): string {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms} ms`;
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h} h ${String(m).padStart(2, "0")} m ${String(s).padStart(2, "0")} s`;
  if (m) return `${m} m ${String(s).padStart(2, "0")} s`;
  return `${s} s`;
}

export interface StatusInfo { label: string; color: string; title: string }

export const GREEN = "#1a7f37";
export const RED = "#cf222e";
export const GREY = "#6e7781";

/** The status card of a script's latest finished real run (null = never run). */
export function statusInfo(status: RunStatus | null): StatusInfo {
  switch (status) {
    case "success":
      return { label: "Pass", color: GREEN, title: "Succeeded" };
    case "failed":
      return { label: "Fail", color: RED, title: "Failed" };
    case "timeout":
      return { label: "Fail", color: RED, title: "Timed out" };
    default:
      return { label: "Never run", color: GREY, title: "No finished run yet" };
  }
}
