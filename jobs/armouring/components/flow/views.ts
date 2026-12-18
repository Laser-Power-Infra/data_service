// The Business Flow user views (baseline "user views"): one data, six ways to show it. Plain constants, safe in client
// components; the request-time reader (cookies) stays in app/flow/_view.ts.
export const FLOW_VIEWS = ["Unsmart", "Simple", "Smart", "Very Smart", "Management", "Royal"] as const;
export type FlowView = (typeof FLOW_VIEWS)[number];
export const VIEW_COOKIE = "flow-view";
export const DEFAULT_VIEW: FlowView = "Smart";

export const isView = (v: unknown): v is FlowView => typeof v === "string" && (FLOW_VIEWS as readonly string[]).includes(v);
