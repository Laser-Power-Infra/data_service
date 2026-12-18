// The MD's decisions on developer feedback (concept §6). Pure: returns the row change for one decision, or why not.
export const STATUS_LABEL: Record<string, string> = {
  new: "Waiting for the admin",
  need_detail: "More detail asked",
  rejected: "Rejected",
  merged: "Same as another report",
  approved: "Accepted",
  in_progress: "In progress",
  in_test: "In test",
  released: "Released",
};

export const ACTIONS = ["approve", "reject", "merge", "need_detail", "in_progress", "in_test", "released"] as const;
export type Action = (typeof ACTIONS)[number];

/** After approval the item moves forward only, in this order. */
const FLOW = ["approved", "in_progress", "in_test", "released"];
const OPEN = ["new", "need_detail"];

export type Decision = { status: string; priority?: string; target?: Date | null; reason?: string | null; mergedInto?: number | null };

export function decide(current: { id: number; status: string }, action: string, f: { priority?: string; target?: string; reason?: string; mergedInto?: string }): Decision | string {
  const reason = f.reason?.trim().slice(0, 1000) || "";
  switch (action) {
    case "approve": {
      if (!OPEN.includes(current.status)) return "Only a new report, or one waiting for detail, can be approved.";
      if (!["high", "medium", "low"].includes(f.priority ?? "")) return "Pick a priority.";
      const target = f.target ? new Date(`${f.target}T00:00:00Z`) : null;
      if (target && Number.isNaN(target.getTime())) return "The target date is not a date.";
      return { status: "approved", priority: f.priority, target, reason: null };
    }
    case "reject":
    case "need_detail":
      if (!OPEN.includes(current.status)) return "Only a new report, or one waiting for detail, can be decided.";
      if (!reason) return action === "reject" ? "Give the reason for rejecting." : "Say what detail is needed.";
      return { status: action === "reject" ? "rejected" : "need_detail", reason };
    case "merge": {
      if (!OPEN.includes(current.status)) return "Only a new report, or one waiting for detail, can be merged.";
      const into = Number(f.mergedInto);
      if (!Number.isInteger(into) || into <= 0 || into === current.id) return "Give the number of the other report.";
      return { status: "merged", mergedInto: into };
    }
    case "in_progress":
    case "in_test":
    case "released": {
      const at = FLOW.indexOf(current.status);
      if (at < 0 || FLOW.indexOf(action) !== at + 1) return `Cannot move a report from "${STATUS_LABEL[current.status] ?? current.status}" to "${STATUS_LABEL[action]}".`;
      return { status: action };
    }
  }
  return `Unknown action ${action}.`;
}
