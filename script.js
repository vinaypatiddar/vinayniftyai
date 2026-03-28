// ════════════════════════════════════════════
//  GLOBALS
// ════════════════════════════════════════════
let token = '',
  optRows = [],
  spot = 24756,
  vix = 14.5;
let autoOn = false,
  autoTmr = null,
  isLive = false;
let selectedExpiry = '',
  expiryDaysMap = {};
let oiHistory = []; // time-series for OI history table
let lastCeOI = 0,
  lastPeOI = 0;
let volHistory = []; // volume snapshots for trend

// ════════════════════════════════════════════
//  UTILS
// ════════════════════════════════════════════
const $ = (id) => document.getElementById(id);
const fmtN = (n, d = 2) => (n != null ? +n.toFixed(d) : "—");
const fmtOI = (n) => {
  n = n || 0;
  if (n >= 1e7) return (n / 1e7).toFixed(2) + "Cr";
  if (n >= 1e5) return (n / 1e5).toFixed(1) + "L";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return String(Math.round(n));
};
const fmtChg = (n) => {
  if (n == null) return { t: "—", c: "neu" };
  return {
    t: (n > 0 ? "+" : "") + n.toFixed(1) + "%",
    c: n > 1 ? "up" : n < -1 ? "dn" : "neu",
  };
};
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// Black-Scholes
function normCDF(x) {
  const a1 = 0.254829592,
    a2 = -0.284496736,
    a3 = 1.421413741,
    a4 = -1.453152027,
    a5 = 1.061405429,
    p = 0.3275911;
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + p * x);
  const y =
    1 -
    ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return 0.5 * (1 + sign * y);
}
function normPDF(x) {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}
function bsGreeks(S, K, T, r, sigma, type) {
  if (T <= 0 || sigma <= 0)
    return { delta: 0, gamma: 0, theta: 0, vega: 0, rho: 0, price: 0 };
  const sqrtT = Math.sqrt(T),
    d1 =
      (Math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / (sigma * sqrtT),
    d2 = d1 - sigma * sqrtT;
  const nd1 = normCDF(d1),
    nd2 = normCDF(d2),
    nd1n = normCDF(-d1),
    nd2n = normCDF(-d2),
    pdf1 = normPDF(d1),
    ert = Math.exp(-r * T);
  let price, delta, theta, rho;
  if (type === "CE") {
    price = S * nd1 - K * ert * nd2;
    delta = nd1;
    theta = (-S * pdf1 * sigma) / (2 * sqrtT) - r * K * ert * nd2;
    theta /= 365;
    rho = (K * T * ert * nd2) / 100;
  } else {
    price = K * ert * nd2n - S * nd1n;
    delta = nd1 - 1;
    theta = (-S * pdf1 * sigma) / (2 * sqrtT) + r * K * ert * nd2n;
    theta /= 365;
    rho = (-K * T * ert * nd2n) / 100;
  }
  const gamma = pdf1 / (S * sigma * sqrtT),
    vega = (S * pdf1 * sqrtT) / 100;
  return { price: Math.max(0, price), delta, gamma, theta, vega, rho };
}

// ════════════════════════════════════════════
//  DEMO GENERATOR
// ════════════════════════════════════════════
function genDemo(S) {
  const rows = [];
  const atm = Math.round(S / 50) * 50;
  const T = 14 / 365,
    r = 0.065;
  for (let st = atm - 1500; st <= atm + 1500; st += 50) {
    const dist = Math.abs(st - S);
    const sig = 0.135 + (dist / S) * 0.6 + (Math.random() - 0.5) * 0.01;
    const ceG = bsGreeks(S, st, T, r, sig, "CE");
    const peG = bsGreeks(
      S,
      st,
      T,
      r,
      sig + (Math.random() - 0.4) * 0.015,
      "PE"
    );
    const ceOI = Math.round(800000 * Math.exp(-dist / 700) + Math.random() * 150000);
    const peOI = Math.round(750000 * Math.exp(-dist / 680) + Math.random() * 140000);
    rows.push({
      strike_price: st,
      calloptions: {
        marketdata: {
          oi: ceOI,
          oi_day_change_percentage: (Math.random() - 0.4) * 25,
          volume: Math.round(ceOI * 0.12),
          iv: parseFloat((sig * 100).toFixed(2)),
          ltp: parseFloat(ceG.price.toFixed(2)),
          delta: parseFloat(ceG.delta.toFixed(4)),
          gamma: parseFloat(ceG.gamma.toFixed(6)),
          theta: parseFloat(ceG.theta.toFixed(4)),
          vega: parseFloat(ceG.vega.toFixed(4)),
        },
      },
      putoptions: {
        marketdata: {
          oi: peOI,
          oi_day_change_percentage: (Math.random() - 0.4) * 25,
          volume: Math.round(peOI * 0.11),
          iv: parseFloat((sig * 100 + 1 + Math.random()).toFixed(2)),
          ltp: parseFloat(peG.price.toFixed(2)),
          delta: parseFloat(peG.delta.toFixed(4)),
          gamma: parseFloat(peG.gamma.toFixed(6)),
          theta: parseFloat(peG.theta.toFixed(4)),
          vega: parseFloat(peG.vega.toFixed(4)),
        },
      },
    });
  }
  return rows;
}

// ════════════════════════════════════════════
//  API (Upstox v2)
// ════════════════════════════════════════════
async function apiGet(ep, params = {}) {
  const url = new URL(`https://api.upstox.com/v2/${ep}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const r = await fetch(url.toString(), {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  if (!r.ok) {
    let e = `HTTP ${r.status}`;
    try {
      const j = await r.json();
      e = j.errors?.[0]?.message || j.message || e;
    } catch {}
    throw new Error(e);
  }
  return r.json();
}

async function connectLive() {
  token = $("tkIn").value.trim();
  if (!token) {
    loadDemo();
    return;
  }
  setStatus("load", "Connecting to Upstox…");
  $("connectBtn").textContent = "⟳ Connecting…";
  try {
    const pd = await apiGet("user/profile");
    const p = pd.data;
    $("acctBar").classList.add("show");
    $("acctAv").textContent = (p.user_name || "U").charAt(0).toUpperCase();
    $("acctName").textContent = p.user_name || "Account Holder";
    $("acctMeta").textContent = `${p.user_id || p.email || ""} · ${new Date().toLocaleString(
      "en-IN"
    )}`;
    $("liveLabel").textContent = "● LIVE";
    await loadExpiries();
    isLive = true;
    $("connectBtn").textContent = "✓ CONNECTED";
    $("connectBtn").style.background = "var(--green)";
    await doFetch();
  } catch (e) {
    isLive = false;
    $("connectBtn").textContent = "⚡ CONNECT";
    setStatus("err", "Connection failed: " + e.message);
  }
}

async function loadExpiries() {
  const d = await apiGet("option/contract", { instrument_key: "NSE_INDEX|Nifty 50" });
  const raw = d.data || [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const map = {};
  raw.forEach((x) => {
    if (x.expiry) {
      const dd = new Date(x.expiry);
      map[x.expiry] = Math.max(1, Math.round((dd - today) / 86400000));
    }
  });
  expiryDaysMap = map;
  const exps = Object.keys(map)
    .sort()
    .slice(0, 12);
  const sel = $("expSel");
  sel.innerHTML = "";
  exps.forEach((e) => {
    const o = document.createElement("option");
    o.value = e;
    o.textContent = `${e} (${map[e]}d)`;
    sel.appendChild(o);
  });
  selectedExpiry = exps[0] || "";
}

async function doFetch() {
  if (!isLive) {
    loadDemo();
    return;
  }
  selectedExpiry = $("expSel").value || selectedExpiry;
  setStatus("load", "Fetching live data…");
  try {
    await liveFetch();
  } catch (e) {
    setStatus("err", "Error: " + e.message);
  }
}

async function loadDemo() {
  isLive = false;
  $("liveLabel").textContent = "DEMO";
  await delay(150);
  const chg = (Math.random() - 0.4) * 180;
  spot = 24756 + chg;
  vix = 12 + Math.random() * 6;
  optRows = genDemo(spot);
  updateHeader(spot, chg);
  renderAll();
  setStatus("ok", "Demo data loaded — " + new Date().toLocaleTimeString());
}

async function liveFetch() {
  const ltpD = await apiGet("market-quote/ltp", { instrument_key: "NSE_INDEX|Nifty 50" });
  const key = Object.keys(ltpD.data || {})[0];
  spot = ltpD.data?.[key]?.last_price || ltpD.data?.[key]?.ltp || spot;
  if (!selectedExpiry) await loadExpiries();
  const expiry = $("expSel").value || selectedExpiry;
  const chainD = await apiGet("option/chain", {
    instrument_key: "NSE_INDEX|Nifty 50",
    expiry_date: expiry,
  });
  const raw = chainD.data || [];
  optRows = raw.sort((a, b) => a.strike_price - b.strike_price);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const daysLeft = Math.max(1, Math.round((new Date(expiry) - today) / 86400000));
  const T = daysLeft / 365,
    rf = 0.065;
  optRows.forEach((row) => {
    const ce = row.call_options || row.calloptions || {};
    const pe = row.put_options || row.putoptions || {};
    if (!row.calloptions) row.calloptions = ce;
    if (!row.putoptions) row.putoptions = pe;
    const cemd = ce.market_data || ce.marketdata || {};
    const pemd = pe.market_data || pe.marketdata || {};
    if (!ce.marketdata) ce.marketdata = cemd;
    if (!pe.marketdata) pe.marketdata = pemd;
    cemd.ltp = cemd.ltp || cemd.last_price || 0;
    cemd.oi = cemd.oi || cemd.open_interest || 0;
    cemd.volume = cemd.volume || cemd.total_volume || 0;
    pemd.ltp = pemd.ltp || pemd.last_price || 0;
    pemd.oi = pemd.oi || pemd.open_interest || 0;
    pemd.volume = pemd.volume || pemd.total_volume || 0;
    const ceg = ce.option_greeks || ce.greeks || {};
    const peg = pe.option_greeks || pe.greeks || {};
    if (ceg.delta != null) {
      cemd.delta = ceg.delta;
      cemd.gamma = ceg.gamma;
      cemd.theta = ceg.theta;
      cemd.vega = ceg.vega;
      cemd.iv = cemd.iv || (ceg.iv || 0) * 100;
    } else if (cemd.ltp > 0) {
      const iv = Math.max(0.01, (cemd.iv || 15) / 100);
      const g = bsGreeks(spot, row.strike_price, T, rf, iv, "CE");
      cemd.delta = g.delta;
      cemd.gamma = g.gamma;
      cemd.theta = g.theta;
      cemd.vega = g.vega;
    }
    if (peg.delta != null) {
      pemd.delta = peg.delta;
      pemd.gamma = peg.gamma;
      pemd.theta = peg.theta;
      pemd.vega = peg.vega;
      pemd.iv = pemd.iv || (peg.iv || 0) * 100;
    } else if (pemd.ltp > 0) {
      const iv = Math.max(0.01, (pemd.iv || 15) / 100);
      const g = bsGreeks(spot, row.strike_price, T, rf, iv, "PE");
      pemd.delta = g.delta;
      pemd.gamma = g.gamma;
      pemd.theta = g.theta;
      pemd.vega = g.vega;
    }
  });
  updateHeader(spot, 0);
  renderAll();
  setStatus("ok", `Live · ${expiry} · ${new Date().toLocaleTimeString()}`);
}

function updateHeader(S, chg) {
  $("spotVal").textContent = S.toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const pct = ((chg / S) * 100).toFixed(2);
  $("spotChg").textContent =
    (chg >= 0 ? "▲ +" : "▼ ") +
    Math.abs(chg).toFixed(2) +
    " (" +
    (chg >= 0 ? "+" : "") +
    pct +
    "%)";
  $("spotChg").className = "spot-chg " + (chg >= 0 ? "up" : "dn");
}

// ════════════════════════════════════════════
//  CORE COMPUTATIONS
// ════════════════════════════════════════════
function findATM() {
  if (!optRows.length) return Math.round(spot / 50) * 50;
  return optRows.reduce(
    (b, r) =>
      Math.abs(r.strike_price - spot) < Math.abs(b - spot) ? r.strike_price : b,
    optRows[0].strike_price
  );
}

function computeOI() {
  let ce = 0,
    pe = 0,
    ceVol = 0,
    peVol = 0;
  optRows.forEach((r) => {
    ce += r.calloptions?.marketdata?.oi || 0;
    pe += r.putoptions?.marketdata?.oi || 0;
    ceVol += r.calloptions?.marketdata?.volume || 0;
    peVol += r.putoptions?.marketdata?.volume || 0;
  });
  const total = ce + pe || 1;
  const diff = pe - ce;
  const diffPct = total ? (diff / total) * 100 : 0;
  return {
    ce,
    pe,
    total,
    ceVol,
    peVol,
    diff,
    diffPct,
    cePct: (ce / total) * 100,
    pePct: (pe / total) * 100,
    pcr: ce ? pe / ce : 0,
  };
}

function computeSR() {
  const atm = findATM();
  const above = optRows.filter((r) => r.strike_price > atm);
  const below = optRows.filter((r) => r.strike_price < atm);
  const topCE = [...above].sort(
    (a, b) => (b.calloptions?.marketdata?.oi || 0) - (a.calloptions?.marketdata?.oi || 0)
  );
  const topPE = [...below].sort(
    (a, b) => (b.putoptions?.marketdata?.oi || 0) - (a.putoptions?.marketdata?.oi || 0)
  );
  const r1 = topCE[0],
    r2 = topCE[1],
    s1 = topPE[0],
    s2 = topPE[1];
  return {
    atm,
    res1: r1?.strike_price || atm + 500,
    res1OI: r1?.calloptions?.marketdata?.oi || 0,
    res1Vol: r1?.calloptions?.marketdata?.volume || 0,
    res1Chg: r1?.calloptions?.marketdata?.oi_day_change_percentage || 0,
    res2: r2?.strike_price || atm + 1000,
    res2OI: r2?.calloptions?.marketdata?.oi || 0,
    res2Vol: r2?.calloptions?.marketdata?.volume || 0,
    res2Chg: r2?.calloptions?.marketdata?.oi_day_change_percentage || 0,
    sup1: s1?.strike_price || atm - 500,
    sup1OI: s1?.putoptions?.marketdata?.oi || 0,
    sup1Vol: s1?.putoptions?.marketdata?.volume || 0,
    sup1Chg: s1?.putoptions?.marketdata?.oi_day_change_percentage || 0,
    sup2: s2?.strike_price || atm - 1000,
    sup2OI: s2?.putoptions?.marketdata?.oi || 0,
    sup2Vol: s2?.putoptions?.marketdata?.volume || 0,
    sup2Chg: s2?.putoptions?.marketdata?.oi_day_change_percentage || 0,
  };
}

// ════════════════════════════════════════════
//  RENDER INTEL STRIP
// ════════════════════════════════════════════
function renderIntel(oi, sr) {
  $("totCeOI").textContent = fmtOI(oi.ce);
  $("totPeOI").textContent = fmtOI(oi.pe);
  $("totCeVol").textContent = "Vol: " + fmtOI(oi.ceVol);
  $("totPeVol").textContent = "Vol: " + fmtOI(oi.peVol);
  // Put-Call OI difference in %
  const diffPct = oi.diffPct;
  $("oiDiffPct").textContent = (diffPct >= 0 ? "+" : "") + diffPct.toFixed(2) + "%";
  $("oiDiffPct").style.color = diffPct > 0 ? "var(--green)" : "var(--red)";
  $("oiDiffNote").textContent =
    diffPct > 5
      ? "Strong PE excess → Bullish"
      : diffPct > 0
      ? "PE heavier → Mild Bullish"
      : diffPct > -5
      ? "CE heavier → Mild Bearish"
      : "Strong CE excess → Bearish";
  $("pcrBig").textContent = oi.pcr.toFixed(3);
  $("pcrHdr").textContent = oi.pcr.toFixed(3);
  // ATM
  $("atmBig").textContent = sr.atm;
  const atmRow = optRows.find((r) => r.strike_price === sr.atm) || {};
  const atmIV =
    ((atmRow.calloptions?.marketdata?.iv || 0) +
      (atmRow.putoptions?.marketdata?.iv || 0)) /
    2;
  $("atmNote").textContent = "ATM IV: " + atmIV.toFixed(1) + "%";
  $("atmIVHdr").textContent = atmIV.toFixed(1) + "%";
  // VIX
  $("vixBig").textContent = vix.toFixed(2);
  $("vixVal").textContent = vix.toFixed(2);
  $("vixNote").textContent =
    vix < 13 ? "Low — Calm" : vix < 18 ? "Normal" : vix < 25 ? "Elevated" : "High Fear";
  // VIX range
  const dailyPct = vix / Math.sqrt(252);
  const dailyMove = (spot * dailyPct) / 100;
  $("vixMove").textContent = "±" + dailyMove.toFixed(0);
  $("vixLow").textContent = (spot - dailyMove).toFixed(0);
  $("vixSpot").textContent = spot.toFixed(0);
  $("vixHigh").textContent = (spot + dailyMove).toFixed(0);
  $(
    "vixFormula"
  ).textContent = `VIX ${vix.toFixed(2)} ÷ √252 = ${dailyPct.toFixed(
    2
  )}% daily move → ±${dailyMove.toFixed(0)} pts`;
  // PCR gauge
  const pcr = oi.pcr;
  let pcrSig, pcrColor, pcrDetail, needlePct;
  if (pcr >= 1.5) {
    pcrSig = "🚀 STRONGLY BULLISH";
    pcrColor = "var(--green)";
    pcrDetail = "Extreme put writing — strong bullish signal";
    needlePct = 92;
  } else if (pcr >= 1.2) {
    pcrSig = "📈 BULLISH";
    pcrColor = "var(--green)";
    pcrDetail = "Put OI dominates — buyers expect upside";
    needlePct = 78;
  } else if (pcr >= 1.0) {
    pcrSig = "🔼 MILD BULLISH";
    pcrColor = "var(--teal)";
    pcrDetail = "Slight put bias — cautiously bullish";
    needlePct = 65;
  } else if (pcr >= 0.8) {
    pcrSig = "➡️ NEUTRAL";
    pcrColor = "var(--amber)";
    pcrDetail = "Balanced OI — no clear directional bias";
    needlePct = 50;
  } else if (pcr >= 0.7) {
    pcrSig = "🔽 MILD BEARISH";
    pcrColor = "var(--amber)";
    pcrDetail = "Call OI growing — slight bearish tilt";
    needlePct = 38;
  } else if (pcr >= 0.5) {
    pcrSig = "📉 BEARISH";
    pcrColor = "var(--red)";
    pcrDetail = "Call OI dominant — downside protection buying";
    needlePct = 24;
  } else {
    pcrSig = "💥 STRONGLY BEARISH";
    pcrColor = "var(--red)";
    pcrDetail = "Extreme call writing — strong bearish sentiment";
    needlePct = 8;
  }
  $("pcrSig").textContent = pcrSig;
  $("pcrSig").style.color = pcrColor;
  $("pcrSigDetail").textContent = pcrDetail;
  $("pcrNote").textContent = pcrSig.replace(/[^\w\s→↑↓]/g, "").trim();
  $("pcrNeedle").style.left = needlePct + "%";
}

// ════════════════════════════════════════════
//  RENDER S/R CHIPS
// ════════════════════════════════════════════
function renderSR(sr) {
  const chgColor = (v) => (v > 0 ? "var(--green)" : v < 0 ? "var(--red)" : "var(--muted2)");
  const chgStr = (v) => (v != null ? (v > 0 ? "+" : "") + v.toFixed(1) + "%" : "—");

  $("scRes2").textContent = sr.res2;
  $("scRes2OI").textContent = "OI: " + fmtOI(sr.res2OI);
  $("scRes2Vol").textContent = "Vol: " + fmtOI(sr.res2Vol);
  $("scRes2Chg").style.color = chgColor(sr.res2Chg);
  $("scRes2Chg").textContent = "OI Chg: " + chgStr(sr.res2Chg);
  $("scRes2Dist").textContent = "+" + (sr.res2 - spot).toFixed(0) + " pts above";

  $("scRes1").textContent = sr.res1;
  $("scRes1OI").textContent = "OI: " + fmtOI(sr.res1OI);
  $("scRes1Vol").textContent = "Vol: " + fmtOI(sr.res1Vol);
  $("scRes1Chg").style.color = chgColor(sr.res1Chg);
  $("scRes1Chg").textContent = "OI Chg: " + chgStr(sr.res1Chg);
  $("scRes1Dist").textContent = "+" + (sr.res1 - spot).toFixed(0) + " pts above";

  $("scAtm").textContent = sr.atm;
  $("scAtmNote").textContent = "Spot: " + spot.toFixed(0);

  $("scSup1").textContent = sr.sup1;
  $("scSup1OI").textContent = "OI: " + fmtOI(sr.sup1OI);
  $("scSup1Vol").textContent = "Vol: " + fmtOI(sr.sup1Vol);
  $("scSup1Chg").style.color = chgColor(sr.sup1Chg);
  $("scSup1Chg").textContent = "OI Chg: " + chgStr(sr.sup1Chg);
  $("scSup1Dist").textContent = "-" + (spot - sr.sup1).toFixed(0) + " pts below";

  $("scSup2").textContent = sr.sup2;
  $("scSup2OI").textContent = "OI: " + fmtOI(sr.sup2OI);
  $("scSup2Vol").textContent = "Vol: " + fmtOI(sr.sup2Vol);
  $("scSup2Chg").style.color = chgColor(sr.sup2Chg);
  $("scSup2Chg").textContent = "OI Chg: " + chgStr(sr.sup2Chg);
  $("scSup2Dist").textContent = "-" + (spot - sr.sup2).toFixed(0) + " pts below";

  const spread = sr.res1 - sr.sup1;
  const pos = ((spot - sr.sup1) / spread) * 100;
  $("scTrend").textContent =
    pos > 65 ? "📈 Near Resistance" : pos < 35 ? "📉 Near Support" : "⚖️ Mid Range";
}

// ════════════════════════════════════════════
//  RENDER NEARBY INTRADAY S/R ZONES
// ════════════════════════════════════════════
function renderNearSR() {
  if (!optRows.length) return;
  const above = optRows
    .filter((r) => r.strike_price > spot)
    .sort((a, b) => a.strike_price - b.strike_price);
  const below = optRows
    .filter((r) => r.strike_price <= spot)
    .sort((a, b) => b.strike_price - a.strike_price);
  const r1 = above[0],
    r2 = above[1],
    s1 = below[0],
    s2 = below[1];
  const maxOI = Math.max(
    r1?.calloptions?.marketdata?.oi || 0,
    r2?.calloptions?.marketdata?.oi || 0,
    s1?.putoptions?.marketdata?.oi || 0,
    s2?.putoptions?.marketdata?.oi || 0,
    1
  );

  function fillChip(strikeEl, distEl, oiEl, volEl, barEl, row, type, label) {
    const md = type === "R" ? row?.calloptions?.marketdata : row?.putoptions?.marketdata;
    const strike = row?.strike_price || 0;
    const dist = Math.abs(strike - spot).toFixed(0);
    const oi = md?.oi || 0;
    const vol = md?.volume || 0;
    const barPct = Math.min(100, ((oi / maxOI) * 100).toFixed(1));
    strikeEl.textContent = strike || "—";
    distEl.textContent = `${dist} pts ${type === "R" ? "above" : "below"} · ${label}`;
    oiEl.textContent = `OI: ${fmtOI(oi)}`;
    volEl.textContent = `Vol: ${fmtOI(vol)}`;
    barEl.style.width = barPct + "%";
  }
  fillChip(
    $("nsrR1Strike"),
    $("nsrR1Dist"),
    $("nsrR1OI"),
    $("nsrR1Vol"),
    $("nsrR1Bar"),
    r1,
    "R",
    "R-NEAR"
  );
  fillChip(
    $("nsrR2Strike"),
    $("nsrR2Dist"),
    $("nsrR2OI"),
    $("nsrR2Vol"),
    $("nsrR2Bar"),
    r2,
    "R",
    "R-FAR"
  );
  fillChip(
    $("nsrS1Strike"),
    $("nsrS1Dist"),
    $("nsrS1OI"),
    $("nsrS1Vol"),
    $("nsrS1Bar"),
    s1,
    "S",
    "S-NEAR"
  );
  fillChip(
    $("nsrS2Strike"),
    $("nsrS2Dist"),
    $("nsrS2OI"),
    $("nsrS2Vol"),
    $("nsrS2Bar"),
    s2,
    "S",
    "S-FAR"
  );

  $("nsrSpot").textContent = spot.toFixed(0);
  const distR = r1 ? r1.strike_price - spot : 500;
  const distS = s1 ? spot - s1.strike_price : 500;
  const rangeSpan = distR + distS || 1;
  const posPct = (distS / rangeSpan) * 100;
  $("nsrZoneDot").style.left = posPct.toFixed(1) + "%";
  $("nsrZonePct").textContent = posPct.toFixed(0) + "% from S1";
  let zoneLabel, zoneColor;
  if (posPct > 75) {
    zoneLabel = "⚠️ Near Resistance";
    zoneColor = "var(--red)";
  } else if (posPct < 25) {
    zoneLabel = "⚠️ Near Support";
    zoneColor = "var(--green)";
  } else if (posPct > 55) {
    zoneLabel = "🔼 Upper Half";
    zoneColor = "var(--amber)";
  } else if (posPct < 45) {
    zoneLabel = "🔽 Lower Half";
    zoneColor = "var(--teal)";
  } else {
    zoneLabel = "⚖️ Mid Zone";
    zoneColor = "var(--cyan)";
  }
  $("nsrZoneLabel").textContent = zoneLabel;
  $("nsrZoneLabel").style.color = zoneColor;
  $(
    "nsrZoneNote"
  ).textContent = `R-NEAR in ${distR.toFixed(0)}pts · S-NEAR in ${distS.toFixed(0)}pts`;
}

// ════════════════════════════════════════════
//  RENDER VOLUME PUT-CALL DIFFERENCE & TREND
// ════════════════════════════════════════════
function renderVolume(oi) {
  const ceVol = oi.ceVol,
    peVol = oi.peVol;
  const volTotal = ceVol + peVol || 1;
  const volDiff = peVol - ceVol;
  const volDiffPct = (volDiff / volTotal) * 100;
  const volPCR = ceVol ? peVol / ceVol : 0;

  $("volCE").textContent = fmtOI(ceVol);
  $("volPE").textContent = fmtOI(peVol);
  $("volDiffPct").textContent = (volDiffPct >= 0 ? "+" : "") + volDiffPct.toFixed(2) + "%";
  $("volDiffPct").style.color = volDiffPct > 0 ? "var(--green)" : "var(--red)";
  $("volDiffNote").textContent =
    volDiffPct > 8
      ? "Strong Put Vol excess → Bullish"
      : volDiffPct > 0
      ? "Put Vol heavier → Mild Bullish"
      : volDiffPct > -8
      ? "Call Vol heavier → Mild Bearish"
      : "Strong Call Vol → Bearish";
  $("volPCR").textContent = volPCR.toFixed(3);
  const vpcrNote =
    volPCR >= 1.5
      ? "🚀 Strongly Bullish"
      : volPCR >= 1.2
      ? "📈 Bullish"
      : volPCR >= 0.9
      ? "➡️ Neutral"
      : volPCR >= 0.7
      ? "📉 Mild Bear"
      : "💥 Bearish";
  $("volPCRNote").textContent = vpcrNote;

  // Record to history
  volHistory.unshift({
    ceVol,
    peVol,
    volDiffPct,
    volPCR,
    t: new Date().toLocaleTimeString(),
  });
  if (volHistory.length > 12) volHistory.pop();

  // Trend calculation
  function calcTrend(arr) {
    if (arr.length < 2) return { sig: "→ COLLECTING", note: "Need more snapshots", dir: 0 };
    const recent = arr.slice(0, Math.min(4, arr.length));
    let up = 0,
      dn = 0;
    for (let i = 0; i < recent.length - 1; i++) {
      if (recent[i] > recent[i + 1]) up++;
      else if (recent[i] < recent[i + 1]) dn++;
    }
    if (up >= 2 && up > dn) return { sig: "↑ RISING", note: "Volume building up", dir: 1 };
    if (dn >= 2 && dn > up) return { sig: "↓ FALLING", note: "Volume tapering off", dir: -1 };
    return { sig: "→ FLAT", note: "Volume steady", dir: 0 };
  }
  const ceVolArr = volHistory.map((v) => v.ceVol);
  const peVolArr = volHistory.map((v) => v.peVol);
  const pcrArr = volHistory.map((v) => v.volPCR);
  const ceTrend = calcTrend(ceVolArr);
  const peTrend = calcTrend(peVolArr);
  const pcrTrend = calcTrend(pcrArr);

  const ceColor =
    ceTrend.dir > 0 ? "var(--green)" : ceTrend.dir < 0 ? "var(--red)" : "var(--muted2)";
  const peColor =
    peTrend.dir > 0 ? "var(--green)" : peTrend.dir < 0 ? "var(--red)" : "var(--muted2)";
  $("volCETrend").textContent = "Trend: " + ceTrend.sig;
  $("volCETrend").style.color = ceColor;
  $("volPETrend").textContent = "Trend: " + peTrend.sig;
  $("volPETrend").style.color = peColor;
  $("volCETrendBig").textContent = ceTrend.sig;
  $("volCETrendBig").style.color = ceColor;
  $("volCETrendNote").textContent = ceTrend.note;
  $("volPETrendBig").textContent = peTrend.sig;
  $("volPETrendBig").style.color = peColor;
  $("volPETrendNote").textContent = peTrend.note;

  // Bias shift
  let biasStr, biasColor, biasNote;
  if (peTrend.dir > 0 && ceTrend.dir <= 0) {
    biasStr = "⬆ PUT SURGE";
    biasColor = "var(--green)";
    biasNote = "Put vol rising, call flat/down → Bullish";
  } else if (ceTrend.dir > 0 && peTrend.dir <= 0) {
    biasStr = "⬇ CALL SURGE";
    biasColor = "var(--red)";
    biasNote = "Call vol rising, put flat/down → Bearish";
  } else if (peTrend.dir > 0 && ceTrend.dir > 0) {
    biasStr = "↕ BOTH RISING";
    biasColor = "var(--amber)";
    biasNote = "Both rising — high activity, unclear bias";
  } else if (peTrend.dir < 0 && ceTrend.dir < 0) {
    biasStr = "↘ BOTH FALLING";
    biasColor = "var(--muted2)";
    biasNote = "Activity drying up — consolidation likely";
  } else {
    biasStr = "→ STABLE";
    biasColor = "var(--cyan)";
    biasNote = "No clear volume shift";
  }
  $("volBiasBig").textContent = biasStr;
  $("volBiasBig").style.color = biasColor;
  $("volBiasNote").textContent = biasNote;

  // Surge detection (latest vs avg)
  if (volHistory.length >= 4) {
    const avgCE =
      ceVolArr.slice(1).reduce((a, b) => a + b, 0) / (ceVolArr.length - 1);
    const avgPE =
      peVolArr.slice(1).reduce((a, b) => a + b, 0) / (peVolArr.length - 1);
    const ceSurge = avgCE > 0 ? ceVol / avgCE : 1;
    const peSurge = avgPE > 0 ? peVol / avgPE : 1;
    if (ceSurge > 1.5 && ceSurge > peSurge) {
      $("volSurge").textContent = "🔴 CE SPIKE x" + ceSurge.toFixed(1);
      $("volSurge").style.color = "var(--red)";
      $("volSurgeNote").textContent =
        "Call vol " + ((ceSurge - 1) * 100).toFixed(0) + "% above avg";
    } else if (peSurge > 1.5 && peSurge > ceSurge) {
      $("volSurge").textContent = "🟢 PE SPIKE x" + peSurge.toFixed(1);
      $("volSurge").style.color = "var(--green)";
      $("volSurgeNote").textContent =
        "Put vol " + ((peSurge - 1) * 100).toFixed(0) + "% above avg";
    } else {
      $("volSurge").textContent = "✅ NORMAL";
      $("volSurge").style.color = "var(--muted2)";
      $("volSurgeNote").textContent = "No abnormal volume surge";
    }
  } else {
    $("volSurge").textContent = "— COLLECTING";
    $("volSurge").style.color = "var(--muted2)";
    $("volSurgeNote").textContent = "Need 4+ snapshots";
  }

  // Sparklines
  function drawSparkline(elId, arr, cls) {
    const el = $(elId);
    if (!el) return;
    el.innerHTML = "";
    const max = Math.max(...arr) || 1;
    arr
      .slice(0, 8)
      .reverse()
      .forEach((v) => {
        const bar = document.createElement("div");
        bar.className = "vs-bar " + cls;
        bar.style.height = Math.max(2, (v / max) * 24).toFixed(0) + "px";
        el.appendChild(bar);
      });
  }
  drawSparkline("volCESparkline", ceVolArr, "ce");
  drawSparkline("volPESparkline", peVolArr, "pe");
  drawSparkline("volPCRSparkline", pcrArr, "ce");
}

// ════════════════════════════════════════════
//  RENDER REVERSAL RADAR
// ════════════════════════════════════════════
function renderReversal(oi, sr) {
  const pcr = oi.pcr;
  const distRes = sr.res1 - spot;
  const distSup = spot - sr.sup1;
  const nearerDist = Math.min(distRes, distSup);
  const nearerType = distRes < distSup ? "Resistance" : "Support";

  // ATM OI ratio
  const atmBand = optRows.filter((r) => Math.abs(r.strike_price - sr.atm) <= 150);
  const atmCE = atmBand.reduce((s, r) => s + (r.calloptions?.marketdata?.oi || 0), 0);
  const atmPE = atmBand.reduce((s, r) => s + (r.putoptions?.marketdata?.oi || 0), 0);
  const atmPCR = atmCE ? atmPE / atmCE : 1;

  // OI Shift
  let oiSig, oiNote;
  if (atmPCR > 1.5) {
    oiSig = "⬆ PUT BUILD";
    oiNote = "Heavy PE near ATM → Strong support";
  } else if (atmPCR > 1.1) {
    oiSig = "⬆ BULLISH TILT";
    oiNote = "PE>CE at ATM → Mild upside bias";
  } else if (atmPCR < 0.6) {
    oiSig = "⬇ CALL BUILD";
    oiNote = "Heavy CE near ATM → Strong resistance";
  } else if (atmPCR < 0.9) {
    oiSig = "⬇ BEARISH TILT";
    oiNote = "CE>PE at ATM → Mild downside bias";
  } else {
    oiSig = "↔ BALANCED";
    oiNote = "Equal CE/PE near ATM → Range bound";
  }

  // PCR trend from history
  let pcrTrend, pcrTrendNote;
  if (oiHistory.length >= 3) {
    const prev = oiHistory[oiHistory.length - 2]?.pcr || pcr;
    const pp = oiHistory[oiHistory.length - 3]?.pcr || prev;
    if (pcr > prev && prev > pp) {
      pcrTrend = "↑ RISING";
      pcrTrendNote = "PCR building → Bullish momentum";
    } else if (pcr < prev && prev < pp) {
      pcrTrend = "↓ FALLING";
      pcrTrendNote = "PCR dropping → Bearish momentum";
    } else if (pcr >= 1 && prev < 1) {
      pcrTrend = "⬆ BULL CROSS";
      pcrTrendNote = "PCR crossed above 1.0 → Bullish flip!";
    } else if (pcr < 1 && prev >= 1) {
      pcrTrend = "⬇ BEAR CROSS";
      pcrTrendNote = "PCR crossed below 1.0 → Bearish flip!";
    } else {
      pcrTrend = "→ STABLE";
      pcrTrendNote = "PCR steady — no crossover";
    }
  } else {
    pcrTrend = "→ COLLECTING";
    pcrTrendNote = "Need 3+ snapshots for trend";
  }

  // Wall distance
  const wallStr =
    nearerDist < 100
      ? "🔥 AT WALL"
      : nearerDist < 200
      ? "⚠️ NEAR WALL"
      : nearerDist < 400
      ? "📍 APPROACHING"
      : "✅ IN RANGE";
  const wallNote = `${nearerDist.toFixed(
    0
  )} pts from ${nearerType} @ ${distRes < distSup ? sr.res1 : sr.sup1}`;

  // Reversal score
  const srScore =
    nearerDist < 100 ? 40 : nearerDist < 200 ? 28 : nearerDist < 350 ? 18 : 8;
  const pcrScore =
    pcr > 1.5 || pcr < 0.5
      ? 28
      : pcr > 1.3 || pcr < 0.7
      ? 18
      : pcr > 1.1 || pcr < 0.9
      ? 10
      : 4;
  const oiScore = Math.abs(atmPCR - 1) > 0.5 ? 16 : Math.abs(atmPCR - 1) > 0.25 ? 10 : 4;
  const vixScore = vix > 22 ? 14 : vix > 18 ? 10 : vix < 12 ? 8 : 4;
  const total = Math.min(96, srScore + pcrScore + oiScore + vixScore);
  let riskLbl, riskColor;
  if (total >= 70) {
    riskLbl = "HIGH (" + total + "%)";
    riskColor = "var(--red)";
  } else if (total >= 45) {
    riskLbl = "MEDIUM (" + total + "%)";
    riskColor = "var(--amber)";
  } else {
    riskLbl = "LOW (" + total + "%)";
    riskColor = "var(--green)";
  }

  // Prediction
  let pred, predNote, predColor;
  const bullRev = nearerType === "Support" && atmPCR > 1.2 && pcr > 1.0;
  const bearRev = nearerType === "Resistance" && atmPCR < 0.8 && pcr < 1.0;
  if (bullRev) {
    pred = "⬆ BULL REVERSAL";
    predNote = "Bounce from support likely";
    predColor = "var(--green)";
  } else if (bearRev) {
    pred = "⬇ BEAR REVERSAL";
    predNote = "Rejection at resistance likely";
    predColor = "var(--red)";
  } else if (total > 55) {
    pred = "↔ WATCH ZONE";
    predNote = "Elevated risk — monitor closely";
    predColor = "var(--amber)";
  } else {
    pred = "▶ CONTINUATION";
    predNote = "Trend likely to continue";
    predColor = "var(--cyan)";
  }

  $("revRisk").textContent = riskLbl;
  $("revRisk").style.color = riskColor;
  $("revRiskNote").textContent = "SR+PCR+OI+VIX composite";
  $("revOI").textContent = oiSig;
  $("revOINote").textContent = oiNote;
  $("revPCR").textContent = pcrTrend;
  $("revPCRNote").textContent = pcrTrendNote;
  $("revWall").textContent = wallStr;
  $("revWallNote").textContent = wallNote;
  $("revPred").textContent = pred;
  $("revPred").style.color = predColor;
  $("revPredNote").textContent = predNote;
}

// ════════════════════════════════════════════
//  RENDER OPTION CHAIN
// ════════════════════════════════════════════
function renderChain(sr) {
  const tb = $("chainBody");
  tb.innerHTML = "";
  const atm = sr.atm;
  const rng = parseInt($("rngSel").value) || 1500;
  const vis = optRows.filter((r) => Math.abs(r.strike_price - atm) <= rng);
  $("chainCount").textContent = `(${vis.length} strikes)`;
  const maxCeOI = Math.max(...vis.map((r) => r.calloptions?.marketdata?.oi || 0)) || 1;
  const maxPeOI = Math.max(...vis.map((r) => r.putoptions?.marketdata?.oi || 0)) || 1;
  const totalCE =
    vis.reduce((s, r) => s + (r.calloptions?.marketdata?.oi || 0), 0) || 1;
  const totalPE =
    vis.reduce((s, r) => s + (r.putoptions?.marketdata?.oi || 0), 0) || 1;

  vis.forEach((row, i) => {
    const isATM = row.strike_price === atm;
    const isRes1 = row.strike_price === sr.res1;
    const isRes2 = row.strike_price === sr.res2;
    const isSup1 = row.strike_price === sr.sup1;
    const isSup2 = row.strike_price === sr.sup2;
    const ce = row.calloptions?.marketdata || {};
    const pe = row.putoptions?.marketdata || {};
    const ceChg = fmtChg(ce.oi_day_change_percentage);
    const peChg = fmtChg(pe.oi_day_change_percentage);
    const ceBar = (((ce.oi || 0) / maxCeOI) * 100).toFixed(1);
    const peBar = (((pe.oi || 0) / maxPeOI) * 100).toFixed(1);
    const cePctOfTotal = (((ce.oi || 0) / totalCE) * 100).toFixed(1);
    const pePctOfTotal = (((pe.oi || 0) / totalPE) * 100).toFixed(1);
    const tr = document.createElement("tr");
    if (isATM) tr.classList.add("atm-row");
    if (isRes1) tr.classList.add("sr-res1");
    else if (isRes2) tr.classList.add("sr-res2");
    if (isSup1) tr.classList.add("sr-sup1");
    else if (isSup2) tr.classList.add("sr-sup2");

    // Strike label extras
    let strikeExtra = "";
    if (isATM) strikeExtra += '<span class="atm-tag">ATM</span>';
    if (isRes1) strikeExtra += '<span class="sr-tag sr-tag-r">R1</span>';
    if (isRes2) strikeExtra += '<span class="sr-tag sr-tag-r">R2</span>';
    if (isSup1) strikeExtra += '<span class="sr-tag sr-tag-s">S1</span>';
    if (isSup2) strikeExtra += '<span class="sr-tag sr-tag-s">S2</span>';

    tr.innerHTML = `
      <td class="td-ce oi-rel"><span class="oi-val">${fmtOI(ce.oi)}</span><div class="oi-bg ce" style="width:${ceBar}%"></div></td>
      <td class="td-ce" style="color:var(--blue2);font-size:10px">${cePctOfTotal}%</td>
      <td class="td-ce"><span class="col-chg ${ceChg.c}">${ceChg.t}</span></td>
      <td class="td-ce" style="color:var(--muted2)">${fmtOI(ce.volume)}</td>
      <td class="td-ce col-iv">${fmtN(ce.iv, 1)}</td>
      <td class="td-ce col-ltp">₹${fmtN(ce.ltp)}</td>
      <td class="td-sk ${isATM ? "atm" : ""}">${row.strike_price}${strikeExtra}</td>
      <td class="td-pe col-ltp">₹${fmtN(pe.ltp)}</td>
      <td class="td-pe col-iv">${fmtN(pe.iv, 1)}</td>
      <td class="td-pe" style="color:var(--muted2)">${fmtOI(pe.volume)}</td>
      <td class="td-pe"><span class="col-chg ${peChg.c}">${peChg.t}</span></td>
      <td class="td-pe" style="color:var(--red);font-size:10px">${pePctOfTotal}%</td>
      <td class="td-pe oi-rel"><span class="oi-val">${fmtOI(pe.oi)}</span><div class="oi-bg pe" style="width:${peBar}%"></div></td>
    `;
    tb.appendChild(tr);
  });
}

// ════════════════════════════════════════════
//  RENDER OI HISTORY TABLE
// ════════════════════════════════════════════
function recordOIHistory(oi, sr) {
  const t = new Date().toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const ceDelta = lastCeOI ? oi.ce - lastCeOI : null;
  const peDelta = lastPeOI ? oi.pe - lastPeOI : null;
  lastCeOI = oi.ce;
  lastPeOI = oi.pe;
  const volTotal = oi.ceVol + oi.peVol || 1;
  const volDiffPct = ((oi.peVol - oi.ceVol) / volTotal) * 100;
  const volPCR = oi.ceVol ? oi.peVol / oi.ceVol : 0;
  oiHistory.unshift({
    t,
    ce: oi.ce,
    pe: oi.pe,
    diffPct: oi.diffPct,
    pcr: oi.pcr,
    ceDelta,
    peDelta,
    volDiffPct,
    volPCR,
    res1: sr.res1,
    res1OI: sr.res1OI,
    res1Vol: sr.res1Vol,
    res1Chg: sr.res1Chg,
    sup1: sr.sup1,
    sup1OI: sr.sup1OI,
    sup1Vol: sr.sup1Vol,
    sup1Chg: sr.sup1Chg,
  });
  if (oiHistory.length > 30) oiHistory.pop();
}

function renderOIHistory() {
  const tb = $("oiHistBody");
  tb.innerHTML = "";
  if (!oiHistory.length) {
    tb.innerHTML =
      '<tr><td colspan="19" style="color:var(--muted2);padding:16px;text-align:center">No history yet — refresh to record snapshots</td></tr>';
    return;
  }
  oiHistory.forEach((h, i) => {
    const pcr = h.pcr;
    let pcrSig, pcrClass;
    if (pcr >= 1.2) {
      pcrSig = "🚀 BULLISH";
      pcrClass = "pcr-bull";
    } else if (pcr >= 1.0) {
      pcrSig = "↑ MILD BULL";
      pcrClass = "pcr-bull";
    } else if (pcr >= 0.8) {
      pcrSig = "→ NEUTRAL";
      pcrClass = "pcr-neut";
    } else if (pcr >= 0.7) {
      pcrSig = "↓ MILD BEAR";
      pcrClass = "pcr-bear";
    } else {
      pcrSig = "📉 BEARISH";
      pcrClass = "pcr-bear";
    }

    const ceDClass = h.ceDelta > 0 ? "oi-rise" : h.ceDelta < 0 ? "oi-fall" : "oi-flat";
    const peDClass = h.peDelta > 0 ? "oi-rise" : h.peDelta < 0 ? "oi-fall" : "oi-flat";
    const diffPct = h.diffPct;
    const r1ChgCls = h.res1Chg > 0 ? "oi-rise" : h.res1Chg < 0 ? "oi-fall" : "oi-flat";
    const s1ChgCls = h.sup1Chg > 0 ? "oi-rise" : h.sup1Chg < 0 ? "oi-fall" : "oi-flat";
    const vdPct = h.volDiffPct != null ? h.volDiffPct : null;
    const vPCR = h.volPCR != null ? h.volPCR : null;
    const vdClass =
      vdPct > 0 ? "pcr-bull" : vdPct < 0 ? "pcr-bear" : "pcr-neut";
    const vPCRClass =
      vPCR >= 1 ? "pcr-bull" : vPCR >= 0.8 ? "pcr-neut" : "pcr-bear";

    let bias, biasColor;
    if (pcr >= 1.2) {
      bias = "📈 BULLISH";
      biasColor = "var(--green)";
    } else if (pcr >= 1.0) {
      bias = "🔼 MILD BULL";
      biasColor = "var(--teal)";
    } else if (pcr >= 0.8) {
      bias = "➡️ NEUTRAL";
      biasColor = "var(--amber)";
    } else {
      bias = "📉 BEARISH";
      biasColor = "var(--red)";
    }

    const tr = document.createElement("tr");
    if (i === 0) tr.style.fontWeight = "700";
    tr.innerHTML = `
      <td style="color:${i === 0 ? "var(--cyan)" : "var(--muted2)"};font-size:10px;white-space:nowrap">${h.t}${
      i === 0
        ? '<br><span style="font-size:8px;background:rgba(0,229,255,.15);color:var(--cyan);padding:1px 4px;border-radius:3px">LATEST</span>'
        : ""
    }</td>
      <td style="color:var(--blue2)">${fmtOI(h.ce)}</td>
      <td style="color:var(--red)">${fmtOI(h.pe)}</td>
      <td style="color:${
        diffPct >= 0 ? "var(--green)" : "var(--red)"
      };font-weight:700;font-size:13px">${diffPct >= 0 ? "+" : ""}${diffPct.toFixed(2)}%</td>
      <td style="color:var(--cyan);font-weight:700">${pcr.toFixed(3)}</td>
      <td class="${vdClass}">${
      vdPct != null ? (vdPct >= 0 ? "+" : "") + vdPct.toFixed(2) + "%" : "—"
    }</td>
      <td class="${vPCRClass}">${vPCR != null ? vPCR.toFixed(3) : "—"}</td>
      <td class="${pcrClass}">${pcrSig}</td>
      <td class="${ceDClass}">${
      h.ceDelta != null ? (h.ceDelta >= 0 ? "+" : "") + fmtOI(h.ceDelta) : "—"
    }</td>
      <td class="${peDClass}">${
      h.peDelta != null ? (h.peDelta >= 0 ? "+" : "") + fmtOI(h.peDelta) : "—"
    }</td>
      <td style="border-left:1px solid var(--border2);color:var(--red);font-family:var(--head);font-size:14px;font-weight:800">${h.res1}</td>
      <td style="color:var(--red)">${fmtOI(h.res1OI)}</td>
      <td style="color:var(--muted2)">${fmtOI(h.res1Vol)}</td>
      <td class="${r1ChgCls}">${
      h.res1Chg != null ? (h.res1Chg >= 0 ? "+" : "") + h.res1Chg.toFixed(1) + "%" : "—"
    }</td>
      <td style="border-left:1px solid var(--border2);color:var(--green);font-family:var(--head);font-size:14px;font-weight:800">${h.sup1}</td>
      <td style="color:var(--green)">${fmtOI(h.sup1OI)}</td>
      <td style="color:var(--muted2)">${fmtOI(h.sup1Vol)}</td>
      <td class="${s1ChgCls}">${
      h.sup1Chg != null ? (h.sup1Chg >= 0 ? "+" : "") + h.sup1Chg.toFixed(1) + "%" : "—"
    }</td>
      <td style="border-left:1px solid var(--border2);color:${biasColor};font-weight:700">${bias}</td>
    `;
    tb.appendChild(tr);
  });
}

// ════════════════════════════════════════════
//  RENDER ALL
// ════════════════════════════════════════════
function renderAll() {
  const oi = computeOI();
  const sr = computeSR();
  // Simulated VIX update in demo
  if (!isLive) vix = 12 + Math.random() * 6;
  renderIntel(oi, sr);
  renderSR(sr);
  renderNearSR();
  renderVolume(oi);
  renderGreekFever();
  renderReversal(oi, sr);
  renderChain(sr);
  recordOIHistory(oi, sr);
  renderOIHistory();
}

// ════════════════════════════════════════════
//  STORAGE KEYS
// ════════════════════════════════════════════
const LS_KEYS = "np_keys";
const LS_USERS = "np_users";
const LS_PAYS = "np_payments";
const LS_CFG = "np_config";
const LS_ACT = "np_activated";
const LS_SESS = "np_session";

// ── defaults ──
const DEFAULT_CFG = {
  upiId: "niftypro@upi",
  upiName: "NIFTY PRO Owner",
  upiBank: "UPI Payment",
  adminUser: "niftypro_admin",
  adminPass: "NiftyPro@2025!",
  prices: { 30: 199, 90: 499, 180: 799, 365: 1299, 9999: 2499 },
};

function getCfg() {
  try {
    return Object.assign({}, DEFAULT_CFG, JSON.parse(localStorage.getItem(LS_CFG) || "{}"));
  } catch {
    return DEFAULT_CFG;
  }
}
function saveCfg(c) {
  localStorage.setItem(LS_CFG, JSON.stringify(c));
}
function getKeys() {
  try {
    return JSON.parse(localStorage.getItem(LS_KEYS) || "[]");
  } catch {
    return [];
  }
}
function saveKeys(k) {
  localStorage.setItem(LS_KEYS, JSON.stringify(k));
}
function getUsers() {
  try {
    return JSON.parse(localStorage.getItem(LS_USERS) || "[]");
  } catch {
    return [];
  }
}
function saveUsers(u) {
  localStorage.setItem(LS_USERS, JSON.stringify(u));
}
function getPays() {
  try {
    return JSON.parse(localStorage.getItem(LS_PAYS) || "[]");
  } catch {
    return [];
  }
}
function savePays(p) {
  localStorage.setItem(LS_PAYS, JSON.stringify(p));
}
function getSession() {
  try {
    return JSON.parse(localStorage.getItem(LS_SESS) || "null");
  } catch {
    return null;
  }
}
function saveSession(s) {
  localStorage.setItem(LS_SESS, JSON.stringify(s));
}
function clearSession() {
  localStorage.removeItem(LS_SESS);
}

let currentUser = null,
  selectedPlanDays = 180,
  selectedPlanPrice = 799;

// ── QR Generator ──
let qrInstance = null;
function generateQR(text) {
  const el = document.getElementById("qrCanvas");
  if (!el) return;
  // Use simple pixel QR via canvas
  el.width = 110;
  el.height = 110;
  const ctx = el.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, 110, 110);
  ctx.fillStyle = "#000";
  ctx.font = "7px monospace";
  ctx.textAlign = "center";
  // Draw simple UPI text display (real QR needs library)
  try {
    if (window.QRCode) {
      const div = document.createElement("div");
      new window.QRCode(div, {
        text,
        width: 110,
        height: 110,
        colorDark: "#000",
        colorLight: "#fff",
      });
      setTimeout(() => {
        const img = div.querySelector("img") || div.querySelector("canvas");
        if (img) {
          const i = new Image();
          i.onload = () => {
            ctx.clearRect(0, 0, 110, 110);
            ctx.fillStyle = "#fff";
            ctx.fillRect(0, 0, 110, 110);
            ctx.drawImage(i, 0, 0, 110, 110);
          };
          i.src = img.src || img.toDataURL();
        }
      }, 100);
    } else {
      // Fallback: draw UPI string as pattern indicator
      ctx.fillStyle = "#000";
      for (let r = 0; r < 7; r++)
        for (let c = 0; c < 7; c++) {
          if ((r < 3 || r > 3) && (c < 3 || c > 3))
            ctx.fillRect(10 + c * 13, 10 + r * 13, 11, 11);
        }
      ctx.fillStyle = "#000";
      ctx.font = "bold 8px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("UPI PAY", 55, 75);
      ctx.font = "6px sans-serif";
      const upi = text.split("pa=")[1] || text;
      ctx.fillText(upi.slice(0, 16), 55, 85);
    }
  } catch (e) {
    console.log(e);
  }
}

function updateQR() {
  const cfg = getCfg();
  const upiStr = `upi://pay?pa=${cfg.upiId}&pn=${encodeURIComponent(
    cfg.upiName
  )}&am=${selectedPlanPrice}&cu=INR`;
  generateQR(upiStr);
  const el = document.getElementById("upiIdText");
  if (el) el.textContent = cfg.upiId;
  const n = document.getElementById("dispUpiName");
  if (n) n.textContent = cfg.upiName;
  const b = document.getElementById("dispUpiBank");
  if (b) b.textContent = cfg.upiBank;
  const a = document.getElementById("payAmountDisp");
  if (a) a.textContent = "₹" + selectedPlanPrice;
}

function copyUPI() {
  const cfg = getCfg();
  navigator.clipboard.writeText(cfg.upiId).catch(() => {});
  const el = document.getElementById("upiIdText");
  if (el) {
    const orig = el.style.color;
    el.style.color = "var(--cyan)";
    setTimeout(() => (el.style.color = orig), 1200);
  }
}

// ── Screen router ──
function showScreen(id) {
  ["screenAuth", "screenPay", "screenPending", "screenActivate"].forEach((s) => {
    const el = document.getElementById(s);
    if (el) el.style.display = "none";
  });
  const t = document.getElementById(id);
  if (t) t.style.display = "";
}

function switchAuthTab(tab) {
  document.getElementById("loginForm").style.display = tab === "login" ? "" : "none";
  document.getElementById("signupForm").style.display = tab === "signup" ? "" : "none";
  document.getElementById("tabLogin").classList.toggle("active", tab === "login");
  document.getElementById("tabSignup").classList.toggle("active", tab === "signup");
}

// ── User Auth ──
function userLogin() {
  const email = document.getElementById("loginEmail").value.trim().toLowerCase();
  const pass = document.getElementById("loginPass").value;
  const err = document.getElementById("loginErr");
  err.textContent = "";
  if (!email || !pass) {
    err.textContent = "Please enter email and password.";
    return;
  }
  const users = getUsers();
  const u = users.find((x) => x.email === email && x.pass === btoa(pass));
  if (!u) {
    err.textContent = "❌ Invalid email or password.";
    return;
  }
  currentUser = u;
  saveSession({ email: u.email, name: u.name });
  document.getElementById("payUserName").textContent = "Hi, " + u.name;
  afterLogin(u);
}

function afterLogin(u) {
  // Check if already activated
  const act = JSON.parse(localStorage.getItem(LS_ACT) || "null");
  if (act && new Date(act.expires) >= new Date()) {
    document.getElementById("authModal").classList.remove("show");
    isActivated = true;
    loadDemo();
    return;
  }
  // Check for pending payment
  const pays = getPays();
  const pending = pays.find((p) => p.email === u.email && p.status === "pending");
  if (pending) {
    document.getElementById("pendingUTR").textContent = pending.utr;
    showScreen("screenPending");
    return;
  }
  // No key — show activate or buy
  showScreen("screenActivate");
}

function userSignup() {
  const name = document.getElementById("signName").value.trim();
  const email = document.getElementById("signEmail").value.trim().toLowerCase();
  const phone = document.getElementById("signPhone").value.trim();
  const pass = document.getElementById("signPass").value;
  const pass2 = document.getElementById("signPass2").value;
  const err = document.getElementById("signupErr");
  const ok = document.getElementById("signupOk");
  err.textContent = "";
  ok.textContent = "";
  if (!name || !email || !pass) {
    err.textContent = "Please fill all required fields.";
    return;
  }
  if (pass.length < 6) {
    err.textContent = "Password must be at least 6 characters.";
    return;
  }
  if (pass !== pass2) {
    err.textContent = "Passwords do not match.";
    return;
  }
  const users = getUsers();
  if (users.find((u) => u.email === email)) {
    err.textContent = "❌ This email is already registered.";
    return;
  }
  const nu = {
    name,
    email,
    phone,
    pass: btoa(pass),
    registered: new Date().toISOString().split("T")[0],
    status: "active",
    licenseKey: null,
  };
  users.push(nu);
  saveUsers(users);
  currentUser = nu;
  saveSession({ email: nu.email, name: nu.name });
  ok.textContent = "✅ Account created! Redirecting…";
  document.getElementById("payUserName").textContent = "Hi, " + name;
  setTimeout(() => {
    showScreen("screenPay");
    updateQR();
  }, 900);
}

// ── Plan selection ──
function selectPlan(chip, days, price) {
  document.querySelectorAll(".plan-chip").forEach((c) => c.classList.remove("selected"));
  chip.classList.add("selected");
  selectedPlanDays = days;
  selectedPlanPrice = price;
  updateQR();
}

// ── Payment submission ──
function submitPayment() {
  const utr = document.getElementById("utrInput").value.trim();
  const err = document.getElementById("payErr");
  const ok = document.getElementById("payOk");
  err.textContent = "";
  ok.textContent = "";
  if (!utr || utr.length < 6) {
    err.textContent = "Please enter a valid UTR / transaction number.";
    return;
  }
  if (!currentUser) {
    err.textContent = "Session expired. Please login again.";
    return;
  }
  const cfg = getCfg();
  const pays = getPays();
  const planLabel = selectedPlanDays === 9999 ? "Lifetime" : selectedPlanDays + " Days";
  pays.push({
    email: currentUser.email,
    name: currentUser.name,
    plan: planLabel,
    planDays: selectedPlanDays,
    amount: selectedPlanPrice,
    utr,
    date: new Date().toISOString().split("T")[0],
    status: "pending",
  });
  savePays(pays);
  ok.textContent = "✅ Payment proof submitted successfully!";
  document.getElementById("pendingUTR").textContent = utr;
  setTimeout(() => showScreen("screenPending"), 1000);
}

// ── Key activation ──
function fmtKey(el) {
  let v = el.value.replace(/[^A-Z0-9]/gi, "").toUpperCase().slice(0, 16);
  let o = "";
  for (let i = 0; i < v.length; i++) {
    if (i > 0 && i % 4 === 0) o += "-";
    o += v[i];
  }
  el.value = o;
}

function activateLicense() {
  const inp = document.getElementById("actKeyIn");
  const err = document.getElementById("actErr");
  const ok = document.getElementById("actOk");
  doActivate(inp, err, ok);
}
function activateLicense2() {
  const inp = document.getElementById("actKeyIn2");
  const err = document.getElementById("actErr2");
  const ok = document.getElementById("actOk2");
  doActivate(inp, err, ok);
}
function doActivate(inp, err, ok) {
  const key = inp.value.trim().toUpperCase();
  err.textContent = "";
  ok.textContent = "";
  if (key.length < 19) {
    err.textContent = "Enter a complete 16-character key.";
    return;
  }
  const keys = getKeys();
  const idx = keys.findIndex((k) => k.key === key);
  if (idx === -1) {
    err.textContent = "❌ Invalid key. Please check and try again.";
    return;
  }
  const k = keys[idx];
  if (k.status === "revoked") {
    err.textContent = "❌ This key has been revoked. Contact admin.";
    return;
  }
  if (k.status === "expired" || new Date(k.expires) < new Date()) {
    keys[idx].status = "expired";
    saveKeys(keys);
    err.textContent = "❌ This key has expired.";
    return;
  }
  if (
    k.status === "used" &&
    k.usedDevice &&
    k.usedDevice !== navigator.userAgent.slice(0, 80)
  ) {
    err.textContent = "⚠️ Key already activated on another device. Contact admin.";
    return;
  }
  keys[idx].status = "used";
  keys[idx].usedOn = new Date().toISOString().split("T")[0];
  keys[idx].usedDevice = navigator.userAgent.slice(0, 80);
  saveKeys(keys);
  localStorage.setItem(
    LS_ACT,
    JSON.stringify({
      key,
      plan: k.plan,
      planDays: k.planDays,
      expires: k.expires,
      activatedOn: new Date().toISOString(),
    })
  );
  ok.textContent = "✅ License activated! Welcome to NIFTY PRO!";
  setTimeout(() => {
    document.getElementById("authModal").classList.remove("show");
    isActivated = true;
    loadDemo();
  }, 1400);
}

function enterDemo() {
  document.getElementById("authModal").classList.remove("show");
  const wm = document.createElement("div");
  wm.style.cssText =
    "position:fixed;top:50%;left:50%;transform:translate(-50%,-50%) rotate(-30deg);font-family:Barlow Condensed,sans-serif;font-size:80px;font-weight:800;color:rgba(255,255,255,.025);pointer-events:none;z-index:1;white-space:nowrap;user-select:none;letter-spacing:4px";
  wm.textContent = "DEMO MODE";
  document.body.appendChild(wm);
  loadDemo();
}

function checkActivation() {
  const act = JSON.parse(localStorage.getItem(LS_ACT) || "null");
  if (act && (new Date(act.expires) >= new Date() || act.planDays === 9999)) {
    isActivated = true;
    document.getElementById("authModal").classList.remove("show");
    loadDemo();
    return;
  }
  const sess = getSession();
  if (sess) {
    const users = getUsers();
    const u = users.find((x) => x.email === sess.email);
    if (u) {
      currentUser = u;
      document.getElementById("payUserName").textContent = "Hi, " + u.name;
      afterLogin(u);
      return;
    }
  }
  document.getElementById("authModal").classList.add("show");
  showScreen("screenAuth");
}

// ── Admin ──
function showAdminLogin() {
  document.getElementById("adminModal").classList.add("show");
  document.getElementById("admLoginScreen").style.display = "";
  document.getElementById("admDashScreen").style.display = "none";
  document.getElementById("admLoginErr").textContent = "";
}
function closeAdminModal() {
  document.getElementById("adminModal").classList.remove("show");
}

function adminLogin() {
  const u = document.getElementById("admUser").value.trim();
  const p = document.getElementById("admPass").value;
  const cfg = getCfg();
  if (u === cfg.adminUser && p === cfg.adminPass) {
    document.getElementById("admLoginScreen").style.display = "none";
    document.getElementById("admDashScreen").style.display = "";
    // Close auth modal — show software interface
    document.getElementById("authModal").classList.remove("show");
    renderAdminDash();
    loadDemo();
  } else {
    document.getElementById("admLoginErr").textContent = "❌ Invalid credentials.";
  }
}
function adminLogout() {
  document.getElementById("admDashScreen").style.display = "none";
  document.getElementById("admLoginScreen").style.display = "";
  document.getElementById("admUser").value = "";
  document.getElementById("admPass").value = "";
  document.getElementById("adminModal").classList.remove("show");
}

function admTab(id) {
  ["tabKeys", "tabUsers", "tabPayments", "tabSettings"].forEach((t) => {
    const el = document.getElementById(t);
    if (el) el.style.display = t === id ? "" : "none";
  });
  const navMap = {
    tabKeys: "navKeys",
    tabUsers: "navUsers",
    tabPayments: "navPayments",
    tabSettings: "navSettings",
  };
  Object.values(navMap).forEach((n) => {
    const el = document.getElementById(n);
    if (el) el.classList.remove("act");
  });
  const active = document.getElementById(navMap[id]);
  if (active) active.classList.add("act");
  if (id === "tabSettings") loadSettingsForm();
  if (id === "tabUsers") renderAdminUsers();
  if (id === "tabPayments") renderAdminPays();
}

function renderAdminDash() {
  renderAdminStats();
  renderAdminKeys();
}

function renderAdminStats() {
  const keys = getKeys();
  const users = getUsers();
  const pays = getPays();
  const now = new Date();
  let active = 0,
    used = 0,
    expired = 0;
  keys.forEach((k) => {
    if (k.status === "revoked") return;
    if (k.status === "expired" || new Date(k.expires) < now) expired++;
    else if (k.status === "used") used++;
    else active++;
  });
  const pending = pays.filter((p) => p.status === "pending").length;
  const ss = (n) => document.getElementById(n);
  if (ss("stTotal")) ss("stTotal").textContent = keys.length;
  if (ss("stActive")) ss("stActive").textContent = active;
  if (ss("stUsed")) ss("stUsed").textContent = used;
  if (ss("stExpired")) ss("stExpired").textContent = expired;
  if (ss("stUsers")) ss("stUsers").textContent = users.length;
  if (ss("stPending")) ss("stPending").textContent = pending;
}

function generateKeys() {
  const plan = parseInt(document.getElementById("genPlan").value);
  const note = document.getElementById("genNote").value.trim() || "—";
  const count = Math.min(50, parseInt(document.getElementById("genCount").value) || 1);
  const cfg = getCfg();
  const keys = getKeys();
  const newKeys = [];
  const now = new Date();
  const exp =
    plan === 9999
      ? "2099-12-31"
      : new Date(now.getTime() + plan * 86400000).toISOString().split("T")[0];
  const planLabel = plan === 9999 ? "Lifetime" : plan + " Days";
  for (let i = 0; i < count; i++) {
    let k;
    const c = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    do {
      const s = () =>
        Array.from({ length: 4 }, () => c[Math.floor(Math.random() * c.length)]).join("");
      k = `${s()}-${s()}-${s()}-${s()}`;
    } while (keys.find((x) => x.key === k));
    keys.push({
      key: k,
      status: "active",
      plan: planLabel,
      planDays: plan,
      note,
      created: now.toISOString().split("T")[0],
      expires: exp,
      usedOn: null,
      usedDevice: null,
    });
    newKeys.push(k);
  }
  saveKeys(keys);
  const out = document.getElementById("genOutput");
  out.style.display = "block";
  out.innerHTML =
    '<div style="color:var(--muted2);font-size:9px;margin-bottom:6px">GENERATED — Click to copy</div>' +
    newKeys
      .map(
        (k) =>
          `<div class="key-mono" onclick="copyText('${k}')" style="margin-bottom:3px">${k}</div>`
      )
      .join("");
  renderAdminStats();
  renderAdminKeys();
}

function renderAdminKeys() {
  const q = (document.getElementById("keySearch")?.value || "").toUpperCase();
  const flt = document.getElementById("keyFilter")?.value || "all";
  const now = new Date();
  let keys = getKeys().filter((k) => {
    if (q && !k.key.includes(q) && !k.note.toUpperCase().includes(q)) return false;
    if (flt === "all") return true;
    const s =
      k.status === "revoked"
        ? "revoked"
        : new Date(k.expires) < now && k.planDays !== 9999
        ? "expired"
        : k.status;
    return s === flt;
  });
  const tb = document.getElementById("admKeysTbody");
  if (!tb) return;
  tb.innerHTML = "";
  if (!keys.length) {
    tb.innerHTML =
      '<tr><td colspan="8" style="padding:16px;text-align:center;color:var(--muted2)">No keys found</td></tr>';
    return;
  }
  const now2 = new Date();
  keys
    .slice()
    .reverse()
    .forEach((k) => {
      const isExp =
        new Date(k.expires) < now2 && k.planDays !== 9999 && k.status !== "revoked";
      const status = k.status === "revoked" ? "revoked" : isExp ? "expired" : k.status;
      const cls =
        {
          active: "key-active",
          used: "key-used",
          expired: "key-expired",
          revoked: "key-revoked",
        }[status] || "";
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td><span class="key-mono" onclick="copyText('${k.key}')" title="Click to copy">${k.key}</span></td>
        <td class="${cls}">${status.toUpperCase()}</td>
        <td style="color:var(--muted2)">${k.plan}</td>
        <td style="color:var(--muted2);font-size:10px">${k.note}</td>
        <td style="color:var(--muted2);font-size:10px">${k.created}</td>
        <td style="color:var(--muted2);font-size:10px">${k.expires}</td>
        <td style="color:var(--muted2);font-size:10px">${k.usedOn || "—"}</td>
        <td>${
          status !== "revoked"
            ? `<button class="adm-btn adm-btn-del" style="font-size:9px;padding:3px 8px" onclick="revokeKey('${k.key}')">Revoke</button>`
            : '<span style="font-size:10px;color:var(--muted)">Revoked</span>'
        }</td>
      `;
      tb.appendChild(tr);
    });
}

