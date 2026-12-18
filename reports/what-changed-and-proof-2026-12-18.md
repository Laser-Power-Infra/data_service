# What changed in the scripts, and why you can rely on the Rust versions
18 Dec 2026. Plain-language account of every change since the Rust rewrite began, per script, with the evidence.

## 1. The story in seven steps
1. **Copy.** The 16 Node sync scripts were copied unchanged into this service, so one runner can start them and record each run.
2. **Rewrite.** Each script was rewritten in Rust next to the Node one (the `-rs` jobs), following the same steps and the same wording of messages. Every script has a **dry run**: it reads everything for real but writes nothing, and instead lists each write it *would* do in a report file.
3. **Compare.** The runner can compare the Node report with the Rust report, line by line. If they match, the two scripts would do the same thing. The workflow (README): copy, rewrite, dry run both, compare, retire.
4. **Rust could not connect (all 16).** The database address had a setting that Node ignores and Rust obeyed. Fixed in one shared place (`jobs/base/src/db.rs`). It only affected connecting, not what the jobs do.
5. **Laser, psql, and two dry-run holes.** Laser crashed in dry runs (both versions) and supply needed a tool missing from the image: both fixed. While there I found that the Node dry-run hook let two kinds of statement through that really change the database (an ID-counter reset, and one form of update). It now reports and skips them. One of them, the khg-sync counter reset, really ran in earlier Node dry runs.
6. **Measure.** CPU and memory were measured per script (no behaviour change).
7. **Memory cuts.** Rust jobs now hold less data in memory at once (details per script below). The sum of peaks fell from 4,449 MB to about 2,000 MB.

## 2. What each script does and what changed in it
Changes shared by every Rust script: (a) the connection fix; (b) database reads arrive one row at a time instead of being held twice; (c) Google Sheets data is moved, not copied; (d) in a dry run, each planned write is no longer copied twice. None of these change what is read or written, only how much is held in memory.

| Script | What it does | Changes since the rewrite | Effect on output |
|---|---|---|---|
| dhulagori-sync | Poly Park ERP and grid production into the Dhulagori tables | Reads only the 9 and 12 columns it uses; frees unneeded rows early | None (17,536 writes identical) |
| delivery-sheet-sync | Transporter delivery sheet onto existing deliveries | Shared changes only | None (45,918 writes identical) |
| khg-sync | Vendor master and trackers (sheets) into the KHG schema | Reports its ID-counter reset in a dry run instead of hiding it | Dry report gains one line, now on both sides |
| polypark-sync | Poly Park orders and cards from the SFG API | Shared changes only | None (2,081 writes identical) |
| cards-sync | Card sources into the cards tables | Shared changes only | None apart from the stopwatch value |
| flow-sync | The Business Flow tables from ERP dumps, dashboard, mail, sheets | Rows moved instead of cloned; unused columns dropped while reading; the old table no longer loaded three times; no duplicate key set | None (13,141 writes identical) |
| tender-smartsheet | Smartsheet enquiries, tenders and attachments | Only the fields it uses are kept per cell; pages moved not cloned; attachments slimmed | None |
| tender-gsheets | Google Sheet tabs into snapshots and typed tables | Tabs moved not copied; header names shared; each tab freed after use | None apart from live sheet growth |
| tender-supply | Supply history from the tender executive database | Reads row by row instead of one huge text; the tool `psql` added to the image for the Node version | None (same counts: 40,160 / 3,594 / 905) |
| tender-laser | What laser-tender holds that armouring lacks | Dry run no longer crashes; reports its ID-counter reset; counts show 0 in a dry run | Dry run now completes (35 planned writes, identical) |
| tender-logistics | ERP logistics tables | Shared changes only | None |
| tender-costing | Costing sheet links | Shared changes only | None |
| smartsheet-attachments | Attachment links onto tender rows | Shared changes only, plus the tender-smartsheet slimming of attachments | None |
| master-sheets | Power BI master sheet tabs | Shared changes only | None (25,102 writes identical) |
| drum-stock-sync | ERP drum stock and production, then drum indents | Handles each ERP row as it arrives instead of holding the 120,000-row table; writes in chunks of 2,000 | None (2,164 writes identical) |
| order-chain | Sales chain, items, spool lots, BOMs, costs, PV sheet | Reads only needed columns; parses each table, then frees it | None (75,172 writes identical, same error) |

## 3. The proof
**Method.** On the final image, every pair was run as a dry run: the Node script first, the Rust script right after, against the same live sources. The two reports (every planned write and every printed line) were compared line by line, ignoring only elapsed-time text. The reports are the whole input-to-output record: each planned write holds the exact table, key and values.

