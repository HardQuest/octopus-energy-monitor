import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConsumption, gasToKwh, getAccountTariffs, getAccountAddress } from './lib/octopus.js';
import { getReadings, getBillingInfo } from './lib/kraken.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const {
  OCTOPUS_API_KEY,
  OCTOPUS_ACCOUNT_NUMBER,
  ELEC_MPAN, ELEC_SERIAL,
  GAS_MPRN, GAS_SERIAL,
  GAS_UNIT = 'm3',
  GAS_CALORIFIC_VALUE = '39.5',
  ELEC_UNIT_RATE_PENCE, ELEC_STANDING_CHARGE_PENCE,
  GAS_UNIT_RATE_PENCE, GAS_STANDING_CHARGE_PENCE,
  PORT = 3000,
} = process.env;

if (!OCTOPUS_API_KEY) {
  console.error('\n  ✗ OCTOPUS_API_KEY is not set. Edit the .env file and add your API key.\n');
  process.exit(1);
}

const METERS = {
  electricity: ELEC_MPAN && ELEC_SERIAL ? { mpxn: ELEC_MPAN, serial: ELEC_SERIAL } : null,
  gas: GAS_MPRN && GAS_SERIAL ? { mpxn: GAS_MPRN, serial: GAS_SERIAL } : null,
};

const gasConfig = { unit: GAS_UNIT, calorificValue: parseFloat(GAS_CALORIFIC_VALUE) };

// Manual fallback rates from .env (pence).
const manualRates = {
  electricity: {
    unitRate: numOrNull(ELEC_UNIT_RATE_PENCE),
    standingCharge: numOrNull(ELEC_STANDING_CHARGE_PENCE),
  },
  gas: {
    unitRate: numOrNull(GAS_UNIT_RATE_PENCE),
    standingCharge: numOrNull(GAS_STANDING_CHARGE_PENCE),
  },
};

function numOrNull(v) {
  if (v === undefined || v === '') return null;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

// Tariff rates are cached in memory for 12h once fetched.
let tariffCache = { at: 0, rates: null };
async function getRates() {
  const TTL = 12 * 60 * 60 * 1000;
  if (tariffCache.rates && Date.now() - tariffCache.at < TTL) return tariffCache.rates;

  let rates = { electricity: { ...manualRates.electricity, source: 'manual' },
                gas: { ...manualRates.gas, source: 'manual' } };

  if (OCTOPUS_ACCOUNT_NUMBER) {
    try {
      const auto = await getAccountTariffs(OCTOPUS_ACCOUNT_NUMBER, OCTOPUS_API_KEY);
      if (auto.electricity) rates.electricity = { ...auto.electricity, source: 'account' };
      if (auto.gas) rates.gas = { ...auto.gas, source: 'account' };
    } catch (e) {
      console.warn('  ! Could not auto-fetch tariffs, using manual rates:', e.message);
    }
  }
  tariffCache = { at: Date.now(), rates };
  return rates;
}

// Fetch + normalise consumption (gas converted to kWh), then compute cost.
async function fetchSeries(fuel, periodFrom, periodTo, groupBy) {
  const meter = METERS[fuel];
  if (!meter) return null;

  let results = await getConsumption({
    fuel, mpxn: meter.mpxn, serial: meter.serial,
    apiKey: OCTOPUS_API_KEY, periodFrom, periodTo, groupBy,
  });
  if (fuel === 'gas') results = gasToKwh(results, gasConfig);

  const rates = (await getRates())[fuel];
  const totalKwh = results.reduce((s, r) => s + (r.consumption || 0), 0);

  // Standing charge applies per day across the covered range.
  const days = daysBetween(periodFrom, periodTo);
  const energyCost = rates.unitRate != null ? (totalKwh * rates.unitRate) / 100 : null;
  const standingCost = rates.standingCharge != null ? (days * rates.standingCharge) / 100 : null;
  const totalCost = energyCost != null || standingCost != null
    ? (energyCost || 0) + (standingCost || 0)
    : null;

  return {
    fuel,
    points: results.map((r) => ({ start: r.interval_start, end: r.interval_end, kwh: r.consumption })),
    totalKwh,
    rates,
    cost: { energy: energyCost, standing: standingCost, total: totalCost, days },
  };
}

function daysBetween(from, to) {
  return Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 86400000));
}

// Factor to convert a gas register difference (m3) to kWh.
function gasFactor() {
  return gasConfig.unit === 'm3' ? (gasConfig.calorificValue * 1.02264) / 3.6 : 1;
}

