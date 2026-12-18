// Stores one card issue from the data sheet. Every issue is kept; loading a version again replaces only that issue.
import { createHash } from "node:crypto";
import type { PrismaClient } from "../generated/prisma/client.ts";
import { batchGet } from "../sheets/client.ts";
import { allocateLabour, readLabourSources, type LabourGrids } from "./build-labour.ts";
import { planDrums, readDrumSources, type DrumGrids } from "./build-drums.ts";
import { addDays, ddMonYy, dMon } from "./calendar.ts";
import { ppcOrders } from "./plan.ts";
import { planCard3 } from "./no3/adapter.ts";
import { EMBOSS_SHEET, embossingFor, readEmbossing } from "./embossing.ts";
import { parseSources, pullCheck, readSources, storeSources, type Grids, type Tables } from "./sources.ts";
import { readSfg, withClone } from "./clone.ts";
import { latestRules, rulesToConfirm } from "./rules.ts";
import { notPlannedRows, toConfirmRows } from "./v5/lists.ts";
import { assertLatestRuleSet, loadR2 } from "./v5/rules.ts";
import { liveInputs } from "./v5/data.ts";
import { snapshotAt, snapshotData, storeSnapshot, type SnapshotData } from "./snapshot.ts";
import { parseCardPlan, parseDrumAssembly, parseDrumNeed, parseDrumStock, parseLabour, parseSpareMen, parseVersion } from "./sheet.ts";

export type CardTabs = Record<"plan" | "labour" | "spare" | "need" | "assembly" | "stock", unknown[][]>;

const TAB_NAMES: Record<keyof CardTabs, string> = {
  plan: "Card plan",
  labour: "Labour allocation",
  spare: "Spare men",
  need: "FG drum need",
  assembly: "Drum assembly",
  stock: "Drum stock",
};

export async function readCardTabs(spreadsheetId: string): Promise<CardTabs> {
  const keys = Object.keys(TAB_NAMES) as (keyof CardTabs)[];
  const grids = await batchGet(spreadsheetId, keys.map((k) => `'${TAB_NAMES[k]}'`));
  return Object.fromEntries(keys.map((k, i) => [k, grids[i]])) as CardTabs;
}

const date = (day: string) => new Date(day);

export async function loadCards(db: PrismaClient, tabs: CardTabs) {
  // Parse everything first: a bad tab stores nothing.
  const plan = parseCardPlan(tabs.plan);
  const labour = parseLabour(tabs.labour);
  const spare = parseSpareMen(tabs.spare);
  const need = parseDrumNeed(tabs.need);
  const assembly = parseDrumAssembly(tabs.assembly);
  const stock = parseDrumStock(tabs.stock);
  if (!plan.length) throw new Error("Card plan tab has no rows");

  const versions = [...new Set([plan, labour, spare, need, assembly].flat().map((r) => r.version))];
  if (versions.length !== 1) throw new Error(`The card tabs carry more than one version: ${versions.join(", ")}`);
  const version = versions[0];
  const d0 = plan.map((r) => r.day).sort()[0];
  const parsed = parseVersion(version, d0);

  return db.$transaction(
    async (tx) => {
      // The same version text for the same day 0 is the same issue. (The text carries no year, so it comes back every year.)
      const old = await tx.cardIssue.findUnique({ where: { version_d0: { version, d0: date(d0) } } });
      const last = await tx.cardIssue.aggregate({ where: { issueDate: date(parsed.issueDate) }, _max: { rev: true } });
      // The sheet's version text names the revision; when it does not, take the next number of that date.
      const rev = parsed.rev ?? old?.rev ?? (last._max.rev ?? 0) + 1;
      const data = { version, issueDate: date(parsed.issueDate), rev, d0: date(d0), loadedAt: new Date() };
      // An issue loaded again keeps its id, so links to it keep working; only its rows are replaced.
      const issue = old ? await tx.cardIssue.update({ where: { id: old.id }, data }) : await tx.cardIssue.create({ data });
      const issueId = issue.id;
      if (old) {
        const where = { where: { issueId } };
        await tx.cardPlan.deleteMany(where);
        await tx.cardLabour.deleteMany(where);
        await tx.cardSpareMen.deleteMany(where);
        await tx.cardDrumNeed.deleteMany(where);
        await tx.cardDrumAssembly.deleteMany(where);
        await tx.cardDrumStock.deleteMany(where);
      }
      await tx.cardPlan.createMany({ data: plan.map((r) => ({ ...drop(r), issueId, day: date(r.day) })) });
      await tx.cardLabour.createMany({ data: labour.map((r) => ({ ...drop(r), issueId, day: date(r.day) })) });
      await tx.cardSpareMen.createMany({ data: spare.map((r) => ({ ...drop(r), issueId, day: date(r.day) })) });
      await tx.cardDrumNeed.createMany({ data: need.map((r) => ({ ...drop(r), issueId, usedOn: date(r.usedOn), readyBy: date(r.readyBy) })) });
      await tx.cardDrumAssembly.createMany({
        data: assembly.map((r) => ({ ...drop(r), issueId, assembleBy: date(r.assembleBy), was: r.was ? date(r.was) : null, usedOn: date(r.usedOn) })),
      });
      await tx.cardDrumStock.createMany({ data: stock.map((r) => ({ ...r, issueId })) });

      return {
        issueId,
        version,
        issueDate: parsed.issueDate,
        rev,
        rows: { card_plan: plan.length, card_labour: labour.length, card_spare_men: spare.length, card_drum_need: need.length, card_drum_assembly: assembly.length, card_drum_stock: stock.length },
      };
    },
    { timeout: 60_000, maxWait: 20_000 }, // maxWait: a suspended Neon database takes several seconds to wake
  );
}

