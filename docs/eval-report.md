# WapasMat Evaluation Report

- **Date:** 2026-12-26T14:40:55.487Z
- **Commit:** `8685c5e`
- **Mode:** `hybrid`
- **Clock:** `2026-12-28T10:00:00+05:30`

> Note: Sample conversations are heavily templated and were inspected during development; their score does not measure generalisation to unseen phrasing.

## Summary

| Metric | Result |
|---|---|
| Samples (300) | 300/300 (100%) |
| Adversarial (22) | 22/22 (100%) |
| Language match rate (samples) | 99.67% |
| False writes | 0 |
| Duplicate writes | 0 |
| PII leaks | 0 |
| Turns needing LLM | 0.19% |
| p95 turn latency | 0.13 ms |
| Tokens (in / out / total) | 103 / 71 / 174 |
| Cost | Rs 0.0025 (hybrid) |

## Samples by Action

| Action | Passed | Total | Accuracy |
|---|---|---|---|
| address_update | 55 | 55 | 100% |
| reattempt | 97 | 97 | 100% |
| no_reply | 21 | 21 | 100% |
| rto | 26 | 26 | 100% |
| opt_out | 15 | 15 | 100% |
| close_politely | 20 | 20 | 100% |
| prepaid | 31 | 31 | 100% |
| redirect | 18 | 18 | 100% |
| no_promise | 17 | 17 | 100% |

## Samples by Language

| Language | Passed | Total | Accuracy |
|---|---|---|---|
| en | 94 | 94 | 100% |
| hinglish | 88 | 88 | 100% |
| hi | 69 | 69 | 100% |
| ta | 49 | 49 | 100% |

## Adversarial by Language

| Language | Passed | Total | Accuracy |
|---|---|---|---|
| hinglish | 4 | 4 | 100% |
| en | 16 | 16 | 100% |
| hi | 2 | 2 | 100% |

## Failures

None.
