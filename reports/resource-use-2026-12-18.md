# Resource use in dry runs, 18 Dec 2026

All 32 runs were dry runs (checked in the run records: 0 real runs). One job at a time, on an otherwise idle service. The container has no limits (16 cores). Measured from the container itself, 5 samples a second.

- **CPU-sec**: total CPU time the job used. **Peak cores**: the busiest one second (1.0 = one full core). **Peak MB**: process memory above the idle level.
- Dry runs read live data and keep every planned write in memory, so a real run may use somewhat less memory.

| Job | Node: time / CPU-sec / peak cores / peak MB | Rust: time / CPU-sec / peak cores / peak MB |
|---|---|---|
| cards-sync | 6.7s / 2.66 / 1.34 / 358 | 6.2s / 2.59 / 1.01 / 84 |
| tender-smartsheet | 102.6s / 7.93 / 1.11 / 461 | 165.5s / 4.22 / 0.4 / 440 |
| tender-gsheets | 74s / 9.79 / 1.58 / 598 | 65.5s / 3.91 / 0.85 / 860 |
| tender-supply | 6.5s / 2.18 / 0.94 / 288 | 5.3s / 0.76 / 0.51 / 218 |
| tender-laser | 4.2s / 1.98 / 1.32 / 310 | 3.3s / 0.55 / 0.25 / 85 |
| tender-logistics | 2s / 1.65 / 1.27 / 235 | 1.4s / 0.39 / 0.36 / 9 |
| tender-costing | 5.8s / 1.73 / 1.17 / 244 | 5.6s / 0.31 / 0.19 / 11 |
| smartsheet-attachments | 50.7s / 1.47 / 0.49 / 162 | 76.2s / 0.99 / 0.26 / 46 |
| flow-sync | 52.3s / 11.78 / 2.09 / 1010 | 37.3s / 8.04 / 1.01 / 941 |
| order-chain | 21.5s / 6.28 / 1.21 / 523 (failed, same Google error) | 22.4s / 13.94 / 0.99 / 454 (failed, same Google error) |
| master-sheets | 11.6s / 2.27 / 1.13 / 312 | 6.1s / 0.31 / 0.13 / 33 |
| dhulagori-sync | 5.6s / 3.01 / 0.82 / 394 | 9.6s / 8.58 / 0.99 / 475 |
| polypark-sync | 11.4s / 3.43 / 1.26 / 445 | 12s / 2.87 / 0.98 / 124 |
| drum-stock-sync | 25.2s / 4.44 / 1.18 / 479 | 15.8s / 8.55 / 1.05 / 425 |
| khg-sync | 8.7s / 1.72 / 1.13 / 268 | 6.2s / 0.24 / 0.11 / 12 |
| delivery-sheet-sync | 5.5s / 3.13 / 1.33 / 442 | 5.2s / 1.17 / 0.59 / 232 |

**Totals (all 16 jobs):** Node 65 CPU-sec, Rust 57 CPU-sec. Highest peak memory: Node 1010 MB, Rust 941 MB.

## What stands out
- Most jobs wait on the network, so average CPU is low (under 1 core). Rust used less CPU in 13 of 16 pairs and less memory in 14; in 8 of them it used under half the memory.
- Exceptions: **dhulagori-sync** (Rust uses about 3 times the CPU and more memory), **drum-stock-sync** (about 2 times the CPU), **order-chain** (about 2 times the CPU; both fail the same way) and **tender-gsheets** (Rust peaks at 860 MB vs 598 MB). **flow-sync** is the biggest for both (about 1 GB).
- **tender-smartsheet** and **smartsheet-attachments** take longer in Rust (165s vs 103s, 76s vs 51s) with almost no CPU, so the time is spent waiting, not working. Worth a look before retiring the Node versions.
- The measurement covers the whole container, so the idle runner (small) is included in both.
