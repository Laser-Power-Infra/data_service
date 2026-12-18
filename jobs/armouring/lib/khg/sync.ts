// npm run khg:sync – loads the Capital Goods Vendor Master (Google Sheet, read only: the app's service account has
// spreadsheets.readonly) into schema khg, the MD's KHG website database (14-Dec-26). The sheet stays the source of truth:
// every run replaces the loaded rows in one transaction; nothing is written to the sheet, nothing is sent.
// The call list and the five subject trackers are not shared with the service account yet (README).
import { google } from "googleapis";
import type { PrismaClient } from "../generated/prisma/client.ts";
import * as P from "./parse.ts";

type Grid = { tab: string; rows: string[][] };

/** Every tab of the sheet, as shown (FORMATTED_VALUE: dates as "20-Oct-2026 15:51"). */
export async function readSheet(spreadsheetId: string): Promise<Grid[]> {
  const key = process.env.GOOGLE_SERVICE_ACCOUNT_KEY?.replace(/\\n/g, "\n");
  if (!key || !process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL) throw new Error("GOOGLE_SERVICE_ACCOUNT_EMAIL / GOOGLE_SERVICE_ACCOUNT_KEY not set");
  const auth = new google.auth.JWT({ email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL, key, scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"] });
  const s = google.sheets({ version: "v4", auth });
  const meta = await s.spreadsheets.get({ spreadsheetId, fields: "sheets.properties.title" });
  const tabs = (meta.data.sheets ?? []).map((x) => x.properties!.title!);
  const r = await s.spreadsheets.values.batchGet({ spreadsheetId, ranges: tabs.map((t) => `'${t.replace(/'/g, "''")}'`), valueRenderOption: "FORMATTED_VALUE" });
  return (r.data.valueRanges ?? []).map((v, i) => ({ tab: tabs[i], rows: (v.values ?? []).map((row) => row.map((c) => String(c ?? ""))) }));
}

const body = (g: Grid | undefined) => (g ? g.rows.slice(1).filter((r) => r.some((c) => c.trim())) : []);
const col = (g: Grid | undefined, name: string) => (g ? g.rows[0]?.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase()) ?? -1 : -1);

export type LoadPlan = {
  categories: string[];
  vendors: Omit<P.VendorRow, "sno" | "what_they_make" | "priority" | "status" | "remarks" | "attrs" | "phoneRefused">[];
  listings: { key: string; tab: string; sno: number | null; what_they_make: string | null; priority: string | null; status: string | null; remarks: string | null; attrs: Record<string, string>; added_by: string }[];
  engineers: Record<string, string | null>[];
  mails: { sno: number; sent_at: string | null; key: string; company: string; sent_to: string; mail_type: string; sent_from: string | null; status: string; gmail_thread_id: string | null; reply_status: string; reply_at: string | null }[];
  rfqNames: string[];
  sites: { name: string; site: string | null; on: string | null; by: string | null }[];
  rfq: Record<string, unknown>[];
  prices: { gmail_thread_id: string; item: string; qty: number; rate_each: number }[];
  quotations: Record<string, unknown>[];
  signatures: Record<string, unknown>[];
  pending: Record<string, unknown>[];
  checklist: Record<string, unknown>[];
  calls: Record<string, unknown>[];
  alerts: Record<string, unknown>[];
  skipped: Record<string, number>;
};

/** Pure: the sheet's tabs → the rows to load, and what was skipped and why (counted, shown on the page). */
export function planLoad(grids: Grid[]): LoadPlan {
  const by = new Map(grids.map((g) => [g.tab, g]));
  const skipped: Record<string, number> = {};
  const skip = (why: string) => (skipped[why] = (skipped[why] ?? 0) + 1);

  // Vendors: one row per company over every vendor tab (first non-blank value of each field wins), one listing per tab.
  const vendors = new Map<string, LoadPlan["vendors"][number]>();
  const listings: LoadPlan["listings"] = [];
  const categories: string[] = [];
  for (const g of grids.filter((x) => P.isVendorTab(x.tab))) {
    categories.push(g.tab);
    const headers = g.rows[0] ?? [];
    const seen = new Set<string>();
    for (const row of body(g)) {
      const v = P.vendorRow(headers, row);
      if (!v) {
        skip("vendor row without a company");
        continue;
      }
      if (v.phoneRefused) skip("IndiaMART call-forward phone not stored (kept in the listing's columns)");
      const key = P.companyKey(v.company);
      if (seen.has(key)) {
        skip("same company twice in one vendor tab");
        continue;
      }
      seen.add(key);
      const { sno, what_they_make, priority, status, remarks, attrs, ...rest } = v;
      const full: Record<string, unknown> = { ...rest };
      delete full.phoneRefused;
      const vendor = full as LoadPlan["vendors"][number];
      const old = vendors.get(key) as Record<string, unknown> | undefined;
      if (!old) vendors.set(key, vendor);
      else for (const k of Object.keys(full)) if ((old[k] === null || old[k] === "") && full[k]) old[k] = full[k];
      listings.push({ key, tab: g.tab, sno, what_they_make, priority, status, remarks, attrs, added_by: v.added_by });
    }
  }

  const eng = by.get("Extruder Service Engineers");
  const e = (n: string) => col(eng, n);
  const engineers = body(eng)
    .filter((r) => P.textOf(r[e("Name")]))
    .map((r) => ({
      name: P.textOf(r[e("Name")]), city: P.textOf(r[e("City")]), state: P.textOf(r[e("State")]), last_company: P.textOf(r[e("Current / last company")]),
      skills: P.textOf(r[e("Skills – extruder related (as stated by them)")]), experience: P.textOf(r[e("Experience")]), phone: P.phoneOf(r[e("Phone")]),
      email: P.textOf(r[e("Email")]), profile_url: P.textOf(r[e("Source / profile link")]), fit: P.textOf(r[e("Fit for our CCV extruder job")]),
      remarks: P.textOf(r[e("Remarks")]), added_by: P.addedBy(r[e("Added by")]),
    }));

  // Mail Log (written by n8n only). The Gmail thread id is the key; a repeated thread keeps its first row.
  const ml = by.get("Mail Log");
  const m = (n: string) => col(ml, n);
  const threads = new Set<string>();
  const mails: LoadPlan["mails"] = [];
  body(ml).forEach((r) => {
    const company = P.textOf(r[m("Company")]), sentTo = P.textOf(r[m("Sent to")]), type = P.textOf(r[m("Mail type")]);
    if (!company || !sentTo || !type) return void skip("Mail Log row without company, address or mail type");
    let tid = P.textOf(r[m("Gmail thread ID")]);
    if (tid && threads.has(tid)) {
      skip("Mail Log row repeating a thread id (first row kept)");
      tid = null;
      return;
    }
    if (tid) threads.add(tid);
    const reply = P.replyOf(r[m("Reply status")]);
    const replyCol = (ml?.rows[0] ?? []).findLastIndex((h) => h.trim() === "Date & time");
    mails.push({
      sno: mails.length + 1, sent_at: P.istTime(r[m("Date & time (IST)")]), key: P.companyKey(company), company, sent_to: sentTo, mail_type: type,
      sent_from: P.textOf(r[m("Sent from")]), status: P.textOf(r[m("Status")]) ?? "Sent", gmail_thread_id: tid, reply_status: reply.status, reply_at: reply.at ?? (replyCol >= 0 ? P.istTime(r[replyCol]) : null),
    });
  });
  const rfqNames = [...new Set(mails.map((x) => x.mail_type).filter((t) => /^RFQ\s*[–-]\s*/.test(t)))];

  const rs = by.get("App – Requirement Site");
  const sites = body(rs)
    .filter((r) => P.textOf(r[0]))
    .map((r) => ({ name: r[0].trim(), site: P.plantSite(r[1]), on: P.istDate(r[2]), by: P.textOf(r[3]) }));

  const known = (t: string | null) => !!t && threads.has(t);
  const rv = by.get("App – RFQ Vendors");
  const prices: LoadPlan["prices"] = [];
  const rfq = body(rv).flatMap((r) => {
    const t = P.textOf(r[0]);
    if (!known(t)) return skip("RFQ Vendors row whose thread is not in the Mail Log"), [];
    const seenItem = new Set<string>();
    for (const p of P.itemPrices(r[12])) {
      if (seenItem.has(p.item)) skip("item priced twice in one offer (first kept)");
      else {
        seenItem.add(p.item);
        prices.push({ gmail_thread_id: t!, item: p.item, qty: p.qty, rate_each: p.rate });
      }
    }
    return [{ gmail_thread_id: t, our_status: P.textOf(r[3]), offer_price: P.numberOf(r[4]), next_action: P.textOf(r[5]), remarks: P.textOf(r[6]), updated_on: P.istTime(r[7]), updated_by: P.textOf(r[8]), last_reminder_sent: P.istTime(r[9]), delivery_period: P.textOf(r[10]), payment_terms: P.textOf(r[11]), representative: P.textOf(r[13]) }];
  });
  const quotations = body(by.get("App – Quotations")).flatMap((r) =>
    known(P.textOf(r[0])) ? [{ gmail_thread_id: r[0].trim(), file_name: P.textOf(r[3]), file_link: P.textOf(r[4]), received_on: P.istTime(r[5]), from_addr: P.textOf(r[6]), pdf_text_start: P.textOf(r[7]) }] : (skip("Quotation whose thread is not in the Mail Log"), []),
  );
  const sigSeen = new Set<string>();
  const signatures = body(by.get("App – Vendor Contacts")).flatMap((r) => {
    const t = P.textOf(r[0]);
    if (!known(t)) return skip("Vendor contact whose thread is not in the Mail Log"), [];
    if (sigSeen.has(t!)) return skip("Vendor contact repeated for a thread (first kept)"), [];
    sigSeen.add(t!);
    return [{ gmail_thread_id: t, company: P.textOf(r[1]), from_addr: P.textOf(r[2]), mail_text_end: P.textOf(r[3]) }];
  });

  const pi = by.get("App – Pending Items");
  const pending = body(pi).flatMap((r) => {
    const id = P.textOf(r[0]);
    const ptype = P.enumOf(P.PENDING_TYPE, r[8]);
    if (!id || !/^P\d+$/.test(id)) return skip("Pending row without a P-number"), [];
    if (!ptype) return skip("Pending row with a type outside the three types"), [];
    const md = P.textOf(r[12]);
    const tid = P.threadIn(r[5]);
    const note = [P.textOf(r[5]), md && `MD decision: ${md}`].filter(Boolean).join("\n") || null;
    const drafts = `${r[9] ?? ""}\n${r[10] ?? ""}`;
    return [{
      pending_id: id, title: P.textOf(r[1]) ?? id, vendor: P.textOf(r[2]), rfq: P.textOf(r[3]), status: P.pendingStatus(r[4]), decision_note: note,
      updated_on: P.istTime(r[6]), subject: P.textOf(r[7]), ptype, mail_draft: P.textOf(r[9]), whatsapp_draft: P.textOf(r[10]),
      send_choice: P.enumOf(P.SEND_CHOICE, r[11]), md_decision: P.mdDecision(r[12]), md_suggestion: P.textOf(r[13]),
      gmail_thread_id: known(tid) ? tid : null, needs_md_input: /needs md input/i.test(note ?? "") || /\[MD INPUT/i.test(drafts),
    }];
  });
  const checklist = body(by.get("App – MD Checklist")).flatMap((r) => {
    const id = P.textOf(r[0]);
    const part = P.enumOf(P.CHECKLIST_PART, r[1]);
    if (!id || !/^[GR]\d+$/.test(id) || !part || !P.textOf(r[2])) return skip("MD Checklist row without a G/R id, part or item"), [];
    return [{ item_id: id, part, item: P.textOf(r[2]), subject: P.textOf(r[3]), item_date: P.istDate(r[4]), ticked: /^yes/i.test(String(r[5] ?? "")), ticked_on: P.istTime(r[6]), note: P.textOf(r[7]) }];
  });
  const calls = body(by.get("App – Call Log")).flatMap((r) => {
    const t = P.textOf(r[1]);
    const result = P.enumOf(P.CALL_RESULT, r[5]);
    if (!known(t) || !result || !P.textOf(r[8])) return skip("Call Log row without a known thread, a result or the caller"), [];
    return [{ logged_at: P.istTime(r[0]), gmail_thread_id: t, phone_called: P.textOf(r[4]), result, promised_date: P.istDate(r[6]), vendor_said: P.textOf(r[7]), called_by: P.textOf(r[8]), copied_to_master: P.istTime(r[9]) }];
  });
  const alerts = body(by.get("App – Alerts")).flatMap((r) =>
    P.textOf(r[2]) ? [{ at: P.istTime(r[0]), atype: P.textOf(r[1]) ?? "Alert", message: P.textOf(r[2]), source: P.textOf(r[3]) ?? "Sheet" }] : [],
  );

  return { categories, vendors: [...vendors.values()], listings, engineers, mails, rfqNames, sites, rfq, prices, quotations, signatures, pending, checklist, calls, alerts, skipped };
}

type Tx = Pick<PrismaClient, "$executeRawUnsafe" | "$queryRawUnsafe">;
const json = (x: unknown) => JSON.stringify(x);
/** INSERT … SELECT FROM jsonb_to_recordset($1): one statement per table, values always bound. */
const load = (tx: Tx, sql: string, rows: unknown[]) => (rows.length ? tx.$executeRawUnsafe(sql, json(rows)) : Promise.resolve(0));

/** Replaces the loaded rows of schema khg with the sheet's, in one transaction; triggers that log or add rows are paused. */
export async function syncCapitalGoods(db: PrismaClient, grids: Grid[]) {
  const p = planLoad(grids);
  const triggered = ["rfq_vendor", "pending_item", "md_checklist", "requirement"];
  await db.$transaction(
    async (tx) => {
      for (const t of triggered) await tx.$executeRawUnsafe(`ALTER TABLE khg.${t} DISABLE TRIGGER USER`);
      for (const t of ["rfq_item_price", "rfq_vendor", "quotation", "vendor_signature", "call_log", "md_checklist", "pending_item", "mail_log", "vendor_listing", "service_engineer", "vendor", "alert"])
        await tx.$executeRawUnsafe(`DELETE FROM khg.${t}`);
      await load(tx, `INSERT INTO khg.vendor_category (tab_name) SELECT t FROM jsonb_array_elements_text($1::jsonb) t ON CONFLICT (tab_name) DO NOTHING`, p.categories);
      await load(
        tx,
        `INSERT INTO khg.vendor (company, city, state, country, phone, email, website, contact_person, address, source_url, found_via, added_by)
         SELECT company, city, state, country, phone, email, website, contact_person, address, source_url, found_via, added_by::khg.added_by_t
         FROM jsonb_to_recordset($1::jsonb) AS x(company text, city text, state text, country text, phone text, email text, website text, contact_person text, address text, source_url text, found_via text, added_by text)`,
        p.vendors,
      );
      await load(
        tx,
        `INSERT INTO khg.vendor_listing (vendor_id, category_id, sno, what_they_make, priority, status, remarks, attrs, added_by)
         SELECT v.vendor_id, c.category_id, x.sno, x.what_they_make, x.priority, x.status, x.remarks, coalesce(x.attrs, '{}'), x.added_by::khg.added_by_t
         FROM jsonb_to_recordset($1::jsonb) AS x(key text, tab text, sno int, what_they_make text, priority text, status text, remarks text, attrs jsonb, added_by text)
         JOIN khg.vendor v ON lower(regexp_replace(v.company,'[^a-zA-Z0-9]','','g')) = x.key
         JOIN khg.vendor_category c ON c.tab_name = x.tab`,
        p.listings,
      );
      await load(
        tx,
        `INSERT INTO khg.service_engineer (name, city, state, last_company, skills, experience, phone, email, profile_url, fit, remarks, added_by)
         SELECT name, city, state, last_company, skills, experience, phone, email, profile_url, fit, remarks, added_by::khg.added_by_t
         FROM jsonb_to_recordset($1::jsonb) AS x(name text, city text, state text, last_company text, skills text, experience text, phone text, email text, profile_url text, fit text, remarks text, added_by text)`,
        p.engineers,
      );
      // An RFQ mail type the requirement list does not have yet becomes a requirement (name = the text after "RFQ – ").
      await load(
        tx,
        `INSERT INTO khg.requirement (name, mail_type) SELECT regexp_replace(t, '^RFQ\\s*[–-]\\s*', ''), t FROM jsonb_array_elements_text($1::jsonb) t
         WHERE NOT EXISTS (SELECT 1 FROM khg.requirement r WHERE r.mail_type = t) ON CONFLICT DO NOTHING`,
        p.rfqNames,
      );
      await load(
        tx,
        `INSERT INTO khg.requirement (name, plant_site, site_updated_on, site_updated_by)
         SELECT name, site, on_::date, by_ FROM jsonb_to_recordset($1::jsonb) AS x(name text, site text, on_ text, by_ text)
         ON CONFLICT (name) DO UPDATE SET plant_site = EXCLUDED.plant_site, site_updated_on = EXCLUDED.site_updated_on, site_updated_by = EXCLUDED.site_updated_by`,
        p.sites.map((s) => ({ name: s.name, site: s.site, on_: s.on, by_: s.by })),
      );
      await load(
        tx,
        `INSERT INTO khg.mail_log (sno, sent_at, vendor_id, company, sent_to, mail_type, requirement_id, sent_from, status, gmail_thread_id, reply_status, reply_at)
         SELECT x.sno, x.sent_at::timestamptz, v.vendor_id, x.company, x.sent_to, x.mail_type, r.requirement_id, coalesce(x.sent_from, 'purchase3@laserpowerinfra.com'), x.status,
                x.gmail_thread_id, x.reply_status::khg.reply_status_t, x.reply_at::timestamptz
         FROM jsonb_to_recordset($1::jsonb) AS x(sno int, sent_at text, key text, company text, sent_to text, mail_type text, sent_from text, status text, gmail_thread_id text, reply_status text, reply_at text)
         LEFT JOIN khg.vendor v ON lower(regexp_replace(v.company,'[^a-zA-Z0-9]','','g')) = x.key
         LEFT JOIN khg.requirement r ON r.mail_type = x.mail_type`,
        p.mails,
      );
      await tx.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('khg.mail_log','sno'), greatest(1, (SELECT coalesce(max(sno), 1) FROM khg.mail_log)))`);
      await load(
        tx,
        `INSERT INTO khg.rfq_vendor (gmail_thread_id, our_status, offer_price, next_action, remarks, delivery_period, payment_terms, representative, last_reminder_sent, updated_on, updated_by)
         SELECT gmail_thread_id, our_status, offer_price, next_action, remarks, delivery_period, payment_terms, representative, last_reminder_sent::timestamptz, coalesce(updated_on::timestamptz, now()), updated_by
         FROM jsonb_to_recordset($1::jsonb) AS x(gmail_thread_id text, our_status text, offer_price numeric, next_action text, remarks text, delivery_period text, payment_terms text, representative text, last_reminder_sent text, updated_on text, updated_by text)
         ON CONFLICT (gmail_thread_id) DO NOTHING`,
        p.rfq,
      );
      await load(
        tx,
        `INSERT INTO khg.rfq_item_price (gmail_thread_id, item, qty, rate_each) SELECT x.gmail_thread_id, x.item, x.qty, x.rate_each
         FROM jsonb_to_recordset($1::jsonb) AS x(gmail_thread_id text, item text, qty numeric, rate_each numeric) JOIN khg.rfq_vendor USING (gmail_thread_id) ON CONFLICT DO NOTHING`,
        p.prices,
      );
      await load(
        tx,
        `INSERT INTO khg.quotation (gmail_thread_id, file_name, file_link, received_on, from_addr, pdf_text_start)
         SELECT gmail_thread_id, file_name, file_link, received_on::timestamptz, from_addr, pdf_text_start
         FROM jsonb_to_recordset($1::jsonb) AS x(gmail_thread_id text, file_name text, file_link text, received_on text, from_addr text, pdf_text_start text)`,
        p.quotations,
      );
      await load(
        tx,
        `INSERT INTO khg.vendor_signature (gmail_thread_id, company, from_addr, mail_text_end)
         SELECT gmail_thread_id, company, from_addr, mail_text_end FROM jsonb_to_recordset($1::jsonb) AS x(gmail_thread_id text, company text, from_addr text, mail_text_end text)`,
        p.signatures,
      );
      await load(
        tx,
        `INSERT INTO khg.pending_item (pending_id, title, vendor_id, requirement_id, subject_code, ptype, status, gmail_thread_id, needs_md_input, decision_note, mail_draft, whatsapp_draft, send_choice, md_decision, md_suggestion, updated_on)
         SELECT x.pending_id, x.title, v.vendor_id, r.requirement_id, r.subject_code, x.ptype::khg.pending_type_t, x.status::khg.pending_status_t, x.gmail_thread_id, x.needs_md_input,
                x.decision_note, x.mail_draft, x.whatsapp_draft, x.send_choice::khg.send_choice_t, x.md_decision::khg.md_decision_t, x.md_suggestion, coalesce(x.updated_on::timestamptz, now())
         FROM jsonb_to_recordset($1::jsonb) AS x(pending_id text, title text, vendor text, rfq text, status text, decision_note text, updated_on text, subject text, ptype text, mail_draft text,
                whatsapp_draft text, send_choice text, md_decision text, md_suggestion text, gmail_thread_id text, needs_md_input boolean)
         LEFT JOIN khg.vendor v ON lower(regexp_replace(v.company,'[^a-zA-Z0-9]','','g')) = lower(regexp_replace(coalesce(x.vendor,''),'[^a-zA-Z0-9]','','g'))
         LEFT JOIN khg.requirement r ON lower(r.name) = lower(x.rfq)
         ON CONFLICT (pending_id) DO NOTHING`,
        p.pending,
      );
      await load(
        tx,
        `INSERT INTO khg.md_checklist (item_id, part, item, subject, item_date, ticked, ticked_on, note)
         SELECT item_id, part::khg.checklist_part_t, item, subject, coalesce(item_date::date, current_date), ticked, ticked_on::timestamptz, note
         FROM jsonb_to_recordset($1::jsonb) AS x(item_id text, part text, item text, subject text, item_date text, ticked boolean, ticked_on text, note text) ON CONFLICT (item_id) DO NOTHING`,
        p.checklist,
      );
      await load(
        tx,
        `INSERT INTO khg.call_log (logged_at, gmail_thread_id, phone_called, result, promised_date, vendor_said, called_by, copied_to_master)
         SELECT coalesce(logged_at::timestamptz, now()), gmail_thread_id, phone_called, result::khg.call_result_t, promised_date::date, vendor_said, called_by, copied_to_master::timestamptz
         FROM jsonb_to_recordset($1::jsonb) AS x(logged_at text, gmail_thread_id text, phone_called text, result text, promised_date text, vendor_said text, called_by text, copied_to_master text)`,
        p.calls,
      );
      await load(
        tx,
        `INSERT INTO khg.alert (at, atype, message, source) SELECT coalesce(at::timestamptz, now()), atype, message, source FROM jsonb_to_recordset($1::jsonb) AS x(at text, atype text, message text, source text)`,
        p.alerts,
      );
      for (const t of triggered) await tx.$executeRawUnsafe(`ALTER TABLE khg.${t} ENABLE TRIGGER USER`);
      const counts = {
        vendors: p.vendors.length, listings: p.listings.length, engineers: p.engineers.length, mails: p.mails.length, rfq: p.rfq.length, prices: p.prices.length,
        quotations: p.quotations.length, signatures: p.signatures.length, pending: p.pending.length, checklist: p.checklist.length, calls: p.calls.length, alerts: p.alerts.length,
      };
      await tx.$executeRawUnsafe(`INSERT INTO khg.sync_log (source, counts, skipped) VALUES ('Capital Goods Vendor Master', $1::jsonb, $2::jsonb)`, json(counts), json(p.skipped));
    },
    { timeout: 180_000, maxWait: 30_000 },
  );
  return { counts: { vendors: p.vendors.length, listings: p.listings.length, mails: p.mails.length, rfq: p.rfq.length, pending: p.pending.length, checklist: p.checklist.length, alerts: p.alerts.length }, skipped: p.skipped };
}
