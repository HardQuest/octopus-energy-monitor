// Thin client for the Octopus Energy REST API (https://developer.octopus.energy/docs/api/)
// Auth is HTTP Basic: API key as username, empty password.

const BASE = 'https://api.octopus.energy/v1';

function authHeader(apiKey) {
  const token = Buffer.from(`${apiKey}:`).toString('base64');
  return `Basic ${token}`;
}

async function octopusGet(pathOrUrl, params, apiKey) {
  const url = pathOrUrl.startsWith('http') ? new URL(pathOrUrl) : new URL(BASE + pathOrUrl);
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  const res = await fetch(url, { headers: { Authorization: authHeader(apiKey) } });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const err = new Error(`Octopus API ${res.status} for ${url.pathname}: ${body.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// ── Consumption ──────────────────────────────────────────────
// Returns array of { interval_start, interval_end, consumption } sorted ascending.
// `groupBy` may be undefined (half-hourly), 'hour', 'day', 'week', 'month', 'quarter'.
export async function getConsumption({ fuel, mpxn, serial, apiKey, periodFrom, periodTo, groupBy }) {
  const segment = fuel === 'gas' ? 'gas-meter-points' : 'electricity-meter-points';
  const path = `/${segment}/${mpxn}/meters/${serial}/consumption/`;
  let data = await octopusGet(path, {
    period_from: periodFrom,
    period_to: periodTo,
    page_size: 25000,
    order_by: 'period',
    group_by: groupBy,
  }, apiKey);

  let results = data.results || [];
  // Follow pagination if the range is larger than one page.
  while (data.next) {
    data = await octopusGet(data.next, {}, apiKey);
    results = results.concat(data.results || []);
  }
  return results;
}

// Convert raw gas m3 readings to kWh in-place-ish (returns new array).
export function gasToKwh(results, { unit, calorificValue }) {
  if (unit !== 'm3') return results; // already kWh
  const factor = (calorificValue * 1.02264) / 3.6; // m3 → kWh
  return results.map((r) => ({ ...r, consumption: r.consumption * factor }));
}

// Returns address lines for the first property on the account.
export async function getAccountAddress(apiKey, accountNumber) {
  const account = await octopusGet(`/accounts/${accountNumber}/`, {}, apiKey);
  const prop = (account.properties || [])[0] || {};
  return [prop.address_line_1, prop.address_line_2, prop.town, prop.county, prop.postcode].filter(Boolean);
}

// ── Tariff discovery via account number ──────────────────────
// Returns { electricity: {unitRate, standingCharge}, gas: {...} } in pence,
// or throws. Rates are the values valid "now".
export async function getAccountTariffs(accountNumber, apiKey) {
  const account = await octopusGet(`/accounts/${accountNumber}/`, {}, apiKey);
  const property = (account.properties || [])[0] || {};
  const out = {};

  const pickAgreement = (agreements = []) => {
    const now = Date.now();
    const active = agreements.find((a) => {
      const from = a.valid_from ? Date.parse(a.valid_from) : -Infinity;
      const to = a.valid_to ? Date.parse(a.valid_to) : Infinity;
      return from <= now && now < to;
    });
    return (active || agreements[agreements.length - 1] || {}).tariff_code;
  };

  // tariff_code e.g. "E-1R-OE-FIX-12M-24-04-11-M"  → product "OE-FIX-12M-24-04-11", region "M"
  const parse = (tariffCode) => {
    const m = /^[EG]-1R-(.+)-([A-P])$/.exec(tariffCode || '');
    return m ? { productCode: m[1], region: m[2] } : null;
  };

  const currentValue = (rates = []) => {
    const now = Date.now();
    const active = rates.find((r) => {
      const from = r.valid_from ? Date.parse(r.valid_from) : -Infinity;
      const to = r.valid_to ? Date.parse(r.valid_to) : Infinity;
      return from <= now && now < to;
    });
    return (active || rates[0] || {}).value_inc_vat;
  };

  const elecMp = (property.electricity_meter_points || [])[0];
  if (elecMp) {
    const tariffCode = pickAgreement(elecMp.agreements);
    const p = parse(tariffCode);
    if (p) {
      const [unit, standing] = await Promise.all([
        octopusGet(`/products/${p.productCode}/electricity-tariffs/${tariffCode}/standard-unit-rates/`, {}, apiKey),
        octopusGet(`/products/${p.productCode}/electricity-tariffs/${tariffCode}/standing-charges/`, {}, apiKey),
      ]);
      out.electricity = {
        unitRate: currentValue(unit.results),
        standingCharge: currentValue(standing.results),
        tariffCode,
      };
    }
  }

  const gasMp = (property.gas_meter_points || [])[0];
  if (gasMp) {
    const tariffCode = pickAgreement(gasMp.agreements);
    const p = parse(tariffCode);
    if (p) {
      const [unit, standing] = await Promise.all([
        octopusGet(`/products/${p.productCode}/gas-tariffs/${tariffCode}/standard-unit-rates/`, {}, apiKey),
        octopusGet(`/products/${p.productCode}/gas-tariffs/${tariffCode}/standing-charges/`, {}, apiKey),
      ]);
      out.gas = {
        unitRate: currentValue(unit.results),
        standingCharge: currentValue(standing.results),
        tariffCode,
      };
    }
  }

  return out;
}
