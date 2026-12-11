# Tri-Horizon Token Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)

A pre-token protocol radar that prints the disagreement instead of hiding it: every ranked row
carries token odds at **three horizons side by side — 12 months, 24 months, ever** — each fitted
separately, validated held-out, and reconciled monotone. Implied value is stated per horizon and
ranked on the 24-month figure. Farm verdicts net gas, T-bill carry and time at three tickets
($1k / $5k / $25k) in one table.

## Model (tri-horizon-1)

- **Launch value** — Huber size curve `ln(mcap) = 6.4783 + 0.5509 · ln(TVL)` on the 128 tokened
  peers with a market cap. Median miss ×3.54 leave-one-out, ×3.11 walk-forward, vs ×4.74 for a
  flat multiple.
- **Token odds** — logistic fits (log TVL, clamped 7-day growth, log age, chain count) on dated
  peers old enough to have lived each horizon: 485 peers (12mo, AUC 0.688, Brier 0.221), 302
  (24mo, AUC 0.633, Brier 0.211), 645 (ever, AUC 0.692, Brier 0.224), all 5-fold held-out.
  Placebo AUC 0.521 on shuffled labels. 24-month calibration is printed on the dashboard.
- **Implied value** — launch value × odds, ranked on 24 months. 187 rows ranked (40/40 watchlist),
  total 24-month implied $768.8M. Rank and implied ranges are 200 seeded bootstrap refits
  (mulberry32, seed 20261211, draw order stated in `lib/model.ts`).
- **Farm** — pool 6% of 24-month implied value; share pro-rata against farming capital at 15% of
  TVL, capped at 0.1% of the pool; costs $42 gas + 4.5% T-bill carry over 12 weeks + 3 hours at
  $20. FARM clears $20/hour net. 21 FARM verdicts at the $5k ticket; the top of the board is SKIP.
- **Accounting** — all 758 snapshot protocols reconciled: 187 ranked + 113 pre-token set aside
  (bridges, wrappers, receipt-token staking, versioned pools) + 402 already live + 56 exchanges.
  The build writes the slug-by-slug `ledger.csv` beside the board.

Odds and values are estimates from one sealed snapshot (2026-11-14), never a promise. No protocol
name is special-cased; the same functions score every row. The build is deterministic: two runs
are byte-identical.

## Run

Node 22, standard library only, no install:

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Writes `out/board.json`, `out/data.js`, `out/ledger.csv`, `out/dashboard/`, `out/screenshots/`
and `out/dossier.json`. The dashboard is static and reads no network; open
`out/dashboard/index.html` to browse it.

## Layout

- `main.ts` — entry point: snapshot in, board + ledger + dossier out
- `lib/model.ts` — the model: size curve, three-horizon odds, farm, bootstrap, accounting
- `dashboard/` — static page (`index.html`, `app.css`, `app.js`) rendering `data.js`
- `screenshots/` — board, detail and farm-filtered views, 1440×900
- `vendor/makefun-board.ts` — the make.fun dossier library, copied byte for byte
