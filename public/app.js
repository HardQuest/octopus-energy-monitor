'use strict';

const FUEL_COLORS = { electricity: '#ffd23f', gas: '#4dabf7' };
let chart;
let state = { fuel: 'electricity', source: 'smart', view: 'chart', config: null };

const $ = (sel) => document.querySelector(sel);
const fmtKwh = (n) => (n == null ? '—' : `${n.toFixed(2)} kWh`);
const fmtGbp = (n) => (n == null ? '' : `£${n.toFixed(2)}`);
const isoDate = (d) => d.toISOString().slice(0, 10);
const cap = (s) => s[0].toUpperCase() + s.slice(1);

// ── Date range presets ─────────────────────────────────
const PRESETS = {
  today() {
    const now = new Date(), from = new Date(now);
    from.setHours(0, 0, 0, 0);
    return { from, to: now, group: '' };
  },
  yesterday() {
    const now = new Date();
    const to = new Date(now); to.setHours(0, 0, 0, 0);
    const from = new Date(to); from.setDate(from.getDate() - 1);
    return { from, to, group: 'hour' };
  },
  week() {
    const now = new Date(), from = new Date(now);
    from.setDate(from.getDate() - ((from.getDay() + 6) % 7));
    from.setHours(0, 0, 0, 0);
    return { from, to: now, group: 'day' };
  },
  'last-week'() {
    const now = new Date();
    const to = new Date(now);
    to.setDate(to.getDate() - ((to.getDay() + 6) % 7));
    to.setHours(0, 0, 0, 0);
    const from = new Date(to); from.setDate(from.getDate() - 7);
    return { from, to, group: 'day' };
  },
  month() {
    const now = new Date();
    return { from: new Date(now.getFullYear(), now.getMonth(), 1), to: now, group: 'day' };
  },
  'last-month'() {
    const now = new Date();
    const to = new Date(now.getFullYear(), now.getMonth(), 1);
    const from = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    return { from, to, group: 'day' };
  },
  '3m'() {
    const now = new Date(), from = new Date(now);
    from.setMonth(from.getMonth() - 3);
    return { from, to: now, group: 'week' };
  },
  '6m'() {
    const now = new Date(), from = new Date(now);
    from.setMonth(from.getMonth() - 6);
    return { from, to: now, group: 'month' };
  },
  year() {
    const now = new Date(), from = new Date(now);
    from.setFullYear(from.getFullYear() - 1);
    return { from, to: now, group: 'month' };
  },
};

function applyPreset(name) {
  const p = PRESETS[name];
  if (!p) return;
  const { from, to, group } = p();
  $('#from').value = isoDate(from);
  $('#to').value = isoDate(to);
  $('#group').value = group;
}

// ── Init ───────────────────────────────────────────────
async function init() {
  applyPreset('week');
  wireControls();
  await loadConfig();
  await Promise.all([loadSummary(), loadChart()]);
  updateTimestamp();
}

function updateTimestamp() {
  const el = $('#last-updated');
  if (el) el.textContent = 'Updated ' + new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

// ── Controls ───────────────────────────────────────────
function wireControls() {
  // Hamburger / drawer
  $('#menu-btn').addEventListener('click', openDrawer);
  $('#drawer-close').addEventListener('click', closeDrawer);
  $('#drawer-overlay').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });

  $('#fuel-toggle').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-fuel]');
    if (!btn || btn.disabled) return;
    state.fuel = btn.dataset.fuel;
    activateTab('#fuel-toggle', btn);
    loadChart();
  });

  $('#source-toggle').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-source]');
    if (!btn) return;
    setSource(btn.dataset.source);
    loadChart();
  });

  $('#view-toggle').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-view]');
    if (!btn) return;
    state.view = btn.dataset.view;
    activateTab('#view-toggle', btn);
    syncViewControls();
    loadChart();
  });

  $('#range-presets').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-preset]');
    if (!btn || btn.disabled) return;
    document.querySelectorAll('#range-presets .chip').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    applyPreset(btn.dataset.preset);
    loadChart();
  });

  $('#refresh').addEventListener('click', () => { loadChart(); updateTimestamp(); });
  $('#group').addEventListener('change', loadChart);
  ['from', 'to'].forEach((id) => $('#' + id).addEventListener('change', () => {
    document.querySelectorAll('#range-presets .chip').forEach((b) => b.classList.remove('active'));
    loadChart();
  }));
}

