// Vendor call list – "Save result" (docs/khg-apps-rules.md rule L9): one call result = one row in CALLLIST 'Call Log',
// built as reference/khg-apps/call-list.html builds it. n8n copies the row to the master at 9 AM, so nothing else is
// written and "Copied to master" is left empty, as the app leaves it. Pure: no I/O here (the action reads the sheet and
// hands the records in). Columns by HEADER NAME (docs/khg-sheet-map.md).
//
// No duplicates. The Call Log has no id column, so a saved result is known by Call ID + "Logged at (IST)" (to the
// minute, the text the app writes):
//   - the same click twice: the engine's action id (lib/khg/write.ts) writes nothing the second time;
//   - the same Call ID saved again in the same minute (another tab, another action id): nothing is written;
//   - the same Call ID with the SAME result already logged today (a save just past the minute, a page that still
//     showed the card as "to call"): refused here on a fresh read of the log (ALREADY_TODAY);
//   - a second genuine call to the vendor with another result, a minute or more later: a new row.
// The engine's `append` is given that key of two cells (key = Call ID, and = Logged at), read fresh by the engine itself.
import { RES, tels } from "./apps/call-list.ts";
import { istStamp, STALE, type WriteOp } from "./write.ts";

type Rec = Record<string, string>;
const g = (r: Rec, h: string) => (r[h] ?? "").trim();

export const CALL_LOG = { sheet: "CALLLIST", tab: "Call Log" } as const;
export const LOG_KEY = "Logged at (IST)";

/** The app's own words (reference/khg-apps/call-list.html). */
export const NO_NAME = 'Please write your name in "Your name" at the top of the page first.';
export const NO_DATE = "Please pick the date.";
export const NO_TEXT = "Please write what they said.";
export const NO_RESULT = "Choose the call result first.";
export const NOT_ON_LIST = "This vendor is no longer on the call list – reload.";
export const ALREADY_TODAY = "This result is already saved for this vendor today.";

/** What the reader chose on a call card. `date` as the date input gives it (yyyy-mm-dd, or ""). */
export type CallInput = { result: string; date: string; said: string; who: string };
/** The same, with the card it was chosen on: its Call ID and what the page showed of it (stale check). */
export type CallSave = CallInput & { id: string; co: string; rfq: string };

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** yyyy-mm-dd → 15-Dec-2026, as the app writes it; "" when it is not a real date. */
export function dmy(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
  if (!m) return "";
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? `${m[3]}-${MON[+m[2] - 1]}-${m[1]}` : "";
}

/** Why this input may not be saved (the app's own checks, in its order), or null. Used by the page and by the server. */
export function inputRefusal(i: CallInput): string | null {
  const r = RES.find((z) => z[0] === i.result);
  if (!r) return NO_RESULT;
  if (!i.who.trim()) return NO_NAME;
  if (r[2] === "date" && !dmy(i.date)) return NO_DATE;
  if (r[2] === "text" && !i.said.trim() && !/optional/i.test(r[3])) return NO_TEXT;
  return null;
}

/** "Called by": the typed name, as the app writes it, then the signed-in e-mail – who really saved it. */
export const calledBy = (who: string, email: string) => `${who.trim()} (${email.trim()})`;

/**
 * The write-set of one "Save result": one new 'Call Log' row, or the reason it may not be saved. `due` and `log` are
 * a FRESH read of 'Calls Due' and 'Call Log' as records. Company, RFQ and phone are taken from the sheet's own row
 * (found by Call ID), never from the browser; IndiaMART call-forward numbers never reach "Phone called".
 * The same result for the same Call ID already logged today (IST) is refused; the engine writes nothing when the log
 * already has this Call ID at this minute.
 */
export function planCallResult(save: CallSave, fresh: { due: Rec[]; log: Rec[] }, email: string, now: Date): WriteOp[] | string {
  const no = inputRefusal(save);
  if (no) return no;
  const id = save.id.trim();
  const rows = fresh.due.filter((r) => g(r, "Call ID") === id);
  if (!id || !rows.length) return NOT_ON_LIST;
  const x = rows.find((r) => g(r, "Company") === save.co.trim() && g(r, "RFQ") === save.rfq.trim());
  if (!x) return STALE; // the row is not what the page showed
  const kind = RES.find((z) => z[0] === save.result)![2];
  const at = istStamp(now), today = at.split(" ")[0];
  if (fresh.log.some((r) => g(r, "Call ID") === id && g(r, "Result") === save.result && g(r, LOG_KEY).split(" ")[0] === today)) return ALREADY_TODAY;
  const row: Rec = {
    [LOG_KEY]: at,
    "Call ID": id,
    Company: g(x, "Company"),
    RFQ: g(x, "RFQ"),
    "Phone called": tels(x["Phone"] ?? "").join(" / "),
    Result: save.result,
    "Promised / call-back date": kind === "date" ? dmy(save.date) : "",
    "What the vendor said": save.said.trim(),
    "Called by": calledBy(save.who, email),
    "Copied to master": "", // n8n fills it at 9 AM
  };
  return [{ kind: "append", ...CALL_LOG, key: { header: "Call ID", value: id }, and: { [LOG_KEY]: at }, row }];
}
