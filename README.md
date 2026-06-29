# ⚡ Octopus Energy Monitor

A small Node.js + browser app to monitor your **Octopus Energy (UK)** electricity & gas
consumption, with a live dashboard, interactive charts, and cost estimates.

![interface](https://img.shields.io/badge/runs-in%20your%20browser-ff4d9d)

## Features

- **Dashboard cards** — today / this week / this month usage & estimated cost, per fuel
- **Interactive charts** — half-hourly → monthly grouping, custom date ranges, quick presets (24h / 7d / 30d / 90d)
- **Works without a smart meter** — a *Submitted readings* source derives consumption
  from the monthly meter readings you submit (via the Kraken GraphQL API). The app
  auto-falls back to this when no half-hourly smart-meter data is available, and
  switches to smart-meter data automatically once it starts arriving.
- **Cost estimates** — applies your tariff unit rate + standing charge
- **Gas conversion** — automatically converts m³ readings to kWh
- **Secure by default** — your API key lives only in a gitignored `.env` file

## Setup

```bash
cd octopus-energy-monitor
npm install
```

Open `.env` and paste your API key:

```
OCTOPUS_API_KEY=sk_live_xxxxxxxxxxxxxxxxxxxx
```

> Get your key at **octopus.energy → dashboard → Personal details → API access**.
> Your meter details (MPAN/MPRN + serials) are already filled in.

### Tariff rates (for cost estimates)

Two options:

1. **Automatic** — add your account number to `.env`:
   ```
   OCTOPUS_ACCOUNT_NUMBER=A-XXXXXXXX
   ```
   The app looks up your current *Octopus 12M Fixed* agreement and pulls live unit
   rates + standing charges from the API.

2. **Manual** — read the rates off your latest bill and fill in:
   ```
   ELEC_UNIT_RATE_PENCE=24.50
   ELEC_STANDING_CHARGE_PENCE=60.10
   GAS_UNIT_RATE_PENCE=6.20
   GAS_STANDING_CHARGE_PENCE=31.40
   ```

Cost estimates simply won't show until one of these is set — usage charts work regardless.

## Run

```bash
npm start
```

Then open <http://localhost:3000>.

## Security notes

- `.env` is in `.gitignore` — your key is never committed.
- The browser never sees your API key; the Node server makes all Octopus calls
  server-side and only forwards anonymised consumption numbers.
- Nothing is sent anywhere except `api.octopus.energy`.
- For extra safety you can revoke/rotate the key anytime from the Octopus dashboard.

## How it works

```
browser  ──fetch──►  Express server (server.js)  ──Basic auth──►  api.octopus.energy
   ▲                       │
   └── charts + cards ◄─────┘  (lib/octopus.js handles fetch, pagination, gas→kWh, tariffs)
```

| Endpoint            | Purpose                                            |
|---------------------|----------------------------------------------------|
| `GET /api/config`   | Which meters are configured + current tariff rates |
| `GET /api/summary`  | Today / week / month totals & cost per fuel        |
| `GET /api/consumption?fuel=&from=&to=&group=` | Smart-meter time series + cost for a range |
| `GET /api/readings?fuel=` | Consumption between submitted meter readings + cost |

## Notes

- Smart-meter consumption data typically lags by **~24 hours**, so "today" may be
  empty until Octopus publishes it.
- Gas m³→kWh uses `kWh = m³ × calorific_value × 1.02264 ÷ 3.6`. Adjust
  `GAS_CALORIFIC_VALUE` in `.env` to match your bill (≈39.5 is typical).
