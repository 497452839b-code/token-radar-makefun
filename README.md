# Token Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/497452839b-code/token-radar-makefun/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/497452839b-code/token-radar-makefun/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for [make.fun's token-radar-01 bounty](https://make.fun/bounty/token-radar-01): it reads a sealed snapshot of every protocol DefiLlama tracks, finds the ones that record no token and are not a wrapped or staked product of one that trades, and ranks them by what their launch would be worth — then shows the board, a detail view for each protocol, and the steps to farm it.

## How the board is built

- **Implied value:** an OLS log-log size curve (market cap vs TVL) fitted on the 128 protocols in the snapshot that record a token, with the slope shrunk halfway toward the flat baseline's unit slope, plus shrunk category offsets, a growth multiplier from the 7-day TVL change, and a maturity multiplier from the protocol's age.
- **Validation (held out, fit on train only):** primary split (94 train / 34 held out) median APE 83.8% vs 86.2% for the flat 0.25×TVL baseline; second split 76.5% vs 86.8%. The dashboard's methodology panel reports both splits for all three models (shrunk curve, flat baseline, unshrunk curve).
- **Board:** 200 rows — the 40 watchlist protocols (TVL ≥ $50M, no token recorded) plus the 160 early pre-token protocols below the floor with the most TVL. Every row carries a 6-step farm plan with chain gas estimates, capital tiers, and hold days.
- **Dashboard:** a static page (`dashboard/`) that renders with no network — sortable board, search and category/chain/watchlist filters, per-protocol detail with a model breakdown, and a live-tokens tab.

## Run it

Requires Node.js 22.18 or later.

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path to snapshot.json>
```

This writes `out/board.json`, `out/data.js`, copies `dashboard/` and `screenshots/` to `out/`, and writes `out/dossier.json`.

## Layout

- `main.ts` — entrypoint: reads the snapshot, builds the board, writes the outputs
- `lib/model.ts` — the value model, validation, and farm-plan generator
- `dashboard/` — the static dashboard (index.html, app.css, app.js)
- `screenshots/` — board, protocol detail, and filtered views of the dashboard
- `vendor/makefun-board.ts` — the kit's dossier builder (vendored, unchanged)