| Script | Planned writes (Node / Rust) | Printed lines | Exit code | Same? |
|---|---|---|---|---|
| dhulagori-sync | 17,536 / 17,536 | 1 / 1 | 0 / 0 | identical |
| delivery-sheet-sync | 45,918 / 45,918 | 32 / 32 | 0 / 0 | identical |
| khg-sync | 37 / 37 | 2 / 2 | 0 / 0 | identical |
| polypark-sync | 2,081 / 2,081 | 1 / 1 | 0 / 0 | identical |
| cards-sync | 1,110 / 1,110 | 1 / 1 | 0 / 0 | see note |
| flow-sync | 13,141 / 13,141 | 10 / 10 | 0 / 0 | identical |
| tender-smartsheet | 0 / 0 | 4 / 4 | 0 / 0 | identical |
| tender-supply | 0 / 0 | 2 / 2 | 0 / 0 | identical |
| tender-laser | 35 / 35 | 1 / 1 | 0 / 0 | identical |
| tender-logistics | 0 / 0 | 2 / 2 | 0 / 0 | identical |
| tender-costing | 0 / 0 | 2 / 2 | 0 / 0 | identical |
| smartsheet-attachments | 0 / 0 | 1 / 1 | 0 / 0 | identical |
| master-sheets | 25,102 / 25,102 | 1 / 1 | 0 / 0 | identical |
| drum-stock-sync | 2,164 / 2,164 | 3 / 3 | 0 / 0 | identical |
| order-chain | 75,172 / 75,172 | 1 / 1 | 1 / 1 | identical |
| tender-gsheets | 0 / 0 | 4 / 4 | 0 / 0 | see note |


Notes on the exceptions:
- **cards-sync**: 1 line differs: the stored "duration of the last sync" (5,997 vs 5,611 ms). It is a stopwatch value, so it can never match. The other 1,109 lines are identical.
- **flow-sync**: shown for the Rust-then-Node run, which is identical. In the Node-then-Rust run, 2 lines differed because a quotation was entered in the live data between the two runs (see below).
- **tender-gsheets**: 1 number differs: a live sheet grew (8,225 / 8,226 / 8,227 rows, in run order). Everything else is identical. Its planned-write count is 0 because this script only counts in a dry run.
- **order-chain**: both stop at the same Google permission error, after the same 75,172 planned writes, with exit code 1 on both sides.
- **tender-laser**: the counts inside its printed result are 0 in a dry run, in both versions.
- Scripts showing 0 planned writes (tender-smartsheet, tender-supply, tender-logistics, tender-costing, smartsheet-attachments) print their counts instead; those printed lines are identical.

**The two live-data cases, checked a second way.**
- flow-sync: Node then Rust gave 2 differing lines (a quotation dated today appeared in the later run). Run again in the other order (Rust then Node), the two reports were identical. Two Node runs compared with each other also differed (6 and 16 lines), so live data really moves between runs.
- tender-gsheets: a live sheet grew by one row per run (8,225, then 8,226, then 8,227). Node and Rust always agree apart from that one number, in whichever order they run.

**Fixed-input tests.** Besides live data, each rewritten script is tested against saved input and the saved Node output for it ("golden" files: the Node script's real answers to fixed inputs). 134 tests pass; 3 are skipped because they need a live database. Per script: cards-sync 16, delivery-sheet-sync 2, dhulagori-sync 2, drum-stock-sync 7, flow-sync 18, khg-sync 12, master-sheets 5, order-chain 13, polypark-sync 14, tender-smartsheet 14, tender-steps (gsheets, supply, laser, logistics, costing) 21, shared code 10.

## 4. Known differences the Rust versions have on purpose
- Left out, as the Node script also leaves them out of its sync path: the order-chain mail relink; polypark transfer challans; cards-sync builds no PDFs; `armouring-tender-after-smartsheet` is not rewritten (it is not data sync).
- Date reading: Rust reads the date spellings the feeds use today. Unusual spellings that Node (V8) would accept are not read (tender-smartsheet, polypark, tender-steps). Rust sorts text by code, Node by locale (order-chain), which agrees for the day-style keys it sorts.
- A few Node error messages for oddly broken JSON are worded by Rust instead of V8.
- Laser dry-run counts show 0 in both.

## 5. What this does not prove
- **Real runs.** Every run so far was a dry run. The write side (the SQL that really changes the database) is proven only by the reports of what would be written and by the tests, not by a real run on a copy of the database.
- **Data we have not seen.** The comparison covers today's live data. A rare case (an odd date, a special character) that is not in today's data is covered only by the tests.
- **Six scripts report counts, not each write.** In a dry run, tender-smartsheet, tender-gsheets, tender-supply, tender-logistics, tender-costing and smartsheet-attachments print how many rows they would add or change, and do not list each one. For these, the proof is that the counts and every printed line match, plus the tests. The exact values they would write are not compared row by row.
- **order-chain** stops at a Google permission error in both versions, so the steps after it are not compared until the sheet is shared with the service account.
- **Dry runs read live sources**, so the comparison is only as clean as how little the data moved between the two runs. Two sources moved slightly; both are explained above.

## 6. Run it yourself
```
curl -X POST "http://localhost:8080/jobs/armouring-khg-sync/run?dry=1&wait=1"
curl -X POST "http://localhost:8080/jobs/armouring-khg-sync-rs/run?dry=1&wait=1"
curl "http://localhost:8080/compare/armouring-khg-sync"
```
Every run needs `?dry=1`. The runner's own compare still flags elapsed-time text as a difference (the open `volatile()` decision in `src/compare.rs`).