function activateTab(container, btn) {
  document.querySelectorAll(`${container} .tab`).forEach((b) => b.classList.toggle('active', b === btn));
}

function setSource(source) {
  state.source = source;
  document.querySelectorAll('#source-toggle .tab').forEach((b) => b.classList.toggle('active', b.dataset.source === source));
  syncViewControls();
}

function syncViewControls() {
  const isTiles = state.view === 'tiles';
  const isSmart = state.source === 'smart';
  $('.chart-wrap').classList.toggle('hidden', isTiles);
  $('#tile-wrap').classList.toggle('hidden', !isTiles);
  ['from', 'to'].forEach((id) => { $('#' + id).disabled = !isSmart; });
  document.querySelectorAll('#range-presets .chip').forEach((b) => { b.disabled = !isSmart; });
  $('#group').disabled = isTiles || !isSmart;
}

// ── Config ─────────────────────────────────────────────
async function loadConfig() {
  try {
    state.config = await (await fetch('/api/config')).json();
    document.querySelectorAll('#fuel-toggle .tab').forEach((b) => {
      const ok = state.config.fuels[b.dataset.fuel];
      b.disabled = !ok;
    });
    if (!state.config.fuels.electricity && state.config.fuels.gas) {
      state.fuel = 'gas';
      activateTab('#fuel-toggle', document.querySelector('[data-fuel="gas"]'));
    }
    renderTariffNote();
  } catch (e) { console.error(e); }
}

function renderTariffNote() {
  const r = state.config?.rates;
  if (!r) return;
  const parts = [];
  for (const fuel of ['electricity', 'gas']) {
    const x = r[fuel];
    if (x && x.unitRate != null) {
      parts.push(`${fuel}: ${x.unitRate.toFixed(2)}p/kWh + ${(x.standingCharge ?? 0).toFixed(2)}p/day`
        + (x.source === 'account' ? '' : ' (manual)'));
    }
  }
  $('#tariff-note').textContent = parts.length
    ? parts.join('  ·  ')
    : 'Add tariff rates or OCTOPUS_ACCOUNT_NUMBER to .env to see cost estimates.';
}

// ── Summary cards ──────────────────────────────────────
async function loadSummary() {
  const el = $('#summary');
  try {
    const data = await (await fetch('/api/summary')).json();
    if (data.error) throw new Error(data.error);
    el.innerHTML = '';
    for (const fuel of ['electricity', 'gas']) {
      if (!data[fuel]) continue;
      el.appendChild(summaryCard(fuel, data[fuel]));
    }
    if (!el.children.length) el.innerHTML = '<div class="loading">No meters configured.</div>';
  } catch (e) {
    el.innerHTML = `<div class="error">Could not load summary: ${e.message}</div>`;
  }
}

function summaryCard(fuel, d) {
  const card = document.createElement('div');
  card.className = 'fuel-card';
  const badge = d.mode === 'readings' ? '<span class="badge">readings</span>' : '';
  const rows = (d.rows || []).map((r) => `
    <div class="metric-row">
      <span class="metric-label">${r.label}${r.estimated ? '<span class="est">est.</span>' : ''}</span>
      <span class="metric-val">${fmtKwh(r.kwh)}<span class="metric-cost">${fmtGbp(r.cost)}</span></span>
    </div>`).join('');
  card.innerHTML = `
    <div class="fuel-card-header">
      <span class="dot ${fuel}"></span>
      <h2>${cap(fuel)}</h2>
      ${badge}
    </div>
    ${rows || '<div class="metric-row"><span class="metric-label">No data yet</span></div>'}`;
  return card;
}

// ── Account drawer ─────────────────────────────────────
function openDrawer() {
  $('#account-drawer').classList.add('open');
  $('#drawer-overlay').classList.add('open');
  document.body.style.overflow = 'hidden';
  loadAccount();
}

function closeDrawer() {
  $('#account-drawer').classList.remove('open');
  $('#drawer-overlay').classList.remove('open');
  document.body.style.overflow = '';
}

