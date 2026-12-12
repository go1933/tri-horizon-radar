# Tri-Horizon Token Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/go1933/tri-horizon-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/go1933/tri-horizon-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A pre-token protocol radar that prints the disagreement instead of hiding it: every ranked row
carries token prevalence at **three age horizons side by side — peers at least 12 months old,
24 months old, any age** — each fitted separately, validated held-out, and reconciled monotone.
Each figure is the modeled share of such peers that carries a token today given today's record:
an age-conditioned prevalence, not a forecast of a launch inside the next 12 or 24 months.
Implied value is stated per horizon and ranked on the 24-month figure. Farm verdicts net gas and
T-bill carry per hour of work at three tickets ($1k / $5k / $25k) in one table.

## Model (tri-horizon-2)

- **Launch value** — Huber size curve `ln(mcap) = 6.4783 + 0.5509 · ln(TVL)` on the 128 tokened
  peers with a market cap. Median miss ×3.54 leave-one-out, ×3.11 walk-forward, vs ×4.74 for a
  flat multiple.
- **Token prevalence** — ridge logistic fits (log TVL and its square, clamped 7-day growth, age,
  chain count, plus smoothed category and chain token-share encodings) on dated peers at least
  that old, label = carries a token today: 485 peers (12mo, AUC 0.737, Brier 0.205), 302 (24mo,
  AUC 0.686, Brier 0.198), 645 (ever, AUC 0.753, Brier 0.201), all 5-fold held-out with the
  encodings rebuilt inside each fold and leave-one-out at scoring time, so no peer encodes its
  own label. Features are today's record, so for tokened peers they partly reflect life after
  launch; the AUCs say so. Placebo AUC 0.496 on shuffled labels. The 24-month calibration
  printed on the dashboard is computed from held-out predictions only. The three fits are
  reconciled monotone per row, so the 24-month headline is their middle value.
- **Implied value** — launch value × odds, ranked on 24 months. 187 rows ranked (40/40 watchlist),
  total 24-month implied $817.9M. Rank and implied ranges are 200 seeded bootstrap refits
  (mulberry32, seed 20261211, draw order stated in `lib/model.ts`).
- **Farm** — pool 6% of 24-month implied value; share pro-rata against farming capital at 25% of
  TVL, capped at 0.1% of the pool; cash costs $42 gas + 4.5% T-bill carry over 12 weeks, time
  counted once as net per hour over 3 hours of work. FARM clears $20/hour. 30 FARM verdicts at
  the $5k ticket; the top of the board is SKIP.
- **Accounting** — all 758 snapshot protocols reconciled: 187 ranked + 113 pre-token set aside
  (bridges, wrappers, receipt-token staking, chains, indexes, versioned pools) + 402 already
  live + 56 exchanges.
  The build writes the slug-by-slug `ledger.csv` beside the board.

Prevalence and values are estimates from one sealed snapshot (2026-11-14), never a promise.
Bootstrap ranges cover parameter uncertainty only, not model error. No protocol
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

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