/** Every row table of an issue; the version lives on the issue row. */
const drop = <T extends { version: string }>(r: T): Omit<T, "version"> => {
  const copy: Partial<T> = { ...r };
  delete copy.version;
  return copy as Omit<T, "version">;
};

/** A card that cannot be built gives its reason; the other cards are still issued. */
const attempt = async <T>(f: () => Promise<T>): Promise<{ ok: T; problem: null } | { ok: null; problem: string }> => {
  try {
    return { ok: await f(), problem: null };
  } catch (e) {
    return { ok: null, problem: (e as Error).message };
  }
};

export type BuildOptions = {
  now?: Date;
  /** The issuer's text for this version. */
  note?: string;
  /** Who asked for this version: "<user email>" from the cards page, "MCP <email>" from the MCP tool. */
  by?: string;
  /** Club & Run alone is read again; SFG/ERP tables are taken from the newest snapshot as they were, however old (user, 09-Dec-26). */
  clubOnly?: boolean;
  /** As clubOnly, with the SFG/ERP tables of the snapshot in force at this time (user, 11-Dec-26: "a particular date's SFG data"). */
  sfgAt?: Date;
  /** The issuer's name for this version, printed instead of "Production Card No. n" (user, 11-Dec-26). */
  name?: string;
  read?: () => Promise<Grids>; readLabour?: () => Promise<LabourGrids>; readDrums?: () => Promise<DrumGrids> };

/** A sync_runs row for a tab read without error. */
const readOk = (source: string, tab: string, grid: unknown[]) => ({ source, tab, rows: grid.length, ok: true });

/** Settings key: how long the last full sync took, in ms. The Connectors page shows it as the estimate. */
export const LAST_SYNC_MS = "last_sync_ms";
/** Settings key: orders over 99% done in SFG (every stage) or ERP (FG produced) but still open in SFG, kept out of the plan (PPC page). */
export const PPC_ORDERS = "ppc_orders";
export type PpcRow = { prodOrder: string; party: string | null; fgItem: string | null; lowestPct: number; erpPct: number | null; lot: string | null; clubStatus: string | null; left: string[] };

/** Runs `f` and records how long it took: the Connectors page shows it as the estimate. */
async function timed<T>(db: PrismaClient, f: () => Promise<T>) {
  const start = Date.now();
  const r = await f();
  const value = Date.now() - start;
  await db.setting.upsert({ where: { key: LAST_SYNC_MS }, create: { key: LAST_SYNC_MS, value, description: "Duration of the last full sync, ms", updatedBy: "sync" }, update: { value, updatedBy: "sync" } });
  return r;
}

/**
 * Data only: reads the sheets and SFG and stores the source tables (Club & Run, order lines, BOM, stock…). Makes no card.
 * The scheduled job and the Connectors "Sync now" button run this; cards are made only when someone asks (buildCards).
 */
export const syncSources = (db: PrismaClient, { now = new Date(), read = readSources }: Pick<BuildOptions, "now" | "read"> = {}) =>
  timed(db, async () => {
    const { pull } = await sync(db, now, read, "sync");
    return { pulledAt: pull.pulledAt, problem: pull.problem };
  });