async function loadAccount() {
  const el = $('#drawer-content');
  el.innerHTML = '<div class="loading">Loading account…</div>';
  try {
    const res = await fetch('/api/account');
    if (res.status === 400) {
      el.innerHTML = `
        <div class="drawer-section">
          <div class="section-label">Setup required</div>
          <p style="font-size:.83rem;color:var(--muted);line-height:1.6">
            Add <code style="font-size:.78rem;background:rgba(255,255,255,.06);padding:1px 5px;border-radius:4px">OCTOPUS_ACCOUNT_NUMBER</code>
            to your .env file to see account details, balance, and predictions.
          </p>
        </div>`;
      return;
    }
    const data = await res.json();
    if (data.error) throw new Error(data.error);
    el.innerHTML = renderAccount(data);
  } catch (e) {
    el.innerHTML = `<div class="error">${e.message}</div>`;
  }
}

function renderAccount({ accountNumber, balance, directDebit: dd, address, consumption: cons }) {
  let html = '';

  // ── Balance ──────────────────────────────────────────
  const isCredit = balance != null && balance >= 0;
  const cls = balance == null ? '' : isCredit ? 'credit' : 'debit';
  const statusText = balance == null ? '' : isCredit ? 'in credit' : 'in debit';

  html += `<div class="drawer-section">
    <div class="section-label">Balance</div>
    ${balance != null
      ? `<div class="balance-big ${cls}">${fmtGbp(Math.abs(balance))}</div>
         <div class="balance-status">${statusText}</div>`
      : '<div class="balance-status">Unavailable</div>'}
  </div>`;

  // ── Account details ──────────────────────────────────
  html += `<div class="drawer-section">
    <div class="section-label">Account details</div>
    ${accountNumber ? `<div class="account-number">${accountNumber}</div>` : ''}
    ${address?.length ? `<div class="account-address">${address.join('<br>')}</div>` : ''}
  </div>`;

  // ── Next payment ─────────────────────────────────────
  if (dd) {
    const nextDateStr = dd.nextDate
      ? new Date(dd.nextDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
      : null;
    html += `<div class="drawer-section">
      <div class="section-label">Next payment</div>
      ${nextDateStr ? `<div class="drawer-row"><span class="dl">Date</span><span class="dv">${nextDateStr}</span></div>` : ''}
      ${dd.amount != null ? `<div class="drawer-row"><span class="dl">Amount</span><span class="dv">${fmtGbp(dd.amount)}</span></div>` : ''}
      <div class="drawer-row"><span class="dl">Method</span><span class="dv">Direct debit${dd.paymentDay ? ` · day ${dd.paymentDay}` : ''}</span></div>
    </div>`;
  }

  // ── Consumption predictions ──────────────────────────
  if (cons && Object.keys(cons).length) {
    for (const fuel of ['electricity', 'gas']) {
      const c = cons[fuel];
      if (!c) continue;
      const icon = fuel === 'electricity' ? '⚡' : '🔥';
      const color = fuel === 'electricity' ? 'var(--elec)' : 'var(--gas)';
      const srcLabel = c.source === 'readings'
        ? `${c.basedOnDays} reading period${c.basedOnDays !== 1 ? 's' : ''}`
        : `last ${c.basedOnDays} days`;
      html += `<div class="drawer-section">
        <div class="section-label">
          <span class="drawer-fuel-title">
            <span style="color:${color}">${icon}</span> ${cap(fuel)}
          </span>
        </div>
        <div class="drawer-row"><span class="dl">Avg per day</span><span class="dv">${c.avgDaily.toFixed(1)} kWh</span></div>
        <div class="drawer-row"><span class="dl">Predicted / year</span><span class="dv">${Math.round(c.yearlyKwh).toLocaleString()} kWh</span></div>
        ${c.yearlyCost != null ? `<div class="drawer-row"><span class="dl">Est. yearly cost</span><span class="dv">${fmtGbp(c.yearlyCost)}</span></div>` : ''}
        <div class="drawer-note">Based on ${srcLabel}</div>
      </div>`;
    }
  }

  return html;
}

// ── Chart dispatch ─────────────────────────────────────
async function loadChart() {
  if (state.view === 'tiles') return loadTiles();
  if (state.source === 'readings') return loadReadings();
  return loadSmart();
}

async function loadSmart(isFallback = false) {
  const fuel = state.fuel;
  const from = $('#from').value, to = $('#to').value, group = $('#group').value;
  const msg = $('#chart-msg');
  msg.textContent = 'Loading…';
  msg.classList.remove('error');

  try {
    const url = `/api/consumption?fuel=${fuel}&from=${new Date(from).toISOString()}`
      + `&to=${new Date(to + 'T23:59:59').toISOString()}&group=${group}`;
    const data = await (await fetch(url)).json();
    if (data.error) throw new Error(data.error);

    if (!data.points.length) {
      if (!isFallback) { setSource('readings'); return loadReadings(); }
      msg.textContent = 'No half-hourly data for this range (smart-meter data can lag ~24h).';
      clearChart(); renderRangeTotals(null);
      return;
    }
    msg.textContent = '';
    renderRangeTotals(data);
    drawChart(fuel, data.points.map((p) => {
      const days = spanDays(p.start, p.end, group);
      const r = state.config?.rates?.[fuel];
      const energyCost = (r?.unitRate != null && p.kwh != null) ? (p.kwh * r.unitRate) / 100 : null;
      const standingCost = (days > 0 && r?.standingCharge != null) ? (r.standingCharge * days) / 100 : null;
      return {
        label: labelFor(p.start, group), title: fullDateLabel(p.start, group),
        value: p.kwh, cost: estCost(fuel, p.kwh, days),
        costKind: days > 0 ? 'full' : 'energy',
        energyCost, standingCost, days,
        rate: r?.unitRate ?? null, standingRate: r?.standingCharge ?? null,
      };
    }));
  } catch (e) {
    msg.textContent = 'Error: ' + e.message;
    msg.classList.add('error');
    clearChart();
  }
}

async function loadReadings() {
  const fuel = state.fuel;
  const msg = $('#chart-msg');
  msg.textContent = 'Loading readings…';
  msg.classList.remove('error');

  try {
    const data = await (await fetch(`/api/readings?fuel=${fuel}`)).json();
    if (data.error) throw new Error(data.error);

    if (!data || !data.points.length) {
      msg.textContent = 'Not enough submitted readings yet (need at least two).';
      clearChart(); renderRangeTotals(null);
      return;
    }
    msg.textContent = '';
    renderRangeTotals({ totalKwh: data.totalKwh, cost: data.cost });
    drawChart(fuel, data.points.map((p) => {
      const r = state.config?.rates?.[fuel];
      const days = p.days || 0;
      const energyCost = (r?.unitRate != null && p.kwh != null) ? (p.kwh * r.unitRate) / 100 : null;
      const standingCost = (days > 0 && r?.standingCharge != null) ? (r.standingCharge * days) / 100 : null;
      return {
        label: rangeLabel(p.start, p.end), title: rangeLabel(p.start, p.end),
        value: p.kwh, cost: p.cost != null ? p.cost : estCost(fuel, p.kwh, days),
        costKind: 'full', energyCost, standingCost, days,
        rate: r?.unitRate ?? null, standingRate: r?.standingCharge ?? null,
        sub: p.estimated ? 'incl. estimate' : null,
      };
    }));
  } catch (e) {
    msg.textContent = 'Error: ' + e.message;
    msg.classList.add('error');
    clearChart();
  }
}

function renderRangeTotals(data) {
  const el = $('#range-totals');
  if (!data) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  const c = data.cost || {};
  const stat = (k, v) => `<div class="stat"><span class="k">${k}</span><span class="v">${v}</span></div>`;
  el.innerHTML =
    stat('Total usage', fmtKwh(data.totalKwh)) +
    (c.total != null ? stat('Estimated cost', fmtGbp(c.total)) : '') +
    (c.energy != null ? stat('Energy', fmtGbp(c.energy)) : '') +
    (c.standing != null ? stat(`Standing (${c.days}d)`, fmtGbp(c.standing)) : '');
}

function labelFor(start, group) {
  const d = new Date(start);
  if (!group) return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  if (group === 'hour') return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit' });
  if (group === 'month') return d.toLocaleDateString('en-GB', { month: 'short', year: '2-digit' });
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}

function rangeLabel(start, end) {
  const o = { day: '2-digit', month: 'short' };
  return `${new Date(start).toLocaleDateString('en-GB', o)}–${new Date(end).toLocaleDateString('en-GB', o)}`;
}

function fullDateLabel(start, group) {
  const d = new Date(start);
  if (!group) return d.toLocaleString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  if (group === 'hour') return d.toLocaleString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit' }) + ':00';
  if (group === 'month') return d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  if (group === 'week') return 'Week of ' + d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  return d.toLocaleDateString('en-GB', { weekday: 'long', day: '2-digit', month: 'short', year: 'numeric' });
}

function estCost(fuel, kwh, standingDays = 0) {
  const r = state.config?.rates?.[fuel];
  if (!r || r.unitRate == null || kwh == null) return null;
  let cost = (kwh * r.unitRate) / 100;
  if (standingDays > 0 && r.standingCharge != null) cost += (r.standingCharge * standingDays) / 100;
  return cost;
}

function spanDays(start, end, group) {
  if (!group || group === 'hour') return 0;
  return Math.max(1, Math.round((new Date(end) - new Date(start)) / 86400000));
}

function drawChart(fuel, items) {
  const color = FUEL_COLORS[fuel];
  const cfg = {
    type: 'bar',
    data: {
      labels: items.map((i) => i.label),
      datasets: [{
        label: `${fuel} (kWh)`,
        data: items.map((i) => Number((i.value || 0).toFixed(3))),
        backgroundColor: color + 'cc', borderColor: color, borderWidth: 1,
        borderRadius: 4, maxBarThickness: 48,
        hoverBackgroundColor: color, hoverBorderColor: '#fff', hoverBorderWidth: 2,
      }],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { color: '#f0eeff' } },
        tooltip: {
          backgroundColor: 'rgba(13,10,36,.97)', borderColor: color, borderWidth: 1,
          titleColor: '#f0eeff', bodyColor: '#9b92cc',
          padding: 10, cornerRadius: 8, displayColors: false,
          titleFont: { weight: '600', size: 13 }, bodyFont: { size: 13 },
          callbacks: {
            title: (ctx) => items[ctx[0].dataIndex].title || items[ctx[0].dataIndex].label,
            label: (ctx) => `Usage: ${ctx.parsed.y} kWh`,
            afterLabel: (ctx) => {
              const it = items[ctx.dataIndex];
              const lines = [];
              if (it.energyCost != null) lines.push(`Energy: ${fmtGbp(it.energyCost)}`);
              if (it.standingCost != null) lines.push(`Standing (${it.days}d): ${fmtGbp(it.standingCost)}`);
              if (it.cost != null) {
                if (it.energyCost != null || it.standingCost != null) lines.push(`Total: ${fmtGbp(it.cost)}`);
                else lines.push(`Est. cost: ${fmtGbp(it.cost)}${it.costKind === 'energy' ? ' (energy only)' : ''}`);
              }
              if (it.rate != null || (it.standingRate != null && it.days > 0)) lines.push('');
              if (it.rate != null) lines.push(`Rate: ${it.rate.toFixed(2)}p/kWh`);
              if (it.standingRate != null && it.days > 0) lines.push(`Standing: ${it.standingRate.toFixed(2)}p/day`);
              if (it.sub) lines.push(it.sub);
              return lines;
            },
          },
        },
      },
      scales: {
        x: { ticks: { color: '#9b92cc', maxRotation: 60, autoSkip: true, maxTicksLimit: 18 }, grid: { color: 'rgba(255,255,255,.04)' } },
        y: { ticks: { color: '#9b92cc' }, grid: { color: 'rgba(255,255,255,.04)' }, title: { display: true, text: 'kWh', color: '#9b92cc' } },
      },
    },
  };
  if (chart) { chart.data = cfg.data; chart.options = cfg.options; chart.update(); }
  else chart = new Chart($('#chart'), cfg);
}