function renderAdminUsers() {
  const users = getUsers();
  const tb = document.getElementById("admUsersTbody");
  if (!tb) return;
  tb.innerHTML = "";
  if (!users.length) {
    tb.innerHTML =
      '<tr><td colspan="7" style="padding:16px;text-align:center;color:var(--muted2)">No users registered yet</td></tr>';
    return;
  }
  users
    .slice()
    .reverse()
    .forEach((u) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td style="color:var(--text)">${u.name}</td>
        <td style="color:var(--blue2)">${u.email}</td>
        <td style="color:var(--muted2)">${u.phone || "—"}</td>
        <td style="color:var(--muted2);font-size:10px">${u.registered}</td>
        <td class="${u.status === "active" ? "key-active" : "key-revoked"}">${
        (u.status || "active").toUpperCase()
      }</td>
        <td style="color:var(--muted2);font-size:10px">${u.licenseKey || "—"}</td>
        <td>
          <button class="adm-btn adm-btn-blue" style="font-size:9px;padding:3px 8px" onclick="sendKey('${u.email}')">Send Key</button>
          <button class="adm-btn adm-btn-del" style="font-size:9px;padding:3px 8px;margin-left:4px" onclick="banUser('${u.email}')">${
        u.status === "banned" ? "Unban" : "Ban"
      }</button>
        </td>
      `;
      tb.appendChild(tr);
    });
}

function renderAdminPays() {
  const pays = getPays();
  const tb = document.getElementById("admPaysTbody");
  if (!tb) return;
  tb.innerHTML = "";
  if (!pays.length) {
    tb.innerHTML =
      '<tr><td colspan="7" style="padding:16px;text-align:center;color:var(--muted2)">No payment requests yet</td></tr>';
    return;
  }
  pays
    .slice()
    .reverse()
    .forEach((p, ri) => {
      const idx = pays.length - 1 - ri;
      const tr = document.createElement("tr");
      const badgeCls = { pending: "pending", approved: "approved", rejected: "rejected" }[
        p.status
      ] || "pending";
      tr.innerHTML = `
        <td style="color:var(--text)">${p.name}<br><span style="color:var(--muted2);font-size:9px">${p.email}</span></td>
        <td style="color:var(--muted2)">${p.plan}</td>
        <td style="color:var(--amber);font-weight:700">₹${p.amount}</td>
        <td><span class="key-mono" onclick="copyText('${p.utr}')" style="font-size:10px">${p.utr}</span></td>
        <td style="color:var(--muted2);font-size:10px">${p.date}</td>
        <td><span class="pay-req-badge ${badgeCls}">${p.status.toUpperCase()}</span></td>
        <td style="display:flex;gap:4px;flex-wrap:wrap">
          ${
            p.status === "pending"
              ? `<button class="adm-btn adm-btn-green" style="font-size:9px;padding:3px 8px" onclick="approvePayment(${idx})">✅ Approve</button>
            <button class="adm-btn adm-btn-del" style="font-size:9px;padding:3px 8px" onclick="rejectPayment(${idx})">✕ Reject</button>`
              : '<span style="color:var(--muted);font-size:10px">Done</span>'
          }
        </td>
      `;
      tb.appendChild(tr);
    });
}

function approvePayment(idx) {
  const pays = getPays();
  const p = pays[idx];
  if (!p) return;
  // Generate a key for this user
  const keys = getKeys();
  const now = new Date();
  const exp =
    p.planDays === 9999
      ? "2099-12-31"
      : new Date(now.getTime() + p.planDays * 86400000).toISOString().split("T")[0];
  const c = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let k;
  do {
    const s = () =>
      Array.from({ length: 4 }, () => c[Math.floor(Math.random() * c.length)]).join("");
    k = `${s()}-${s()}-${s()}-${s()}`;
  } while (keys.find((x) => x.key === k));
  keys.push({
    key: k,
    status: "active",
    plan: p.plan,
    planDays: p.planDays,
    note: p.name + " / " + p.email,
    created: now.toISOString().split("T")[0],
    expires: exp,
    usedOn: null,
    usedDevice: null,
  });
  saveKeys(keys);
  pays[idx].status = "approved";
  pays[idx].generatedKey = k;
  savePays(pays);
  // Update user record
  const users = getUsers();
  const ui = users.findIndex((u) => u.email === p.email);
  if (ui !== -1) {
    users[ui].licenseKey = k;
    saveUsers(users);
  }
  alert(`✅ Payment approved!\nGenerated key: ${k}\n\nSend this key to the user via email/WhatsApp.`);
  renderAdminPays();
  renderAdminStats();
  renderAdminKeys();
}

function rejectPayment(idx) {
  const pays = getPays();
  if (!pays[idx]) return;
  pays[idx].status = "rejected";
  savePays(pays);
  renderAdminPays();
  renderAdminStats();
}

function revokeKey(k) {
  const keys = getKeys();
  const idx = keys.findIndex((x) => x.key === k);
  if (idx !== -1) {
    keys[idx].status = "revoked";
    saveKeys(keys);
  }
  renderAdminStats();
  renderAdminKeys();
}

function banUser(email) {
  const users = getUsers();
  const idx = users.findIndex((u) => u.email === email);
  if (idx !== -1) {
    users[idx].status = users[idx].status === "banned" ? "active" : "banned";
    saveUsers(users);
  }
  renderAdminUsers();
}

function sendKey(email) {
  const keys = getKeys();
  const availKey = keys.find((k) => k.status === "active");
  if (!availKey) {
    alert("No active keys available. Generate some first.");
    return;
  }
  const users = getUsers();
  const ui = users.findIndex((u) => u.email === email);
  if (ui !== -1) {
    users[ui].licenseKey = availKey.key;
    saveUsers(users);
  }
  availKey.note = availKey.note || email;
  saveKeys(keys);
  alert(`Key assigned to ${email}:\n${availKey.key}\n\nCopy and send this via email or WhatsApp.`);
  renderAdminUsers();
  renderAdminKeys();
}

function copyText(t) {
  navigator.clipboard.writeText(t).catch(() => {});
  // flash feedback
  event?.target && (event.target.style.color = "var(--green)");
  setTimeout(() => (event.target.style.color = ""), 1000);
}

function loadSettingsForm() {
  const cfg = getCfg();
  document.getElementById("cfgUpiId").value = cfg.upiId || "";
  document.getElementById("cfgUpiName").value = cfg.upiName || "";
  document.getElementById("cfgUpiBank").value = cfg.upiBank || "";
  document.getElementById("cfgP30").value = cfg.prices?.[30] || 199;
  document.getElementById("cfgP90").value = cfg.prices?.[90] || 499;
  document.getElementById("cfgP180").value = cfg.prices?.[180] || 799;
  document.getElementById("cfgP365").value = cfg.prices?.[365] || 1299;
  document.getElementById("cfgPLife").value = cfg.prices?.[9999] || 2499;
}

function saveUPISettings() {
  const cfg = getCfg();
  cfg.upiId = document.getElementById("cfgUpiId").value.trim() || cfg.upiId;
  cfg.upiName = document.getElementById("cfgUpiName").value.trim() || cfg.upiName;
  cfg.upiBank = document.getElementById("cfgUpiBank").value.trim() || cfg.upiBank;
  saveCfg(cfg);
  document.getElementById("settingsSavedMsg").textContent = "✅ UPI settings saved!";
  setTimeout(() => (document.getElementById("settingsSavedMsg").textContent = ""), 2000);
}

function savePriceSettings() {
  const cfg = getCfg();
  cfg.prices = {
    30: parseInt(document.getElementById("cfgP30").value) || 199,
    90: parseInt(document.getElementById("cfgP90").value) || 499,
    180: parseInt(document.getElementById("cfgP180").value) || 799,
    365: parseInt(document.getElementById("cfgP365").value) || 1299,
    9999: parseInt(document.getElementById("cfgPLife").value) || 2499,
  };
  saveCfg(cfg);
  document.getElementById("settingsSavedMsg").textContent = "✅ Prices saved!";
  setTimeout(() => (document.getElementById("settingsSavedMsg").textContent = ""), 2000);
}

function changeAdminPass() {
  const p1 = document.getElementById("newAdmPass").value;
  const p2 = document.getElementById("newAdmPass2").value;
  const msg = document.getElementById("passChangeMsg");
  if (!p1 || p1.length < 6) {
    msg.textContent = "Password must be at least 6 characters.";
    msg.style.color = "var(--red)";
    return;
  }
  if (p1 !== p2) {
    msg.textContent = "Passwords do not match.";
    msg.style.color = "var(--red)";
    return;
  }
  const cfg = getCfg();
  cfg.adminPass = p1;
  saveCfg(cfg);
  msg.textContent = "✅ Password changed successfully!";
  msg.style.color = "var(--green)";
  document.getElementById("newAdmPass").value = "";
  document.getElementById("newAdmPass2").value = "";
  setTimeout(() => (msg.textContent = ""), 2500);
}

// ── Plan chip pricing update on load ──
function refreshPlanPrices() {
  const cfg = getCfg();
  const chips = document.querySelectorAll(".plan-chip");
  const plans = [
    [30, cfg.prices?.[30] || 199],
    [90, cfg.prices?.[90] || 499],
    [180, cfg.prices?.[180] || 799],
    [365, cfg.prices?.[365] || 1299],
    [9999, cfg.prices?.[9999] || 2499],
  ];
  chips.forEach((c, i) => {
    if (plans[i]) {
      const pEl = c.querySelector(".pc-price");
      if (pEl) pEl.textContent = "₹" + plans[i][1];
    }
  });
}

// ════════════════════════════════════════════
//  AUTO + STATUS + CLOCK
// ════════════════════════════════════════════

// ════════════════════════════════════════════
//  GREEK FEVER
// ════════════════════════════════════════════
function computeGreekFever() {
  if (!optRows.length) return null;
  const atm = findATM();
  // Use ATM ±3 strikes for "near ATM" computation, full chain for aggregate
  const atmBand = optRows.filter((r) => Math.abs(r.strike_price - atm) <= 150);
  let ceD = 0,
    ceG = 0,
    ceT = 0,
    ceV = 0,
    ceCnt = 0;
  let peD = 0,
    peG = 0,
    peT = 0,
    peV = 0,
    peCnt = 0;
  let atmCEDelta = 0,
    atmCEGamma = 0,
    atmCETheta = 0,
    atmCEVega = 0;
  let atmPEDelta = 0,
    atmPEGamma = 0,
    atmPETheta = 0,
    atmPEVega = 0;

  optRows.forEach((r) => {
    const oi_w = Math.max(1, r.calloptions?.marketdata?.oi || 1);
    const ce = r.calloptions?.marketdata || {};
    const pe = r.putoptions?.marketdata || {};
    if (ce.delta != null) {
      ceD += ce.delta * oi_w;
      ceG += ce.gamma * oi_w;
      ceT += ce.theta * oi_w;
      ceV += ce.vega * oi_w;
      ceCnt += oi_w;
    }
    if (pe.delta != null) {
      peD += pe.delta * oi_w;
      peG += pe.gamma * oi_w;
      peT += pe.theta * oi_w;
      peV += pe.vega * oi_w;
      peCnt += oi_w;
    }
  });
  // ATM row
  const atmRow = optRows.find((r) => r.strike_price === atm) || {};
  const atmCE = atmRow.calloptions?.marketdata || {};
  const atmPE = atmRow.putoptions?.marketdata || {};
  atmCEDelta = atmCE.delta || 0;
  atmCEGamma = atmCE.gamma || 0;
  atmCETheta = atmCE.theta || 0;
  atmCEVega = atmCE.vega || 0;
  atmPEDelta = atmPE.delta || 0;
  atmPEGamma = atmPE.gamma || 0;
  atmPETheta = atmPE.theta || 0;
  atmPEVega = atmPE.vega || 0;

  const avgCED = ceCnt ? ceD / ceCnt : 0;
  const avgCEG = ceCnt ? ceG / ceCnt : 0;
  const avgCET = ceCnt ? ceT / ceCnt : 0;
  const avgCEV = ceCnt ? ceV / ceCnt : 0;
  const avgPED = peCnt ? peD / peCnt : 0;
  const avgPEG = peCnt ? peG / peCnt : 0;
  const avgPET = peCnt ? peT / peCnt : 0;
  const avgPEV = peCnt ? peV / peCnt : 0;

  // Scores: positive = bullish (CE dominant), negative = bearish (PE dominant)
  // Delta: CE positive delta vs PE negative delta (absolute)
  const deltaScore =
    avgCED + Math.abs(avgPED) > 0
      ? avgCED / (avgCED + Math.abs(avgPED)) * 100 - 50
      : 0;
  // Gamma: if CE gamma > PE gamma → more call acceleration (bearish indicator as resistance builds)
  const gammaTotal = avgCEG + Math.abs(avgPEG) || 1;
  const gammaScore = (avgCEG / gammaTotal) * 100 - 50; // positive means call gamma dominant
  // Theta: more CE theta drain → writers of calls dominate (bearish pressure)
  const thetaTotal = Math.abs(avgCET) + Math.abs(avgPET) || 1;
  const thetaCEPct = (Math.abs(avgCET) / thetaTotal) * 100;
  const thetaScore = 50 - thetaCEPct; // inverted: high CE theta drain = bearish
  // Vega: more PE vega sensitivity = fear/put buying = bearish
  const vegaTotal = avgCEV + Math.abs(avgPEV) || 1;
  const vegaScore = (avgCEV / vegaTotal) * 100 - 50; // positive = CE vega dominant = bullish

  // Composite fever score: -100 (pure bearish/PUT) to +100 (pure bullish/CALL)
  const raw = deltaScore * 0.35 + gammaScore * 0.25 + thetaScore * 0.2 + vegaScore * 0.2;
  const fever = Math.max(-100, Math.min(100, raw));

  return {
    fever,
    deltaScore,
    gammaScore,
    thetaScore,
    vegaScore,
    avgCED,
    avgCEG,
    avgCET,
    avgCEV,
    avgPED,
    avgPEG,
    avgPET,
    avgPEV,
    atmCEDelta,
    atmCEGamma,
    atmCETheta,
    atmCEVega,
    atmPEDelta,
    atmPEGamma,
    atmPETheta,
    atmPEVega,
    ceCnt,
    peCnt,
  };
}

function renderGreekFever() {
  const d = computeGreekFever();
  if (!d) return;
  const f = d.fever;

  // Signal classification
  let sig, sigColor, mainNote, badgeClass;
  if (f >= 55) {
    sig = "🔥 CALL FEVER";
    sigColor = "var(--blue2)";
    mainNote = "Strong bullish greek pressure — calls dominant";
    badgeClass = "call";
  } else if (f >= 25) {
    sig = "📈 CALL BIAS";
    sigColor = "var(--blue2)";
    mainNote = "Bullish greek tilt — call greeks lead";
    badgeClass = "call";
  } else if (f >= 10) {
    sig = "🔼 MILD CALL";
    sigColor = "var(--teal)";
    mainNote = "Slight call dominance — cautiously bullish";
    badgeClass = "call";
  } else if (f >= -10) {
    sig = "⚖️ NEUTRAL";
    sigColor = "var(--amber)";
    mainNote = "Balanced greeks — no directional fever";
    badgeClass = "neutral";
  } else if (f >= -25) {
    sig = "🔽 MILD PUT";
    sigColor = "var(--amber)";
    mainNote = "Slight put dominance — cautiously bearish";
    badgeClass = "put";
  } else if (f >= -55) {
    sig = "📉 PUT BIAS";
    sigColor = "var(--red)";
    mainNote = "Bearish greek tilt — put greeks lead";
    badgeClass = "put";
  } else {
    sig = "❄️ PUT FEVER";
    sigColor = "var(--red)";
    mainNote = "Strong bearish greek pressure — puts dominant";
    badgeClass = "put";
  }

  $("gfFeverVal").textContent = sig;
  $("gfFeverVal").style.color = sigColor;
  $("gfMainNote").textContent = mainNote;
  $("gfBadge").textContent =
    badgeClass === "call"
      ? "▲ CALL DOMINANT"
      : badgeClass === "put"
      ? "▼ PUT DOMINANT"
      : "— NEUTRAL —";
  $("gfBadge").className = "gf-badge " + badgeClass;
  $("gfSummary").textContent = `Fever Score: ${f >= 0 ? "+" : ""}${f.toFixed(
    1
  )} | Greek bias: ${badgeClass.toUpperCase()}`;

  // Score bars (map -50…+50 to 0…100%)
  const toBar = (s) => Math.max(2, Math.min(98, s + 50));
  const toBarColor = (s) =>
    s > 10 ? "var(--green)" : s < -10 ? "var(--red)" : "var(--amber)";
  $("gfDeltaBar").style.width = toBar(d.deltaScore) + "%";
  $("gfDeltaBar").style.background = toBarColor(d.deltaScore);
  $("gfDeltaScore").textContent = (d.deltaScore >= 0 ? "+" : "") + d.deltaScore.toFixed(1);
  $("gfDeltaScore").style.color = toBarColor(d.deltaScore);
  $("gfGammaBar").style.width = toBar(d.gammaScore) + "%";
  $("gfGammaBar").style.background = toBarColor(d.gammaScore);
  $("gfGammaScore").textContent = (d.gammaScore >= 0 ? "+" : "") + d.gammaScore.toFixed(1);
  $("gfGammaScore").style.color = toBarColor(d.gammaScore);
  $("gfThetaBar").style.width = toBar(d.thetaScore) + "%";
  $("gfThetaBar").style.background = toBarColor(d.thetaScore);
  $("gfThetaScore").textContent = (d.thetaScore >= 0 ? "+" : "") + d.thetaScore.toFixed(1);
  $("gfThetaScore").style.color = toBarColor(d.thetaScore);
  $("gfVegaBar").style.width = toBar(d.vegaScore) + "%";
  $("gfVegaBar").style.background = toBarColor(d.vegaScore);
  $("gfVegaScore").textContent = (d.vegaScore >= 0 ? "+" : "") + d.vegaScore.toFixed(1);
  $("gfVegaScore").style.color = toBarColor(d.vegaScore);

  // SVG needle: -100 → -90deg, 0 → 0deg, +100 → +90deg
  const angle = (f / 100) * 90;
  $("gfNeedle").setAttribute("transform", `rotate(${angle},50,80)`);
  $("gfGaugeText").textContent = `${f >= 0 ? "+" : ""}${f.toFixed(0)}`;

  // Card classes
  const cardClass = f >= 10 ? "ce-dom" : f <= -10 ? "pe-dom" : "neut";
  ["gfDeltaCard", "gfGammaCard", "gfThetaCard", "gfVegaCard", "gfAtmCard"].forEach((id) => {
    const el = $(id);
    if (el) el.className = "gf-card " + cardClass;
  });
  $("gfMainCard").className = "gf-main-card";

  // Delta card detail
  $("gfCEDelta").textContent = "CE: " + d.avgCED.toFixed(4);
  $("gfPEDelta").textContent = "PE: " + d.avgPED.toFixed(4);
  $("gfDeltaNote").textContent =
    d.deltaScore > 5
      ? "Net delta bullish — calls leading"
      : d.deltaScore < -5
      ? "Net delta bearish — puts leading"
      : "Delta balanced — neutral";
  const dTotal = Math.abs(d.avgCED) + Math.abs(d.avgPED) || 1;
  $("gfDeltaCEBar").style.flex = (Math.abs(d.avgCED) / dTotal) * 10;
  $("gfDeltaPEBar").style.flex = (Math.abs(d.avgPED) / dTotal) * 10;

  // Gamma card
  $("gfCEGamma").textContent = "CE: " + d.avgCEG.toFixed(5);
  $("gfPEGamma").textContent = "PE: " + d.avgPEG.toFixed(5);
  $("gfGammaNote").textContent =
    d.gammaScore > 5
      ? "CE gamma > PE — pin risk above"
      : d.gammaScore < -5
      ? "PE gamma > CE — pin risk below"
      : "Gamma neutral near ATM";
  const gTotal = d.avgCEG + Math.abs(d.avgPEG) || 1;
  $("gfGammaCEBar").style.flex = (d.avgCEG / gTotal) * 10;
  $("gfGammaPEBar").style.flex = (Math.abs(d.avgPEG) / gTotal) * 10;

  // Theta card
  $("gfCETheta").textContent = "CE: " + d.avgCET.toFixed(3);
  $("gfPETheta").textContent = "PE: " + d.avgPET.toFixed(3);
  $("gfThetaNote").textContent =
    d.thetaScore > 5
      ? "PE theta draining faster — put writers active"
      : d.thetaScore < -5
      ? "CE theta draining faster — call writers active"
      : "Theta decay balanced";
  const tTotal = Math.abs(d.avgCET) + Math.abs(d.avgPET) || 1;
  $("gfThetaCEBar").style.flex = (Math.abs(d.avgCET) / tTotal) * 10;
  $("gfThetaPEBar").style.flex = (Math.abs(d.avgPET) / tTotal) * 10;

  // Vega card
  $("gfCEVega").textContent = "CE: " + d.avgCEV.toFixed(3);
  $("gfPEVega").textContent = "PE: " + d.avgPEV.toFixed(3);
  $("gfVegaNote").textContent =
    d.vegaScore > 5
      ? "CE vega dominant — calls sensitive to IV"
      : d.vegaScore < -5
      ? "PE vega dominant — fear buying active"
      : "Vega balanced — neutral IV bias";
  const vTotal = d.avgCEV + Math.abs(d.avgPEV) || 1;
  $("gfVegaCEBar").style.flex = (d.avgCEV / vTotal) * 10;
  $("gfVegaPEBar").style.flex = (Math.abs(d.avgPEV) / vTotal) * 10;

  // ATM snapshot
  $("gfAtmCEDelta").textContent = d.atmCEDelta.toFixed(4);
  $("gfAtmPEDelta").textContent = d.atmPEDelta.toFixed(4);
  $("gfAtmCEGamma").textContent = d.atmCEGamma.toFixed(5);
  $("gfAtmPEGamma").textContent = d.atmPEGamma.toFixed(5);
  $("gfAtmCETheta").textContent = d.atmCETheta.toFixed(3);
  $("gfAtmPETheta").textContent = d.atmPETheta.toFixed(3);
  $("gfAtmCEVega").textContent = d.atmCEVega.toFixed(3);
  $("gfAtmPEVega").textContent = d.atmPEVega.toFixed(3);
}

// ════════════════════════════════════════════
//  AUTO + STATUS + CLOCK
// ════════════════════════════════════════════
function toggleAuto() {
  autoOn = !autoOn;
  const btn = $("autoBtn");
  if (autoOn) {
    btn.textContent = "⏱ AUTO ON";
    btn.classList.add("on");
    autoTmr = setInterval(doFetch, 5000);
  } else {
    btn.textContent = "⏱ AUTO 5s";
    btn.classList.remove("on");
    clearInterval(autoTmr);
  }
}
function setStatus(type, msg) {
  $("sdot").className = "sdot " + type;
  $("statusMsg").textContent = msg;
}
setInterval(() => {
  const t = new Date().toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  $("stTime").textContent = t;
}, 1000);
setInterval(() => {
  $("hdrTime").textContent = new Date().toLocaleTimeString();
}, 1000);
window.addEventListener("load", () => {
  refreshPlanPrices();
  updateQR();
  checkActivation();
  $("tkIn").addEventListener("keydown", (e) => {
    if (e.key === "Enter") connectLive();
  });
  $("expSel").addEventListener("change", () => {
    if (isLive) doFetch();
  });
});