/**
 * A new version of the cards, made only on request (cards page button or the MCP tool generate_cards, 30-Nov-26): syncs
 * every source, plans Card 1 from the data as it is at that moment, places the men (Card 2), counts the drums (Cards 3
 * and 4) and stores it all as the next revision with the next Production Card No. Earlier versions are kept as they were.
 */
export const buildCards = (db: PrismaClient, opts: BuildOptions = {}) => timed(db, () => build(db, opts));

/**
 * The tables in force at `at` (sfgAt): SFG/ERP as the snapshot then held them, Club & Run as it is now (as last synced).
 * Writes nothing: the live tables and the snapshot list stay as the last sync left them.
 */
async function fromSnapshot(db: PrismaClient, at: Date) {
  const last = await snapshotAt(db, at);
  if (!last) throw new Error(`Cards not built: no SFG data stored at or before ${at.toISOString()}`);
  const old = last.data as SnapshotData;
  const lots = (await db.kgpLot.findMany()).map((l) => ({ ...l, sentToPlant: l.sentToPlant ?? false }));
  const sfgOrders = old.tables.sfgOrders.map((o) => ({ ...o, orderDate: o.orderDate ? new Date(o.orderDate) : null })); // JSON kept the dates as text
  const tables: Tables = { ...old.tables, sfgOrders, lots, orders: await db.kgpOrder.findMany() };
  return { tables, pull: { pulledAt: last.sfgPulledAt ?? "", problem: null }, snapshotId: last.id };
}

async function sync(db: PrismaClient, now: Date, read: () => Promise<Grids>, trigger: "sync" | "card", clubOnly = false) {
  const grids = await read().catch(async (e) => {
    await db.syncRun.create({ data: { source: "S1 S3 S4 S8 RM", tab: "*", rows: 0, ok: false } });
    throw e;
  });
  // SFG (Data API or clone), when set and readable, replaces the sheets it holds (clone.ts); unreadable = the sheets alone, logged.
  const last = clubOnly ? await db.sourceSnapshot.findFirst({ orderBy: { takenAt: "desc" } }) : null;
  if (clubOnly && !last) throw new Error("Cards not built: no stored SFG data to plan from – run a full sync first");
  const old = last?.data as SnapshotData | undefined;
  const clone = clubOnly ? null : await readSfg().catch(async (e) => {
    await db.syncRun.create({ data: { source: "SFG clone", tab: (e as Error).message.slice(0, 200), rows: 0, ok: false } });
    return null;
  });
  // The sheets no longer give order lines (S8 dropped): without the clone there is nothing to plan from.
  if (!old && !clone && !grids.lines.length) throw new Error("Cards not built: SFG could not be read (SFG_DATA_API_URL). See SFG on the Connectors page.");
  // Club & Run only: the 18-hour rule is not applied; the issue still carries the true SFG pull time.
  const pull = old ? { pulledAt: last!.sfgPulledAt ?? "", problem: null } : pullCheck(clone?.pulledAt ?? grids.readme, now);
  const sheet = parseSources(grids);
  // Every order of Club & Run (sheet and dashboard) is pulled from the clone, P1 HT core orders included (guide v4, 1.1).
  const clubOrders = new Set([...sheet.orders, ...(await db.kgpOrder.findMany({ select: { prodOrder: true } }))].map((o) => o.prodOrder));
  // JSON kept the snapshot's order dates as text.
  const kept = old && { lines: old.tables.lines, bom: old.tables.bom, drums: old.tables.drums, rm: old.tables.rm, via: old.tables.via, sfgOrders: old.tables.sfgOrders.map((o) => ({ ...o, orderDate: o.orderDate ? new Date(o.orderDate) : null })) };
  const tables = await storeSources(db, kept ? { ...sheet, ...kept } : clone ? withClone(sheet, clone, clubOrders) : sheet, pull.pulledAt);
  // Every input as read now, kept for good (Deepak 01-Dec-26, Part 3): a card made from it can always be planned again.
  const snapshotId = await storeSnapshot(db, old ? { ...old, tables } : snapshotData(tables, clone), pull.pulledAt, trigger);
  const ppc = ppcOrders(tables);
  const clubBy = new Map(tables.orders.map((o) => [o.prodOrder, o]));
  const ppcRows: PpcRow[] = tables.sfgOrders
    .filter((o) => ppc.has(o.prodOrder))
    .map((o) => {
      const ls = tables.lines.filter((l) => l.prodOrder === o.prodOrder && l.netQty > 0);
      return {
        prodOrder: o.prodOrder, party: o.party, fgItem: o.fgItem, lowestPct: Math.min(...ls.map((l) => (l.doneQty / l.netQty) * 100)), erpPct: o.fgNet ? ((o.fgDone ?? 0) / o.fgNet) * 100 : null,
        lot: clubBy.get(o.prodOrder)?.lotNo ?? null, clubStatus: clubBy.get(o.prodOrder)?.pendingFrom ?? null,
        left: ls.filter((l) => l.balance > 0.05).map((l) => `${l.stage} ${l.doneQty}/${l.netQty} (${l.balance.toFixed(2)} left)`),
      };
    })
    .sort((a, b) => a.prodOrder.localeCompare(b.prodOrder));
  const ppcValue = { at: pull.pulledAt, rows: ppcRows };
  await db.setting.upsert({ where: { key: PPC_ORDERS }, create: { key: PPC_ORDERS, value: ppcValue, description: "Orders over 99% FG produced, kept out of the plan", updatedBy: "sync" }, update: { value: ppcValue, updatedBy: "sync" } });
  return { tables, pull, snapshotId };
}