function clearChart() { if (chart) { chart.destroy(); chart = null; } }

// ── Tile view ──────────────────────────────────────────
function hexToRgba(hex, alpha) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha.toFixed(2)})`;
}

async function loadTiles() {
  const fuel = state.fuel;
  const from = $('#from').value, to = $('#to').value;
  const msg = $('#tile-msg');
  msg.textContent = 'Loading…';
  msg.classList.remove('error');
  $('#tiles').innerHTML = '';

  try {
    const url = `/api/consumption?fuel=${fuel}&from=${new Date(from).toISOString()}`
      + `&to=${new Date(to + 'T23:59:59').toISOString()}&group=day`;
    const data = await (await fetch(url)).json();
    if (data.error) throw new Error(data.error);

    if (!data.points.length) {
      const rdata = await (await fetch(`/api/readings?fuel=${fuel}`)).json();
      if (rdata.error) throw new Error(rdata.error);
      if (!rdata.points?.length) {
        msg.textContent = 'No data available. Smart-meter data can lag ~24h; add OCTOPUS_ACCOUNT_NUMBER for submitted readings.';
        renderRangeTotals(null);
        $('#tile-source-badge').classList.add('hidden');
        return;
      }
      msg.textContent = '';
      $('#tile-source-badge').classList.remove('hidden');
      renderRangeTotals({ totalKwh: rdata.totalKwh, cost: rdata.cost });
      renderTiles(fuel, rdata);
      return;
    }
    msg.textContent = '';
    $('#tile-source-badge').classList.add('hidden');
    renderRangeTotals(data);
    renderTiles(fuel, data);
  } catch (e) {
    msg.textContent = 'Error: ' + e.message;
    msg.classList.add('error');
  }
}

function renderTiles(fuel, data) {
  const color = FUEL_COLORS[fuel];
  const values = data.points.map((p) => p.kwh || 0);
  const maxKwh = Math.max(...values, 0.001);
  const minKwh = Math.min(...values);
  const spread = maxKwh - minKwh || 1;
  const container = $('#tiles');
  container.innerHTML = '';
  const tooltip = $('#tile-tooltip');

  data.points.forEach((p) => {
    const kwh = p.kwh || 0;
    const intensity = 0.13 + 0.72 * ((kwh - minKwh) / spread);
    const d = new Date(p.start);
    const days = Math.max(1, Math.round((new Date(p.end) - d) / 86400000));
    const multiDay = days > 1;
    const shortLabel = multiDay
      ? rangeLabel(p.start, p.end)
      : d.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short' });
    const longLabel = multiDay
      ? rangeLabel(p.start, p.end)
      : d.toLocaleDateString('en-GB', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });

    const r = state.config?.rates?.[fuel];
    const energyCost = r?.unitRate != null ? (kwh * r.unitRate) / 100 : null;
    const standingCost = r?.standingCharge != null ? (r.standingCharge * days) / 100 : null;
    const totalCost = energyCost != null || standingCost != null ? (energyCost || 0) + (standingCost || 0) : null;

    const tile = document.createElement('div');
    tile.className = `day-tile ${fuel}`;
    tile.style.background = hexToRgba(color, intensity);
    tile.innerHTML = `
      <span class="tile-date">${shortLabel}</span>
      <span class="tile-kwh">${kwh.toFixed(2)}</span>
      <span class="tile-unit">kWh</span>
      ${totalCost != null ? `<span class="tile-cost">${fmtGbp(totalCost)}</span>` : ''}`;

    tile.addEventListener('mouseenter', () => {
      let rows = `<div class="tt-row"><span>Usage</span><span>${kwh.toFixed(3)} kWh</span></div>`;
      if (energyCost != null) rows += `<div class="tt-row"><span>Energy</span><span>${fmtGbp(energyCost)}</span></div>`;
      if (standingCost != null) rows += `<div class="tt-row"><span>Standing (${days}d)</span><span>${fmtGbp(standingCost)}</span></div>`;
      if (totalCost != null) rows += `<div class="tt-row"><span>Total</span><span>${fmtGbp(totalCost)}</span></div>`;
      if (r?.unitRate != null || r?.standingCharge != null) rows += `<div class="tt-sep"></div>`;
      if (r?.unitRate != null) rows += `<div class="tt-row"><span>Rate</span><span>${r.unitRate.toFixed(2)}p/kWh</span></div>`;
      if (r?.standingCharge != null) rows += `<div class="tt-row"><span>Standing</span><span>${r.standingCharge.toFixed(2)}p/day</span></div>`;
      tooltip.innerHTML = `<div class="tt-date">${longLabel}</div>${rows}`;
      tooltip.classList.add('visible');
      positionTooltip(tile);
    });
    tile.addEventListener('mouseleave', () => tooltip.classList.remove('visible'));
    container.appendChild(tile);
  });
}

function positionTooltip(tile) {
  const tt = $('#tile-tooltip');
  const rect = tile.getBoundingClientRect();
  const ttW = tt.offsetWidth || 190, ttH = tt.offsetHeight || 120;
  let top = rect.bottom + 8, left = rect.left + (rect.width - ttW) / 2;
  if (top + ttH > window.innerHeight - 8) top = rect.top - ttH - 8;
  left = Math.max(8, Math.min(left, window.innerWidth - ttW - 8));
  tt.style.top = `${top}px`;
  tt.style.left = `${left}px`;
}

init();
