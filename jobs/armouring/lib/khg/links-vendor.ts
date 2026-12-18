// Capital goods purchase – the write planners of the vendor sheet ("Save to sheet"), the plant / site editor and the
// call list Stop switch (docs/khg-apps-rules.md sections 4 and 5: L4, L6, L10). Pure: what the page showed + a fresh
// read (rows as records) in, the write-set (or the reason it is refused) out. No I/O here; the server actions are in
// components/khg/apps/capital-goods/actions-vendor.ts. Texts are the source app's (reference/khg-apps/capital-goods.html).
import { ITEMS, MON, RFQ, ST, isStopped, isThread, toIso } from "./apps/capital-goods.ts";
import { STALE, istStamp, type WriteOp } from "./write.ts";

type Rec = Record<string, string>;

export const VENDORS_TAB = "App – RFQ Vendors";
export const PENDING_TAB = "App – Pending Items";
export const CHECKLIST_TAB = "App – MD Checklist";
export const SITE_TAB = "App – Requirement Site";
export const ALERTS_TAB = "App – Alerts";
export const CONTROL_TAB = "Control";

/** Headers of App – RFQ Vendors the vendor sheet writes (docs/khg-sheet-map.md). */
export const VH = { thread: "Gmail thread ID", rfq: "RFQ", company: "Company", status: "Our status", price: "Offer price (Rs, ex-GST)", next: "Next action", rem: "Remarks", upd: "Updated on", by: "Updated by", remind: "Last reminder sent", del: "Delivery period", pay: "Payment terms" } as const;
export const SH = { name: "Requirement (as shown in app)", site: "Plant / site", upd: "Updated on", by: "Updated by" } as const;
export const AH = { time: "Time (IST)", type: "Type", alert: "Alert", source: "Source" } as const;
/** Column-A labels of CALLLIST 'Control' (a key-value tab). */
export const CONTROL = { sw: "Call list switch (only Deepak ji can change)", on: "Changed on", by: "Changed by" } as const;

/** The status that sends the "Vendor asked us" Pending row to Sent (rule L4). */
export const ANSWERED = "Answered – reply sent";
/** What the source app writes in "Updated by" of a vendor row and "Changed by" of the switch (the user is in the change log). */
export const VENDOR_BY = "Purchase app";
export const SWITCH_BY = "Deepak ji (app)";

