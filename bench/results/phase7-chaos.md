# Chaos Benchmark Results — Phase 7

- **Generated:** 2026-12-09T07:24:19.833Z
- **Version:** `0.1.0`
- **Matrix:** `phase7-chaos` (matrix + randomized + 2 GiB lane)
- **Browsers:** chromium, firefox
- **Total Runs:** 528 | **Passed:** 528 (100%) | **SHA-256 Exact Match:** 485/528
- **Avg / Max Overhead:** 1.392x / 2.667x
- **Avg / Max Resume:** 666 ms / 2358 ms
- **Silent Corruption:** 0
- **Unexpected zero-restarts:** 0

## Baseline Comparison

| Suite | Runs | Passed | Pass Rate |
| :--- | ---: | ---: | ---: |
| Baseline (Phase 0) | 40 | 17 | 42.5% |
| Phase 7 combined | 528 | 528 | 100% |
| Delta | | | +57.5 pp |

## Lanes

| Lane | Runs | Passed | Pass Rate | SHA matches |
| :--- | ---: | ---: | ---: | ---: |
| Sparse matrix | 124 | 124 | 100% | 122 |
| Randomized (100/class) | 400 | 400 | 100% | 359 |
| 2 GiB direct-large | 4 | 4 | 100% | 4 |

## By Fault Class

| Class | Runs | Passed | Pass Rate |
| :--- | ---: | ---: | ---: |
| baseline | 14 | 14 | 100% |
| crash | 144 | 144 | 100% |
| network | 134 | 134 | 100% |
| server | 132 | 132 | 100% |
| constraint | 104 | 104 | 100% |

Per-run detail: `phase7-matrix.md`, `phase7-random.md`, `phase7-large.md`.
