# Memory optimisation of the Rust jobs, 18 Dec 2026

Peak process memory in dry runs (same sampler as the resource report), one job at a time. "After" is the rebuilt image. All runs were dry runs.

| Job | Node MB | Rust MB before | Rust MB after | Change |
|---|---|---|---|---|
| flow-sync | 971 | 941 | 647 | -31% |
| tender-gsheets | 604 | 860 | 197 | -77% |
| tender-supply | 307 | 218 | 60 | -72% |
| dhulagori-sync | 415 | 475 | 197 | -59% |
| drum-stock-sync | 459 | 425 | 3 | -99% |
| tender-smartsheet | 516 | 440 | 79 | -82% |
| order-chain | 583 | 454 | 195 | -57% |
| cards-sync (not edited) | 358 | 84 | 84 | 0% |
| tender-laser (not edited) | 310 | 85 | 79 | -7% |
| tender-logistics (not edited) | 235 | 9 | 10 | 11% |
| tender-costing (not edited) | 244 | 11 | 10 | -9% |
| smartsheet-attachments (not edited) | 162 | 46 | 46 | 0% |
| master-sheets (not edited) | 312 | 33 | 31 | -6% |
| polypark-sync (not edited) | 445 | 124 | 123 | -1% |
| khg-sync (not edited) | 268 | 12 | 12 | 0% |
| delivery-sheet-sync (not edited) | 442 | 232 | 216 | -7% |

**Sum of peaks, all 16 jobs:** 4449 MB before, 1989 MB after.

## What was changed
- **Shared (every job):** database reads now arrive one row at a time instead of being held twice; Google Sheets cells are moved out of the response instead of copied; dry-run writes no longer copy each row twice; a new table reader (`read_table_cols`) keeps only the columns a job names.
- **Per job:** flow-sync (rows passed by value and moved instead of cloned, unused columns dropped while reading, no duplicate key set), tender-gsheets (tabs moved not cloned, shared header names, tabs freed after use), tender-supply (rows stringified as they are read), dhulagori-sync and drum-stock-sync (only needed columns kept while reading), tender-smartsheet (pages taken not cloned, sheets not kept whole), order-chain (only needed columns, raw tables dropped after parsing).
- **Tried and dropped:** limiting malloc arenas and worker threads changed peak memory by 1 to 2%, so it was reverted.

## Output check
Node and Rust dry-run reports were compared again after the changes (ignoring elapsed-time text): all 16 pairs match, apart from live-data drift between runs where the Node and Rust runs were not back to back (re-run back to back: identical).

## Found on the way
- **The old Node dry run really ran one sequence reset in khg-sync** (`SELECT setval` on `khg.mail_log`), because its dry-run hook did not treat it as a write. The Rust version never did. The hook now reports and skips it, and Rust reports it too, so the two reports match.
- **CPU is still higher in Rust than Node** for dhulagori-sync, drum-stock-sync and order-chain (about 8 to 14 CPU-seconds against 3 to 7). Not touched here, since the target was memory.

## Not covered
- Real (non-dry) runs: dry runs hold their planned writes in memory, so real runs may differ.
- The bigger rewrite for flow-sync (a compact row type instead of a map per row) was left out as too risky for identical output. It is the biggest remaining saving for the one job still near 650 MB.
