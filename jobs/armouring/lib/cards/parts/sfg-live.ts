// Parts 10, 11 and 13 actuals read live from the remote SFG (SFG Data API, SFG_DATA_API_URL; user 14-Dec-26: "take from
// remote SFG, not from our side"): ERP STK_MOVEMENT_FY (oracle_817039f9), one row per item, godown, day and transaction
// nature. Kharagpur machines are their "… KGP WIP" godowns. No API (deployed app, off the LAN) = null: those fields print blank.

export type Move = { item: string; nature: string; godown: string; day: string; tn: string; recd: number; issued: number; count: number };
/** at: SFG's sync time as printed; day: its IST date (yyyy-mm-dd), a day not yet complete. */
export type Live = { at: string; day: string; rows: Move[] };

const TABLE = "oracle_817039f9"; // STK_MOVEMENT_FY
const PAGE = 100_000;
const n = (v: unknown) => Number(v) || 0;

/** A machine's kind and number, from a card machine name ("Skip (12+7)-2", "MS-11", "DT-9", "MS-") or an SFG godown name. */
export function machineOf(name: string): { kind: string; no: string | null } | null {
  const s = name.toUpperCase();
  const twelve = /SKIP\s*(?:MACHINE)?\s*\(12\+7\)\s*-\s*(\d+)/.exec(s);
  if (twelve) return { kind: "SKIP", no: `12+7-${twelve[1]}` };
  const kinds: [RegExp, string][] = [
    [/EXTRUDER/, "EXT"], [/LAYING/, "LAY"], [/DRUM TWISTER|^DT\b/, "DT"], [/MULTI ?STRAND|^MS\b/, "MS"], [/SKIP/, "SKIP"],
    [/WIRE DRAWING|^WD/, "WD"], [/BUNCHER/, "BUN"], [/SIOPLAS/, "SIO"], [/ARMOURING/, "ARM"], [/REWINDING/, "REW"],
  ];
  const kind = kinds.find(([re]) => re.test(s));
  const no = /(\d+)/.exec(s.replace(/P\d{4}/g, ""))?.[1];
  return kind ? { kind: kind[1], no: no ? String(Number(no)) : null } : null;
}
/** "EXT-22": one machine; null when the name has no machine number. */
export const machineKey = (name: string) => {
  const m = machineOf(name);
  return m?.no ? `${m.kind}-${m.no}` : null;
};

/** Kharagpur godowns only: their names carry "KGP". */
export const isKgp = (godown: string) => /\bKGP\b/i.test(godown);

let cache: { at: number; live: Live } | null = null;

/** Every stock movement row from the remote SFG, kept 10 minutes. null when SFG_DATA_API_URL is unset or SFG cannot be read. */
export async function readLive(base = process.env.SFG_DATA_API_URL): Promise<Live | null> {
  if (!base) return null;
  if (cache && Date.now() - cache.at < 600_000) return cache.live;
  try {
    const url = base.endsWith("/") ? base : `${base}/`;
    const raw: Record<string, string | null>[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const r = await fetch(`${url}${TABLE}?limit=${PAGE}&offset=${offset}`, { cache: "no-store", signal: AbortSignal.timeout(120_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const page = (await r.json()) as typeof raw;
      raw.push(...page);
      if (page.length < PAGE) break;
    }
    const rows = raw.map((r) => ({ item: String(r.ITEM_CODE ?? ""), nature: String(r.ITEM_NATURE ?? ""), godown: String(r.GODOWN_NAME ?? ""), day: String(r.TXN_DAY ?? "").slice(0, 10), tn: String(r.TNATURE ?? ""), recd: n(r.RECD), issued: n(r.ISSUED), count: n(r.TXN_COUNT) }));
    const synced = raw.reduce((a, r) => (String(r.synced_at ?? "") > a ? String(r.synced_at) : a), "");
    const live = { at: synced ? istStamp(synced) : "", day: synced ? new Date(Date.parse(synced) + 330 * 60_000).toISOString().slice(0, 10) : "", rows };
    cache = { at: Date.now(), live };
    return live;
  } catch (e) {
    console.error("SFG live (stock movement):", (e as Error).message);
    return null;
  }
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-14T06:12:19+00:00" → "14-Dec-26 11:42" (IST). */
function istStamp(iso: string) {
  const d = new Date(Date.parse(iso) + 330 * 60_000);
  if (Number.isNaN(d.getTime())) return "";
  const p = (x: number) => String(x).padStart(2, "0");
  return `${p(d.getUTCDate())}-${MON[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(2)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}
