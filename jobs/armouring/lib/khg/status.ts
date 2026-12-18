// Last loads of the KHG website database (khg.sync_log: the Capital Goods Vendor Master and the subject trackers) and the
// call list's control values (Stop switch), for the Cable mfg unit new pages. Read only. Null when the schema is not
// there yet (npx prisma migrate deploy).
import { db } from "../db.ts";

export type KhgLoad = { at: Date; source: string; counts: Record<string, number>; skipped: Record<string, number> };
export type KhgStatus = {
  vendorMaster: KhgLoad | null;
  trackers: KhgLoad | null;
  control: { key: string; value: string; changedOn: Date; changedBy: string }[];
};

export async function khgStatus(): Promise<KhgStatus | null> {
  try {
    const last = (like: string) => db.$queryRaw<KhgLoad[]>`SELECT at, source, counts, skipped FROM khg.sync_log WHERE source LIKE ${like} ORDER BY at DESC LIMIT 1`;
    const [[vendorMaster], [trackers]] = await Promise.all([last("Capital Goods Vendor Master%"), last("Trackers%")]);
    const control = await db.$queryRaw<KhgStatus["control"]>`SELECT key, value, changed_on AS "changedOn", changed_by AS "changedBy" FROM khg.control ORDER BY key`;
    return { vendorMaster: vendorMaster ?? null, trackers: trackers ?? null, control };
  } catch {
    return null;
  }
}
