// ERP webhook events (user, 16-Dec-26): POST /api/webhook/erp?event=<name>. Each event names the field that holds its
// document no; the payload is kept as sent (webhook_events). Add an event here when the ERP starts sending it.
export const ERP_EVENTS = {
  inspection_call: "inspectionOfferNo",
  inspection_report_submission: "inspectionOfferNo",
} as const;

export type ErpEvent = keyof typeof ERP_EVENTS;

/** The event and its document no, or the reason it is refused. */
export function parseErpEvent(event: string | null, body: unknown): { event: ErpEvent; ref: string | null; payload: Record<string, unknown> } | { error: string } {
  if (!event || !(event in ERP_EVENTS)) return { error: `unknown event "${event ?? ""}": use ?event=${Object.keys(ERP_EVENTS).join(" | ")}` };
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "body must be a JSON object" };
  const payload = body as Record<string, unknown>;
  const raw = payload[ERP_EVENTS[event as ErpEvent]];
  const ref = typeof raw === "string" && raw.trim() ? raw.trim() : null;
  if (event === "inspection_call" && !ref) return { error: `"${ERP_EVENTS.inspection_call}" is required` };
  return { event: event as ErpEvent, ref, payload };
}
