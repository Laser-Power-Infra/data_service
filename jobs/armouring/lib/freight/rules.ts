// Freight auction rules (user, 16-Dec-26), with no database access: used by the server, the pages and tests.
export const AUCTION = { startInMin: 10, gapMin: 1, durationMin: 60, lateWindowMs: 3 * 60_000, maxExtensions: 5 };

/** The requisition series auctioned here. The pilot is Laser manufacturing sale only; add a code to open another company. */
export const COMPANY_CODES: readonly string[] = ["LP_S"];

/** A refusal shown to the reader as it is; anything else thrown is a fault and stays in the server log. */
export class FreightError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface BidLike { id: number; transporterId: number; rate: number; trucks: number; createdAt: Date; voidedAt: Date | null }

/** Each transporter's current bid, lowest rate first. Same rate: the earlier bid ranks higher. */
export function ranking<T extends BidLike>(bids: T[]): T[] {
  const current = new Map<number, T>();
  for (const b of bids) {
    if (b.voidedAt) continue;
    const c = current.get(b.transporterId);
    if (!c || b.id > c.id) current.set(b.transporterId, b);
  }
  return [...current.values()].sort((a, b) => a.rate - b.rate || a.id - b.id);
}

/** New end time when a bid lands in the last 3 minutes, or null when it does not move. */
export function extendedEnd(now: Date, endsAt: Date, extensionCount: number): Date | null {
  if (extensionCount >= AUCTION.maxExtensions || endsAt.getTime() - now.getTime() > AUCTION.lateWindowMs) return null;
  return new Date(now.getTime() + AUCTION.lateWindowMs);
}

/** 10-digit Indian mobile, or null. */
export function cleanMobile(s: string): string | null {
  const d = s.replace(/\D/g, "").replace(/^(?:0|91)(?=\d{10}$)/, "");
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

/** Indian truck number such as WB37G6964, or null. */
export function cleanTruckNo(s: string): string | null {
  const t = s.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return /^([A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}|\d{2}BH\d{4}[A-Z]{1,2})$/.test(t) ? t : null;
}

export const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** How the void reason of a rejected offer begins; any other reason = a bid removed as a mistake. */
export const REJECTED = "Offer rejected";

/** How long a load whose FO is already made stays on the list, counted from its requirement date. */
export const FO_DAYS = 3;