/** "2026-12-12" (the date input) → "12-Dec-2026", as the source writes it; anything else → "". */
export function fromIso(t: string): string {
  const m = String(t || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m && MON[+m[2] - 1] ? `${m[3]}-${MON[+m[2] - 1]}-${m[1]}` : "";
}

/** The vendor fields of the sheet as the page showed them (lib/khg/apps/capital-goods.ts `Vendor`). */
export type VendorShown = { key: string; st: string; price: string; next: string; rem: string; remind: string; del: string; pay: string };
/** What the reader typed in the vendor sheet; `remind` is the date input's value (yyyy-mm-dd or ""). */
export type VendorInput = { st: string; price: string; next: string; rem: string; remind: string; del: string; pay: string };

/** This vendor in the server's own fresh read (lib/khg/apps/capital-goods.ts `build`): RFQ, company and the status the page shows. */
export type VendorFresh = { rfq: string; name: string; st: string };
/** The status of a dropped query: setting it, or changing away from it, is the MD's alone (rules section 1: Drop). */
export const QUERY_DROPPED = "Query dropped";
export const vendorNeedsMd = (from: string, to: string) => from.trim() !== to.trim() && (from.trim() === QUERY_DROPPED || to.trim() === QUERY_DROPPED);
export const MD_ONLY_DROP = "Only the MD (Deepak ji) can drop a query or bring a dropped query back.";

/**
 * "Save to sheet" of the vendor sheet → App – RFQ Vendors, the row of this Gmail thread id (added only when a fresh
 * read shows none). Writes what the source writes: Our status, Offer price, Next action, Remarks, Updated on (the day),
 * Updated by "Purchase app", Last reminder sent, Delivery period, Payment terms. Rule L4: status "Answered – reply sent"
 * → the follow-up writes of `answered` (lib/khg/links-pending.ts `answeredFollowUps`) in the same write-set.
 * Nothing of the row's identity comes from the browser: the key must be a Gmail thread id that the server's fresh read
 * (`fresh`) has, and RFQ and Company are taken from that read. "Our status" is one of the app's list, or the status
 * the fresh read shows. To or from "Query dropped" needs the MD (`md`).
 */
export function vendorSave(o: { shown: VendorShown; input: VendorInput; fresh: VendorFresh | undefined; md: boolean; vendors: readonly Rec[]; answered: (threadId: string) => WriteOp[]; now: Date }): WriteOp[] | string {
  const key = o.shown.key.trim();
  // The app makes up "row<S.No>" for a mail without a thread id: that is a row number, never a key (rules section 4).
  if (!isThread(key)) return "This mail has no Gmail thread ID in the Mail Log, so it cannot be saved.";
  if (!o.fresh) return "This vendor is not in the Mail Log or App – RFQ Vendors any more – reload.";
  const inp = { st: o.input.st.trim(), price: o.input.price.trim(), next: o.input.next.trim(), rem: o.input.rem.trim(), remind: o.input.remind.trim(), del: o.input.del.trim(), pay: o.input.pay.trim() };
  // The status the page showed is the one the fresh read gives (it is derived when the cell is empty): else it changed.
  if (o.shown.st !== o.fresh.st) return STALE;
  if (!inp.st || !(ST.includes(inp.st) || inp.st === o.fresh.st)) return "Not a status of the list.";
  if (vendorNeedsMd(o.fresh.st, inp.st) && !o.md) return MD_ONLY_DROP;
  if (inp.remind && !fromIso(inp.remind)) return "Last reminder sent is not a date.";

  const hits = o.vendors.filter((r) => (r[VH.thread] ?? "").trim() === key);
  if (hits.length > 1) return `${VENDORS_TAB}: ${key} is there more than once.`;
  const row = hits[0];
  const at = (h: string) => (row ? (row[h] ?? "") : "");
  const st = at(VH.status);
  const shown: Record<string, string> = { [VH.price]: o.shown.price, [VH.next]: o.shown.next, [VH.rem]: o.shown.rem, [VH.remind]: o.shown.remind, [VH.del]: o.shown.del, [VH.pay]: o.shown.pay };
  if (!row && Object.values(shown).some((v) => v !== "")) return STALE;

  // The date input holds only the day: left as it was, the cell keeps its text (the source would cut it to the day).
  const remind = inp.remind === toIso(o.shown.remind) ? o.shown.remind : fromIso(inp.remind);
  const set: Record<string, string> = { [VH.status]: inp.st, [VH.price]: inp.price, [VH.next]: inp.next, [VH.rem]: inp.rem, [VH.remind]: remind, [VH.del]: inp.del, [VH.pay]: inp.pay };
  const target = { sheet: "CAPGOODS", tab: VENDORS_TAB, key: { header: VH.thread, value: key } } as const;
  const stampNow = { [VH.upd]: istStamp(o.now).slice(0, 11), [VH.by]: VENDOR_BY };
  const ops: WriteOp[] = [];
  if (!row) ops.push({ kind: "append", ...target, row: { [VH.thread]: key, [VH.rfq]: o.fresh.rfq, [VH.company]: o.fresh.name, ...set, ...stampNow } });
  else if (Object.entries(set).some(([h, v]) => at(h) !== v)) ops.push({ kind: "set", ...target, set: { ...set, ...stampNow }, expect: { ...shown, [VH.status]: st } });
  if (inp.st === ANSWERED) ops.push(...o.answered(key));
  return ops;
}

/** The plant / site the editor saves (the source's `saveSite`): the choice, "Other" = the typed text, choice + " – " + detail. */
export function siteValue(sel: string, text: string): string {
  const s = sel.trim(), tx = text.trim();
  if (s === "Other") return tx;
  return s && tx ? `${s} – ${tx}` : s;
}

/** Every requirement the app shows a plant / site for: the RFQs (the source's list + those of the fresh data) and the items. */
export const requirementNames = (rfqs: readonly string[]): Set<string> => new Set([...Object.values(RFQ), ...rfqs.filter(Boolean), ...ITEMS.map((i) => i.n)]);

/**
 * Plant / site editor → App – Requirement Site (rule L6): requirement name, site, time, user. Every requirement has
 * exactly one row: the row with this name is updated; one is added only when a fresh read shows none.
 */
export function siteSave(o: { name: string; site: string; shown: string; sites: readonly Rec[]; rfqs: readonly string[]; user: string; now: Date }): WriteOp[] | string {
  const name = o.name.trim();
  if (!name) return "No requirement named.";
  if (!requirementNames(o.rfqs).has(name)) return "This is not a requirement of the app – reload.";
  const hits = o.sites.filter((r) => (r[SH.name] ?? "").trim() === name);
  if (hits.length > 1) return `${SITE_TAB}: ${name} is there more than once.`;
  const target = { sheet: "CAPGOODS", tab: SITE_TAB, key: { header: SH.name, value: name } } as const;
  const stampNow = { [SH.upd]: istStamp(o.now), [SH.by]: o.user };
  if (!hits.length) {
    if (o.shown !== "") return STALE;
    return o.site ? [{ kind: "append", ...target, row: { [SH.name]: name, [SH.site]: o.site, ...stampNow } }] : [];
  }
  if ((hits[0][SH.site] ?? "") !== o.shown) return STALE;
  if (o.site === o.shown) return [];
  return [{ kind: "set", ...target, set: { [SH.site]: o.site, ...stampNow }, expect: { [SH.site]: o.shown } }];
}

/**
 * ⛔ Stop the job / ▶️ Restart the job (MD only, rule L10) → CALLLIST 'Control' (switch, Changed on, Changed by) plus one
 * row in CAPGOODS 'App – Alerts' saying old, new and user. `shown` is the switch the page showed: changed since, refused.
 * The Alerts tab has no id column, so the row's key is its time together with its text.
 */
export function switchSet(o: { shown: string; user: string; now: Date }): WriteOp[] {
  const st = isStopped(o.shown), value = st ? "Running" : "Stopped", t = istStamp(o.now);
  const alert = `Call list job ${st ? "restarted" : "stopped"} by Deepak ji from the app. Switch: ${o.shown || "(empty)"} → ${value}, by ${o.user}.`;
  return [
    { kind: "kv", sheet: "CALLLIST", tab: CONTROL_TAB, label: CONTROL.sw, value, expect: o.shown },
    { kind: "kv", sheet: "CALLLIST", tab: CONTROL_TAB, label: CONTROL.on, value: t },
    { kind: "kv", sheet: "CALLLIST", tab: CONTROL_TAB, label: CONTROL.by, value: SWITCH_BY },
    { kind: "append", sheet: "CAPGOODS", tab: ALERTS_TAB, key: { header: AH.time, value: t }, and: { [AH.alert]: alert }, row: { [AH.time]: t, [AH.type]: "Stop switch", [AH.alert]: alert, [AH.source]: "Main app" } },
  ];
}
