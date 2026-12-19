// golden.json "attachments" -> "batch" and "sizes": armouring 1bc8bba's syncSmartsheetAttachments (a real run, which
// upserts 1000 rows a statement) given a made-up Smartsheet and a database that only keeps each statement. No network.
//   docker run --rm --network none -v "<this folder>:/work" --entrypoint node arm-old:1bc8bba /work/batch.mjs
// prints {"batch": ..., "sizes": ...}, to be put under golden.json "attachments".
import { readFileSync } from "node:fs";
const { syncSmartsheetAttachments } = await import("/app/jobs/armouring/lib/tender/smartsheet-attachments.ts");
const g = JSON.parse(readFileSync("/work/golden.json", "utf8")).attachments;

const run = async (lists, dbRows) => {
  const statements = [];
  const get = async (p) => {
    const m = /^\/sheets\/(\d+)\/(attachments|discussions)/.exec(p);
    if (m[2] === "discussions") return g.discussions;
    if (!(m[1] in lists)) throw new Error(`Smartsheet 404 on ${p}: Not Found`);
    return { data: lists[m[1]], totalPages: 1 };
  };
  const db = { query: async (t, p) => {
    if (/^\s*SELECT/.test(t)) return { rows: dbRows };
    statements.push({ sql: t, params: p });
    return { rows: p[0].map((_, i) => ({ inserted: i % 2 === 0 })) }; // every other row counts as new
  } };
  return { statements, result: await syncSmartsheetAttachments(db, { get }) };
};

// the fixture's list, with its first attachment listed again later with other values
const extra = { id: 9001, name: "spec v2.pdf", attachmentType: "FILE", parentType: "ROW", parentId: 1001, sizeInKb: 1.5, createdAt: "2026-12-02T10:00:00Z", createdBy: { name: "B" } };
const batch = { extra, ...(await run({ [g.sheetId]: [...g.list, extra] }, g.dbRows)) };

// 1, 1000 and 1001 different ids on three sheets, each with its first id listed again at the end
const make = (n) => [...Array.from({ length: n }, (_, i) => ({ id: 20000 + i, name: `n${i}`, attachmentType: "FILE", parentType: "ROW", parentId: 1001 })),
  { id: 20000, name: "again", attachmentType: "FILE", parentType: "ROW", parentId: 1001 }];
const s = await run({ "5621905471000452": make(1), "5887687107235716": make(1000), "7785205806092164": make(1001) }, [{ row_id: "1001", docket_no: "ENQ-1", item_id: 7 }]);
const sizes = {
  result: s.result,
  statements: s.statements.map((x) => ({ len: x.params[0].length, first: x.params.map((c) => c[0]), last: x.params.map((c) => c[c.length - 1]), sameSql: x.sql === batch.statements[0].sql })),
};
console.log(JSON.stringify({ batch, sizes }));