function fmtRange(from, to) {
  const o = { day: '2-digit', month: 'short' };
  return `${new Date(from).toLocaleDateString('en-GB', o)}–${new Date(to).toLocaleDateString('en-GB', o)}`;
}

// Build consumption between consecutive SUBMITTED readings (no smart meter needed).
// Each interval = difference of register totals, gas converted to kWh, with cost.
async function readingsSeries(fuel) {
  const meter = METERS[fuel];
  if (!meter || !OCTOPUS_ACCOUNT_NUMBER) return null;

  const readings = await getReadings({
    apiKey: OCTOPUS_API_KEY, accountNumber: OCTOPUS_ACCOUNT_NUMBER, fuel,
  });
  const rates = (await getRates())[fuel];
  const factor = fuel === 'gas' ? gasFactor() : 1;

  const points = [];
  for (let i = 1; i < readings.length; i++) {
    const a = readings[i - 1], b = readings[i];
    const native = b.value - a.value;
    if (native < 0) continue; // meter swap / out-of-order — skip
    const kwh = native * factor;
    const days = daysBetween(a.readAt, b.readAt);
    const cost = rates.unitRate != null
      ? (kwh * rates.unitRate) / 100 + (rates.standingCharge != null ? (days * rates.standingCharge) / 100 : 0)
      : null;
    points.push({
      start: a.readAt, end: b.readAt, days, native, kwh, cost,
      estimated: !(a.source === 'Your reading' && b.source === 'Your reading'),
    });
  }

  const totalKwh = points.reduce((s, p) => s + p.kwh, 0);
  const totalCost = rates.unitRate != null ? points.reduce((s, p) => s + (p.cost || 0), 0) : null;
  return { fuel, points, totalKwh, cost: { total: totalCost }, rates, latest: readings[readings.length - 1] };
}

const app = express();
app.use(express.static(path.join(__dirname, 'public'), { etag: false, maxAge: 0 }));

// What's configured — safe to expose (no secrets).
app.get('/api/config', async (_req, res) => {
  const rates = await getRates().catch(() => null);
  res.json({
    fuels: {
      electricity: METERS.electricity ? { mpan: ELEC_MPAN, serial: ELEC_SERIAL } : null,
      gas: METERS.gas ? { mprn: GAS_MPRN, serial: GAS_SERIAL } : null,
    },
    rates,
  });
});