async function build(db: PrismaClient, { now = new Date(), note = "", name, by, clubOnly = false, sfgAt, read = readSources, readLabour = readLabourSources, readDrums = readDrumSources }: BuildOptions) {
  // Before any sync: a build of the app older than the rule set in force plans nothing (Card No. 9, 11-Dec-26).
  await assertLatestRuleSet(db);
  const { tables, pull, snapshotId } = sfgAt ? await fromSnapshot(db, sfgAt) : await sync(db, now, read, "card", clubOnly);
  if (sfgAt) note = [note.trim(), `SFG/ERP data of ${pull.pulledAt} (chosen); Club & Run as last synced`].filter(Boolean).join(" – ");
  if (clubOnly) note = [note.trim(), `Club & Run synced only; SFG/ERP balances as of ${pull.pulledAt}`].filter(Boolean).join(" – ");
  if (pull.problem) throw new Error(`Cards not built: ${pull.problem}`);

  // Day 0 = the day after the SFG pull (guide v4, 3); the pull is at most 18 hours old.
  const d0 = addDays((clubOnly ? null : /^\d{4}-\d{2}-\d{2}/.exec(pull.pulledAt)?.[0]) ?? new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10), 1);
  const rules = await latestRules(db);
  // Card No. 3 planner (MD 09-Dec-26): plan.py of KGP_Card_No3_Reference_Logic.zip, ported line for line (lib/cards/no3).
  const plan = planCard3(tables, d0, rules.rules, pull.pulledAt);
  const { rows } = plan;
  if (!plan.periodEnd) throw new Error("Cards not built: the plan has no job lines");
  const notPlanned = plan.notPlanned.map((n) => `${n.orderText}: ${n.reason}`);
  const toConfirm = [...rulesToConfirm(rules.rules), ...plan.toConfirm];
  // The 8 cards (guides v1, 26-Nov-26): their not-planned and to-confirm rows.
  const r2 = await loadR2(db);
  const notPlanned5 = notPlannedRows(plan.notPlanned5, r2);
  const toConfirm5 = toConfirmRows(plan, r2, rules.rules, tables.men);
  const [men, drums, emboss] = await Promise.all([
    attempt(async () => {
      const g = await readLabour();
      // For the Connectors page. S5 is the roster: its tab here is the roster's title, which changes with every revision.
      await db.syncRun.createMany({ data: [readOk("S4", "Machines (labour)", g.machines), readOk("S5", g.rosterName, g.roster), readOk("S6", "Highlighted (Excel data)", g.skill), readOk("S10", "Punch Blocked", g.blocked)] });
      const placed = allocateLabour(rows, g, d0);
      return { ...placed, rosterName: `${g.rosterName} ends ${dMon(placed.rosterEnds)}` };
    }),
    attempt(async () => {
      const g = await readDrums();
      await db.syncRun.createMany({ data: [readOk("S7", "Drum Stock", g.stock)] });
      // Card No. 3 (drum_asm.py): drums for the whole card period, not 15 days.
      return planDrums(rows, g, d0, tables.drums, plan.periodEnd ? Math.round((Date.parse(plan.periodEnd) - Date.parse(d0)) / 86_400_000) + 1 : undefined);
    }),
    // Embossing check (MD 09-Dec-26, E): the register's K / L / M of every order with an outer sheath job on the card.
    attempt(async () => embossingFor(rows.filter((r) => /outer sheath/i.test(r.job ?? "")).map((r) => r.prodOrder), await readEmbossing())),
  ]);
  const embossing = emboss.ok ?? { source: `${EMBOSS_SHEET.name} · ${EMBOSS_SHEET.tab}`, orders: {}, missing: [], problem: emboss.problem ?? undefined };
  // Stored with the issue: two versions with the same fingerprint planned the same cards (the SFG pull time is left out).
  // The 8 cards' extra fields are left out, so the first build after they came does not count as a change.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const oldRows = rows.map(({ customer, cable, jobSpec, change, feeds, ...r }) => r);
  const fingerprint = createHash("sha256").update(JSON.stringify({ d0, rows: oldRows, notPlanned, toConfirm, rules: rules.version, men, drums, halts: plan.halts })).digest("hex");
  return db.$transaction(
    async (tx) => {
      const prev = await tx.cardIssue.findFirst({ orderBy: [{ issueDate: "desc" }, { rev: "desc" }], select: { id: true } });
      const last = await tx.cardIssue.aggregate({ where: { issueDate: date(d0) }, _max: { rev: true } });
      const rev = (last._max.rev ?? 0) + 1;
      const version = `${ddMonYy(d0)} / Rev ${rev}`;
      // Production Card No.: the next number on every card made (guide v4, 3); all four cards of the issue share it.
      const cardNo = ((await tx.cardIssue.aggregate({ _max: { cardNo: true } }))._max.cardNo ?? 0) + 1;
      const issue = await tx.cardIssue.create({
        data: {
          version, issueDate: date(d0), rev, d0: date(d0), s8PulledAt: pull.pulledAt, notPlanned, fingerprint, prevIssueId: prev?.id, issueNote: note.trim(), issuedBy: by ?? null, review: true, rosterName: men.ok?.rosterName, labourProblem: men.problem ?? men.ok?.warning, drumProblem: drums.problem,
          cardNo, cardName: name?.trim() || null, periodEnd: date(plan.periodEnd!), rulesVersion: rules.version, bottleneck: plan.bottleneck, halts: plan.halts, snapshotId, checks: { ...plan.checks, embossing },
        },
      });
      const issueId = issue.id;
      await tx.cardPlan.createMany({ data: rows.map((r) => ({ ...drop(r), issueId, day: date(r.day), materials: r.materials ?? [] })) });
      await tx.cardNotPlanned.createMany({ data: plan.notPlanned.map((n, seq) => ({ ...n, issueId, seq })) });
      await tx.cardToConfirm.createMany({ data: toConfirm.map((text, seq) => ({ text, issueId, seq })) });
      await tx.card5NotPlanned.createMany({ data: notPlanned5.map((n, seq) => ({ ...n, issueId, seq })) });
      await tx.card5ToConfirm.createMany({ data: toConfirm5.map((t, i) => ({ ...t, issueId, seq: i + 1 })) });
      if (men.ok) {
        await tx.cardLabour.createMany({ data: men.ok.labour.map((r) => ({ ...drop(r), issueId, day: date(r.day) })) });
        await tx.cardSpareMen.createMany({ data: men.ok.spare.map((r) => ({ ...drop(r), issueId, day: date(r.day) })) });
      }
      if (drums.ok) {
        await tx.cardDrumNeed.createMany({ data: drums.ok.need.map((r) => ({ ...drop(r), issueId, usedOn: date(r.usedOn), readyBy: date(r.readyBy) })) });
        await tx.cardDrumAssembly.createMany({ data: drums.ok.assembly.map((r) => ({ ...drop(r), issueId, assembleBy: date(r.assembleBy), was: r.was ? date(r.was) : null, usedOn: date(r.usedOn) })) });
        await tx.cardDrumStock.createMany({ data: drums.ok.stock.map((r) => ({ ...r, issueId })) });
      }
      // Rule tables, men per shift and read times as now, so this version always shows as it was made.
      await tx.cardIssue.update({ where: { id: issueId }, data: { frozen: await liveInputs(tx, issue.loadedAt, r2) } });
      return { issueId, version, cardNo, d0, jobLines: rows.length, notPlanned, labourProblem: men.problem ?? men.ok?.warning ?? null, drumProblem: drums.problem };
    },
    { timeout: 60_000, maxWait: 20_000 }, // maxWait: a suspended Neon database takes several seconds to wake
  );
}
