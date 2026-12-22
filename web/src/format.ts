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
export const BLUE = "#0969da";

/** The status card of a script's latest finished run in its mode: a dry run for a script in dry mode (null = never run), or Running while a run is going. */
export function statusInfo(status: RunStatus | null): StatusInfo {
  switch (status) {
    case "success":
      return { label: "Pass", color: GREEN, title: "Succeeded" };
    case "failed":
      return { label: "Fail", color: RED, title: "Failed" };
    case "timeout":
      return { label: "Fail", color: RED, title: "Timed out" };
    case "running":
      return { label: "Running", color: BLUE, title: "Running now" };
    default:
      return { label: "Never run", color: GREY, title: "No finished run yet" };
  }
}