// Consumption for a fuel over a range. ?fuel=electricity&from=ISO&to=ISO&group=day
app.get('/api/consumption', async (req, res) => {
  try {
    const { fuel, from, to, group } = req.query;
    if (!METERS[fuel]) return res.status(400).json({ error: `Fuel "${fuel}" is not configured.` });
    const data = await fetchSeries(fuel, from, to, group || undefined);
    res.json(data);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Consumption derived from submitted meter readings (no smart meter required).
app.get('/api/readings', async (req, res) => {
  try {
    const { fuel } = req.query;
    if (!METERS[fuel]) return res.status(400).json({ error: `Fuel "${fuel}" is not configured.` });
    if (!OCTOPUS_ACCOUNT_NUMBER) {
      return res.status(400).json({ error: 'Set OCTOPUS_ACCOUNT_NUMBER in .env to read submitted meter readings.' });
    }
    res.json(await readingsSeries(fuel));
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Dashboard summary per fuel. Uses smart-meter half-hourly data when available,
// otherwise falls back to the latest submitted-reading periods.
app.get('/api/summary', async (_req, res) => {
  try {
    const now = new Date();
    const startOfToday = new Date(now); startOfToday.setHours(0, 0, 0, 0);
    const startOfWeek = new Date(startOfToday);
    const dow = (startOfWeek.getDay() + 6) % 7; // Monday = 0
    startOfWeek.setDate(startOfWeek.getDate() - dow);
    const startOfMonth = new Date(startOfToday.getFullYear(), startOfToday.getMonth(), 1);

    const rangeFrom = startOfMonth < startOfWeek ? startOfMonth : startOfWeek;
    const out = {};

    for (const fuel of ['electricity', 'gas']) {
      if (!METERS[fuel]) { out[fuel] = null; continue; }
      const series = await fetchSeries(fuel, rangeFrom.toISOString(), now.toISOString(), 'day');
      const rates = series.rates;

      if (series.totalKwh > 0) {
        // Smart-meter path: today / this week / this month.
        const period = (label, start) => {
          const kwh = series.points
            .filter((p) => Date.parse(p.start) >= start.getTime())
            .reduce((s, p) => s + (p.kwh || 0), 0);
          const days = daysBetween(start.toISOString(), now.toISOString());
          const cost = rates.unitRate != null
            ? (kwh * rates.unitRate) / 100 + (rates.standingCharge != null ? (days * rates.standingCharge) / 100 : 0)
            : null;
          return { label, kwh, cost };
        };
        out[fuel] = {
          mode: 'halfhourly', rates,
          rows: [period('Today', startOfToday), period('This week', startOfWeek), period('This month', startOfMonth)],
        };
      } else if (OCTOPUS_ACCOUNT_NUMBER) {
        // No smart-meter data → show the most recent reading periods.
        const r = await readingsSeries(fuel).catch(() => null);
        const rows = (r?.points || []).slice(-3).reverse().map((p) => ({
          label: fmtRange(p.start, p.end), kwh: p.kwh, cost: p.cost, estimated: p.estimated,
        }));
        out[fuel] = { mode: 'readings', rates: r?.rates || rates, rows };
      } else {
        out[fuel] = { mode: 'halfhourly', rates, rows: [{ label: 'This month', kwh: 0, cost: null }] };
      }
    }
    res.json(out);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Average daily kWh over the last 90 days, with yearly projection.
// Tries smart-meter daily data first; falls back to submitted readings.
async function getAvgConsumption() {
  const result = {};
  const now = new Date();
  const from90 = new Date(now); from90.setDate(from90.getDate() - 90);

  for (const fuel of ['electricity', 'gas']) {
    if (!METERS[fuel]) continue;
    try {
      const series = await fetchSeries(fuel, from90.toISOString(), now.toISOString(), 'day');
      let pts = series.points.filter((p) => p.kwh != null && p.kwh > 0);
      let totalKwh, totalDays, source;

      if (pts.length) {
        totalKwh = pts.reduce((s, p) => s + p.kwh, 0);
        totalDays = pts.length;
        source = 'smart';
      } else if (OCTOPUS_ACCOUNT_NUMBER) {
        // No smart-meter data — try submitted readings
        const r = await readingsSeries(fuel).catch(() => null);
        if (!r?.points?.length) continue;
        totalKwh = r.points.reduce((s, p) => s + p.kwh, 0);
        totalDays = r.points.reduce((s, p) => s + (p.days || 1), 0);
        source = 'readings';
      } else { continue; }

      const avgDaily = totalKwh / totalDays;
      const yearlyKwh = avgDaily * 365;
      const rates = series.rates;
      const energyCost = rates.unitRate != null ? (yearlyKwh * rates.unitRate) / 100 : null;
      const standingCost = rates.standingCharge != null ? (365 * rates.standingCharge) / 100 : null;
      const yearlyCost = energyCost != null || standingCost != null
        ? (energyCost || 0) + (standingCost || 0) : null;

      result[fuel] = { avgDaily, yearlyKwh, yearlyCost, basedOnDays: totalDays, source };
    } catch { /* skip fuel on any error */ }
  }
  return result;
}

app.get('/api/account', async (_req, res) => {
  try {
    if (!OCTOPUS_ACCOUNT_NUMBER) {
      return res.status(400).json({ error: 'Set OCTOPUS_ACCOUNT_NUMBER in .env for account details.' });
    }
    const [billingResult, addressResult, consumptionResult] = await Promise.allSettled([
      getBillingInfo({ apiKey: OCTOPUS_API_KEY, accountNumber: OCTOPUS_ACCOUNT_NUMBER }),
      getAccountAddress(OCTOPUS_API_KEY, OCTOPUS_ACCOUNT_NUMBER),
      getAvgConsumption(),
    ]);
    res.json({
      accountNumber: OCTOPUS_ACCOUNT_NUMBER,
      balance: billingResult.value?.balance ?? null,
      directDebit: billingResult.value?.directDebit ?? null,
      address: addressResult.value ?? null,
      consumption: consumptionResult.value ?? null,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.get('/api/billing', async (_req, res) => {
  try {
    if (!OCTOPUS_ACCOUNT_NUMBER) {
      return res.status(400).json({ error: 'Set OCTOPUS_ACCOUNT_NUMBER in .env for billing info.' });
    }
    const info = await getBillingInfo({ apiKey: OCTOPUS_API_KEY, accountNumber: OCTOPUS_ACCOUNT_NUMBER });
    res.json(info);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.listen(PORT, () => {
  console.log(`\n  ⚡ Octopus Energy Monitor running at  http://localhost:${PORT}\n`);
  for (const fuel of ['electricity', 'gas']) {
    if (METERS[fuel]) console.log(`     • ${fuel} meter configured (${METERS[fuel].mpxn})`);
  }
  console.log('');
});
