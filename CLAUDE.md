# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm start        # run the server (http://localhost:3000)
npm run dev      # run with --watch (auto-restarts on file changes)
```

No build step, no tests, no linter configured.

## Configuration

Copy `.env` (gitignored) and set at minimum:

```
OCTOPUS_API_KEY=sk_live_...
ELEC_MPAN=...        ELEC_SERIAL=...
GAS_MPRN=...         GAS_SERIAL=...
```

Optional for cost estimates — either auto (account number) or manual rates:
```
OCTOPUS_ACCOUNT_NUMBER=A-XXXXXXXX
# or
ELEC_UNIT_RATE_PENCE=...   ELEC_STANDING_CHARGE_PENCE=...
GAS_UNIT_RATE_PENCE=...    GAS_STANDING_CHARGE_PENCE=...
GAS_CALORIFIC_VALUE=39.5   # m³→kWh conversion factor
```

## Architecture

```
browser (public/)  ──fetch──►  Express (server.js)  ──►  api.octopus.energy REST v1
                                                    ──►  api.octopus.energy GraphQL (Kraken)
```

The server keeps the API key server-side; the browser only ever sees anonymised consumption numbers.

**`server.js`** — Express app + business logic:
- `/api/config` — which meters are configured and current tariff rates
- `/api/consumption` — smart-meter half-hourly data from the REST API, gas converted to kWh, costs computed
- `/api/readings` — consumption derived from submitted meter readings via Kraken GraphQL
- `/api/summary` — today/week/month dashboard totals; automatically falls back from smart-meter to submitted readings when `totalKwh === 0`
- Tariff rates are cached in memory for 12 h; fetched from the account API when `OCTOPUS_ACCOUNT_NUMBER` is set, otherwise read from `.env`

**`lib/octopus.js`** — Octopus REST API client (`https://api.octopus.energy/v1`):
- `getConsumption()` — paginates through `/electricity-meter-points/` or `/gas-meter-points/` consumption endpoints
- `gasToKwh()` — applies `kWh = m³ × calorific_value × 1.02264 / 3.6`
- `getAccountTariffs()` — walks account → property → meter point → active agreement → tariff product to pull live unit rates and standing charges

**`lib/kraken.js`** — Kraken GraphQL client:
- `getToken()` — exchanges the REST API key for a short-lived JWT (cached 50 min); required because submitted readings are not available via the REST API
- `getReadings()` — queries `gasAgreements`/`electricityAgreements`, deduplicates readings across overlapping agreements by `serialNumber|readAt` key

**`public/app.js`** — vanilla JS SPA (no framework, no bundler):
- Global `state = { fuel, source, config }` drives chart and control rendering
- Two data sources: `smart` (REST consumption endpoint) and `readings` (submitted readings endpoint)
- Auto-falls back from smart to readings when the server returns zero data points; user can also switch manually
- Chart.js is loaded from CDN in `index.html`; `chart` is a module-level singleton destroyed/recreated on fuel switch

The project uses ES modules (`"type": "module"` in `package.json`); Node ≥ 18 required (uses native `fetch`).
