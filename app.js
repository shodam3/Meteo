'use strict';
const APP_VERSION = 146;
// databáze nedostupná: jen dnešní den (dlaždice, graf dne a předpověď), bez přepínání období
let bezDb = false;
/* Meteostanice – grafy z Weather Underground, data se ukládají v telefonu a volitelně do soukromého repozitáře na GitHubu. */

// ---------- pomocné funkce ----------
const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const ymOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const compact = d => ymd(d).replace(/-/g, '');
const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const addMonths = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 1);
const dayDiff = (a, b) => Math.round((b - a) / 864e5);
const today = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DOW = ['ne', 'po', 'út', 'st', 'čt', 'pá', 'so'];
const DOWL = ['neděle', 'pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota'];
const MON = ['led', 'úno', 'bře', 'dub', 'kvě', 'čvn', 'čvc', 'srp', 'zář', 'říj', 'lis', 'pro'];
const MONL = ['Leden', 'Únor', 'Březen', 'Duben', 'Květen', 'Červen', 'Červenec', 'Srpen', 'Září', 'Říjen', 'Listopad', 'Prosinec'];

function fmt(v, dec = 1) {
  if (v == null || !isFinite(v)) return '–';
  let r = Number(v.toFixed(dec));
  if (r === 0) r = 0; // bez „−0“
  return r.toLocaleString('cs-CZ', { minimumFractionDigits: dec, maximumFractionDigits: dec }).replace('-', '−');
}
const num = x => (x === null || x === undefined || x === '' || isNaN(x)) ? null : Number(x);
const r2 = x => x == null ? null : Math.round(x * 100) / 100;

const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } },
  del(k) { try { localStorage.removeItem(k); } catch { } }
};

// ---------- veličiny ----------
// kind: 'hla' = max/min/průměr, 'max' = jen maximum (záření, UV), 'sum' = součet (srážky)
const VARS = {
  temp: { n: 'Teplota', u: '°C', dec: 1, kind: 'hla', chart: 'line' },
  dew: { n: 'Rosný bod', u: '°C', dec: 1, kind: 'hla', chart: 'line' },
  hum: { n: 'Vlhkost', u: '%', dec: 0, kind: 'hla', chart: 'line', cap: 100 },
  press: { n: 'Tlak', u: 'hPa', dec: 1, kind: 'hla', chart: 'line' },
  // vítr jen průměr, nárazy jen maximum (bez volby režimu)
  wind: { n: 'Vítr', u: 'km/h', dec: 1, kind: 'hla', chart: 'bar', zero: true, noMin: true, jen: 'avg' },
  gust: { n: 'Nárazy', u: 'km/h', dec: 1, kind: 'hla', chart: 'bar', zero: true, noMin: true, jen: 'max' },
  rain: { n: 'Srážky', u: 'mm', dec: 1, kind: 'sum', chart: 'bar', zero: true },
  // záření a UV: po hodinách maximum / minimum / průměr, v týdenním, měsíčním a ročním grafu jen maximum / průměr
  solar: { n: 'Záření', u: 'W/m²', dec: 0, kind: 'hla', chart: 'bar', zero: true, barOnly: true, get noMin() { return st.scale !== 'day'; } },
  uv: { n: 'UV', u: '', dec: 1, kind: 'hla', chart: 'bar', zero: true, barOnly: true, get noMin() { return st.scale !== 'day'; } },
  // sluneční svit (hodiny) odhadnutý z čidla záření, od výměny stanice 25. 12. 2020
  sun: { n: 'Svit', u: 'h', dec: 1, kind: 'sum', chart: 'bar', zero: true, barOnly: true }
};

// ---------- nastavení a stav ----------
let cfg = Object.assign({ station: '', wuKey: '', ghToken: '', ghRepo: 'meteo-data', ghOwner: '', ecoApp: '', ecoKey: '', ecoMac: '', ecoAlt: 500, ecoFrom: '2026-11-26', pcUrl: '', pcKey: '' }, LS.get('meteo.cfg', {}));
const saved = LS.get('meteo.view', {});
const st = {
  scale: ['day', 'week', 'month', 'year', 'max'].includes(saved.scale) ? saved.scale : 'week',
  v: VARS[saved.v] ? saved.v : 'temp',
  mode: ['max', 'min', 'avg'].includes(saved.mode) ? saved.mode : 'avg',
  modes: saved.modes || {},
  charts: saved.charts || {},
  anchor: today(),
  cmp: null,
  sel: null
};
const saveView = () => LS.set('meteo.view', { scale: st.scale, v: st.v, mode: st.mode, modes: st.modes, charts: st.charts });
// v období Max jsou u všech veličin jen sloupcové grafy
const jenSloupce = () => VARS[st.v].barOnly || st.scale === 'max';
const chartType = () => jenSloupce() ? 'bar' : (st.charts[st.v] || VARS[st.v].chart);
// u větru a nárazů WU jako minimum posílá okamžité hodnoty (téměř vždy 0), volba Min se proto nenabízí
// volba Max / Min / Průměr se pamatuje pro každou veličinu zvlášť
const curMode = () => { if (VARS[st.v].jen) return VARS[st.v].jen; const m = st.modes[st.v] || st.mode; return VARS[st.v].noMin && m === 'min' ? 'avg' : m; };

// ---------- úložiště v telefonu (IndexedDB) ----------
const idb = {
  mem: new Map(), dbp: null,
  open() {
    if (this.dbp) return this.dbp;
    this.dbp = new Promise(res => {
      try {
        const r = indexedDB.open('meteo', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onsuccess = () => res(r.result);
        r.onerror = () => res(null);
      } catch { res(null); }
    });
    return this.dbp;
  },
  async tx(mode, fn) {
    const db = await this.open();
    if (!db) return fn(null);
    return new Promise((res, rej) => {
      const t = db.transaction('kv', mode); const q = fn(t.objectStore('kv'));
      t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  },
  async get(k) { const db = await this.open(); if (!db) return this.mem.get(k); return this.tx('readonly', s => s.get(k)); },
  async set(k, v) { const db = await this.open(); if (!db) { this.mem.set(k, v); return; } return this.tx('readwrite', s => s.put(v, k)); },
  async clear() { const db = await this.open(); this.mem.clear(); if (db) return this.tx('readwrite', s => s.clear()); },
  async del(k) { const db = await this.open(); this.mem.delete(k); if (db) return this.tx('readwrite', s => s.delete(k)); }
};

// ---------- hlášky ----------
let pending = 0;
function setBusy(d) { pending = Math.max(0, pending + d); $('busy').hidden = pending === 0; }
function showErr(t) { const e = $('err'); e.textContent = t; e.hidden = !t; }
let noteTimer = null;
function note(t) {
  const s = $('status'); if (s.classList.contains('warn')) return;
  s.dataset.note = t; renderStatus();
  clearTimeout(noteTimer); noteTimer = setTimeout(() => { delete s.dataset.note; renderStatus(); }, 8000);
}

// ---------- Weather Underground ----------
const WU = 'https://api.weather.com/v2/pws/';
const lim = { ts: [] };
async function limiter() {
  for (;;) {
    const now = Date.now(); lim.ts = lim.ts.filter(t => now - t < 60000);
    if (lim.ts.length < 25) break;
    await sleep(60000 - (now - lim.ts[0]) + 100);
  }
  const q = LS.get('meteo.quota', { d: '', n: 0 }); const d = ymd(today());
  if (q.d !== d) { q.d = d; q.n = 0; }
  if (q.n >= 1400) throw new Error('Dnes už aplikace vyčerpala bezpečný počet dotazů na Weather Underground (1400). Zítra to bude opět v pořádku.');
  q.n++; LS.set('meteo.quota', q); lim.ts.push(Date.now());
}
// ---------- Ecowitt: absolutní tlak, z něj tlak přepočtený na hladinu moře ----------
const ECO = 'https://api.ecowitt.net/api/v3/device/';
const ecoReady = () => !!(cfg.ecoApp && cfg.ecoKey && cfg.ecoMac);
async function ecoGet(path, params = {}) {
  const q = new URLSearchParams({ application_key: cfg.ecoApp, api_key: cfg.ecoKey, mac: cfg.ecoMac, temp_unitid: 1, pressure_unitid: 3, ...params });
  let r;
  const ac = new AbortController(), to = setTimeout(() => ac.abort(), 15000);
  try { r = await fetch(ECO + path + '?' + q, { cache: 'no-store', signal: ac.signal }); }
  catch { throw new Error(ac.signal.aborted ? 'Ecowitt neodpověděl do 15 s.' : 'Nepodařilo se spojit s Ecowitt.'); }
  finally { clearTimeout(to); }
  if (!r.ok) throw new Error('Ecowitt vrátil chybu ' + r.status);
  const j = await r.json();
  if (j.code !== 0) throw new Error('Ecowitt: ' + (j.msg || 'chyba ' + j.code));
  return j.data || {};
}
// přepočet na hladinu moře podle DWD: výška stanice, teplota a vlhkost vzduchu
function mslp(pAbs, t, rh) {
  if (pAbs == null) return null;
  const h = Number(cfg.ecoAlt) || 0, tc = t == null ? 10 : t;
  const E = rh == null ? 0 : 6.112 * Math.exp(17.62 * tc / (243.12 + tc)) * rh / 100;
  return Math.round(pAbs * Math.exp(9.80665 * h / (287.05 * (tc + 273.15 + 0.12 * E + 0.0065 * h / 2))) * 10) / 10;
}
const ecoVal = x => x == null ? null : num(x.value);
// pětiminutový tlak z Ecowittu za jeden den: minuty od půlnoci a přepočtený tlak
const ecoInflight = new Map();
// záloha dat z Ecowittu na GitHubu: eco/RRRR/MM/RRRR-MM-DD.json (měřené hodnoty, přepočtený tlak se dopočítá)
const ecoPath = d => `eco/${d.slice(0, 4)}/${d.slice(5, 7)}/${d}.json`;
// stejné sloupce ukládá i noční záloha na GitHubu (scripts/ecowitt_zaloha.py)
const ECO_COLS = ['minuta', 'tlak_absolutni', 'tlak_relativni', 'teplota', 'vlhkost', 'rosny_bod', 'vitr', 'narazy', 'smer', 'zareni', 'uv', 'srazky_den'];
const ECO_SRC = [['pressure', 'absolute'], ['pressure', 'relative'], ['outdoor', 'temperature'], ['outdoor', 'humidity'], ['outdoor', 'dew_point'],
  ['wind', 'wind_speed'], ['wind', 'wind_gust'], ['wind', 'wind_direction'], ['solar_and_uvi', 'solar'], ['solar_and_uvi', 'uvi'], ['rainfall', 'daily']];
let upChain = Promise.resolve();
function ecoUpload(d, e) {
  if (!gh.ready() || !e || !e.t.length) return;
  const path = ecoPath(d), last = LS.get('meteo.up', {});
  if (!e.final && last[path] && Date.now() - last[path] < 30 * 60e3) return;
  const doc = { stanice: cfg.ecoMac, den: d, final: e.final, stazeno: new Date(e.fetchedAt).toISOString(), jednotky: { tlak: 'hPa', teplota: '°C', vlhkost: '%', vitr: 'km/h', zareni: 'W/m²', srazky: 'mm' },
    sloupce: ECO_COLS, radky: e.rows };
  upChain = upChain.then(async () => {
    try {
      // kompletní den už uložený (třeba noční zálohou) se nepřepisuje
      if (e.final) { const g = await gh.getFile(path).catch(() => null); if (g && g.final) { const c = await idb.get('eco5/' + d); if (c) { c.ghDone = true; await idb.set('eco5/' + d, c); } return; } }
      await gh.putFile(path, doc, `${e.final ? 'Ecowitt' : 'Průběžná data Ecowitt'} ${d}`);
      const l = LS.get('meteo.up', {}); l[path] = Date.now(); LS.set('meteo.up', l);
      if (e.final) { const c = await idb.get('eco5/' + d); if (c) { c.ghDone = true; await idb.set('eco5/' + d, c); } }
    } catch (err) { note('GitHub (Ecowitt): ' + err.message); }
  });
}
const ecoCalc = e => ({ ...e, p: e.t.map((_, i) => mslp(e.abs[i], e.te[i], e.hu[i])) });
function ecoDay(d) {
  if (!ecoReady() || d < cfg.ecoFrom || d > ymd(today())) return Promise.resolve(null);
  if (ecoInflight.has(d)) return ecoInflight.get(d);
  const p = (async () => {
    const key = 'eco5/' + d, isToday = d === ymd(today());
    let e = await idb.get(key);
    if (e && !e.rows) e = null; // starší tvar bez všech měřených hodnot
    if (!e && gh.ready()) {
      try {
        const g = await gh.getFile(ecoPath(d));
        if (g && g.final && Array.isArray(g.radky)) {
          const ci = n => (g.sloupce || ECO_COLS).indexOf(n), col = n => g.radky.map(r => r[ci(n)] ?? null);
          e = { t: col('minuta'), abs: col('tlak_absolutni'), rel: col('tlak_relativni'), te: col('teplota'), hu: col('vlhkost'), rows: g.radky, final: true, ghDone: true, fetchedAt: Date.parse(g.stazeno) || Date.now() };
          await idb.set(key, e);
        }
      } catch (err) { note('GitHub (Ecowitt): ' + err.message); }
    }
    if (e && (e.final || Date.now() - e.fetchedAt < (isToday ? 4 * 60e3 : STALE))) { if (e.final && !e.ghDone) ecoUpload(d, e); return ecoCalc(e); }
    try {
      const x = await ecoGet('history', { start_date: d + ' 00:00:00', end_date: d + ' 23:59:59', cycle_type: '5min', call_back: 'outdoor,pressure,wind,solar_and_uvi,rainfall', wind_speed_unitid: 7, rainfall_unitid: 12, solar_irradiance_unitid: 16 });
      const lists = ECO_SRC.map(([a, b]) => ((x[a] || {})[b] || {}).list || {}), pa = lists[0];
      const n = { t: [], abs: [], rel: [], te: [], hu: [], rows: [] };
      for (const ts of Object.keys(pa).sort((a, b) => a - b)) {
        const dt = new Date(Number(ts) * 1000); if (ymd(dt) !== d || num(pa[ts]) == null) continue;
        const mi = dt.getHours() * 60 + dt.getMinutes(), row = [mi, ...lists.map(l => num(l[ts]))];
        n.t.push(mi); n.abs.push(row[1]); n.rel.push(row[2]); n.te.push(row[3]); n.hu.push(row[4]); n.rows.push(row);
      }
      const res = { ...n, final: Date.now() > addDays(parseYmd(d), 1).getTime() + 3600e3, fetchedAt: Date.now() };
      await idb.set(key, res); ecoUpload(d, res);
      return ecoCalc(res);
    } catch (err) { note('Tlak z Ecowittu: ' + err.message); return e ? ecoCalc(e) : null; }
  })().finally(() => ecoInflight.delete(d));
  ecoInflight.set(d, p); return p;
}
// při spuštění aplikace doplní na GitHub všechny dny od začátku Ecowittu do včerejška, které tam ještě nejsou kompletní
async function ecoBackfill() {
  if (!ecoReady() || !gh.ready()) return;
  for (let d = parseYmd(cfg.ecoFrom); d < today(); d = addDays(d, 1)) {
    const k = ymd(d), c = await idb.get('eco5/' + k);
    if (c && c.rows && c.final && c.ghDone) continue;
    await ecoDay(k);
  }
}
// v podrobných datech dne nahradí tlak hodnotou z Ecowittu (nejbližší měření do 6 minut)
async function ecoFine(d, res) {
  if (!res || !res.fine || res.src === 'pc' || !ecoReady() || d < cfg.ecoFrom) return res;
  // tlak má vlastní časovou řadu z Ecowittu; jen v první den se před prvním měřením z Ecowittu ponechá tlak z WU
  const eco = await ecoDay(d);
  if (d === cfg.ecoFrom && !(eco && eco.t.length)) return res;
  const tp = [], pp = [];
  if (d === cfg.ecoFrom) res.fine.t.forEach((t, i) => { if (t < eco.t[0] && res.fine.v.press[i] != null) { tp.push(t); pp.push(res.fine.v.press[i]); } });
  if (eco) { tp.push(...eco.t); pp.push(...eco.p); }
  let x = null; tp.forEach((t, i) => { const v = pp[i], hm = Math.floor(t / 60) + ':' + pad(t % 60); if (!x) x = { hi: v, hiT: hm, lo: v, loT: hm }; if (v > x.hi) { x.hi = v; x.hiT = hm; } if (v < x.lo) { x.lo = v; x.loT = hm; } });
  const ext = { ...(res.ext || {}) }; if (x) ext.press = x; else delete ext.press;
  return { ...res, fine: { ...res.fine, tp, v: { ...res.fine.v, press: pp } }, ext };
}

// ---------- ruční opravy dat (soubor opravy.json v úložišti dat) ----------
// srazky: [{ den: 'RRRR-MM-DD', od: 'HH:MM', mm: 0.3, pozn }] – od daného času se z denního úhrnu odečte mm (nejméně na 0)
let opravy = LS.get('meteo.opravy', { srazky: [] });
// vyradit: [{ velicina, od: 'RRRR-MM-DD HH:MM', do: 'RRRR-MM-DD HH:MM', pozn }] – měření v tomto úseku se nezobrazí (chybná data)
const VYR_POLE = {
  teplota: ['temp', 'tempHigh', 'tempLow', 'tempAvg', 'heatIndex', 'heatindexHigh', 'heatindexLow', 'heatindexAvg', 'windChill', 'windchillHigh', 'windchillLow', 'windchillAvg'],
  vlhkost: ['humidity', 'humidityHigh', 'humidityLow', 'humidityAvg'],
  'rosný bod': ['dewpt', 'dewptHigh', 'dewptLow', 'dewptAvg'],
  vítr: ['windSpeed', 'windspeedHigh', 'windspeedLow', 'windspeedAvg', 'winddirAvg', 'winddir'],
  nárazy: ['windGust', 'windgustHigh', 'windgustLow', 'windgustAvg'],
  tlak: ['pressure', 'pressureMax', 'pressureMin', 'pressureTrend'],
  záření: ['solarRadiation', 'solarRadiationHigh'],
  UV: ['uv', 'uvHigh'],
  srážky: ['precipRate']
};
// výpadek venkovního čidla: všechny venkovní veličiny najednou
VYR_POLE['venkovní'] = [...VYR_POLE.teplota, ...VYR_POLE.vlhkost, ...VYR_POLE['rosný bod'], ...VYR_POLE.vítr, ...VYR_POLE.nárazy];
function opravSrazky(list, path = '', bezVyrazeni = false) {
  if (!Array.isArray(list) || !opravy) return list;
  const os = opravy.srazky || [], vy = opravy.vyradit || [];
  // denní souhrny se nevyřazují celé kvůli krátkému úseku
  const souhrn = /daily/.test(path);
  for (const o of list) {
    const t = String(o.obsTimeLocal || ''), m = o.metric; if (!m) continue;
    const den = t.slice(0, 10), cas = t.slice(11, 16) || '23:59', kdy = den + ' ' + cas;
    if (os.length && m.precipTotal != null) {
      let sub = 0; for (const k of os) if (k.den === den && cas >= (k.od || '00:00')) sub += k.mm;
      if (sub) m.precipTotal = Math.max(0, Math.round((m.precipTotal - sub) * 100) / 100);
    }
    // s „nad“ se vyřadí jen hodnoty nad touto mezí (nemožné hodnoty), jinak celý úsek
    if (!souhrn && !bezVyrazeni) for (const k of vy) if (kdy >= k.od && kdy <= k.do) for (const f of VYR_POLE[k.velicina] || []) {
      if (k.nad != null) { if (/dir/.test(f)) continue; if (m[f] != null && m[f] > k.nad) m[f] = null; if (o[f] != null && o[f] > k.nad) o[f] = null; continue; }
      if (f in m) m[f] = null; if (f in o) o[f] = null;
    }
  }
  if (!souhrn) uvChyby(list);
  return list;
}
// chybový kód čidla UV: osamocená hodnota přesně 14,0, která se od sousedních měření liší o víc než 3, je neplatná (stejně jako v databázi)
function uvChyby(list) {
  const u = list.map(o => o && o.uvHigh);
  u.forEach((x, i) => {
    if (x !== 14) return;
    const sous = [u[i - 1], u[i + 1]].filter(y => y != null);
    if (sous.length && sous.every(y => Math.abs(x - y) > 3)) list[i].uvHigh = null;
  });
}
// posun: [{ velicina: 'tlak', od: 'RRRR-MM-DD HH:MM', do: 'RRRR-MM-DD HH:MM', o: hPa, o2?: hPa, popis }] – soustavně posunutý tlak
// (špatně nastavená stanice). S „o2“ se posun mění plynule od „o“ na začátku do „o2“ na konci úseku.
// Přičítá se až při zobrazení, uložená data zůstávají původní, takže změna posunu nevyžaduje nové stahování.
// Opravené hodnoty dostanou značku „opr“ (seznam veličin), podle níž se v grafu vyznačí.
const OPR_VAR = { tlak: 'press', teplota: 'temp', vlhkost: 'hum', 'rosný bod': 'dew', vítr: 'wind', nárazy: 'gust', srážky: 'rain', záření: 'solar', UV: 'uv' };
const tms = s => new Date(s.replace(' ', 'T')).getTime();
const celyCas = (s, konec) => s.length > 10 ? s : s + (konec ? ' 23:59' : ' 00:00');
let posunCache = null;
function posunList() {
  if (!posunCache || posunCache.src !== opravy) posunCache = {
    // s „useky“ ([[od, do], …]) platí posun jen v těchto krátkých úsecích (stanice přeskakovala mezi dvěma nastaveními)
    src: opravy, L: ((opravy && opravy.posun) || []).filter(k => k.velicina === 'tlak').flatMap(k => (k.useky || [[k.od, k.do]]).map(([u0, u1]) => {
      const od = celyCas(u0), dd = celyCas(u1, true);
      return { k, a: tms(od), b: tms(dd) + 59999, d0: od.slice(0, 10), d1: dd.slice(0, 10) };
    }))
  };
  return posunCache.L;
}
function posunAt(ms, L = posunList()) {
  let o = 0, je = false;
  for (const p of L) if (ms >= p.a && ms <= p.b) { je = true; o += p.k.o2 != null ? p.k.o + (p.k.o2 - p.k.o) * (ms - p.a) / Math.max(1, p.b - p.a) : p.k.o; }
  return je ? o : null;
}
// průměrný posun v části dne (minuty m0 až m1); null, když do ní žádný posun nezasahuje
function posunUsek(d, m0, m1, krok) {
  const L = posunList().filter(p => d >= p.d0 && d <= p.d1); if (!L.length) return null;
  let s = 0, n = 0, je = 0, ext = 0;
  for (let m = m0; m < m1; m += krok) { const o = posunAt(tms(`${d} ${pad(Math.floor(m / 60))}:${pad(m % 60)}`), L); n++; if (o != null) { s += o; je++; if (Math.abs(o) > Math.abs(ext)) ext = o; } }
  if (!je) return null;
  const r = new Number(s / n); r.ext = ext; r.cast = je < n; r.useky = L.some(p => p.k.useky); return r;
}
const posunVal = (v, o) => v == null ? v : r2(v + o);
const srazkyOpr = () => (opravy && opravy.srazky) || [];
function posunDen(d, res) {
  if (!res || !res.fine) return res;
  const L = posunList().filter(p => d >= p.d0 && d <= p.d1), sr = srazkyOpr().filter(k => k.den === d);
  if (!L.length && !sr.length) return res;
  const F = res.fine, opr = { ...(F.opr || {}) }, v = { ...F.v };
  if (L.length && F.v.press) {
    const fl = [];
    // doplněný tlak je už ve správné úrovni, posun se na něj nepoužije; značky doplnění zůstanou
    const dp = (F.opr && F.opr.press) || [];
    v.press = F.v.press.map((x, i) => { const o = dp[i] ? null : posunAt(tms(`${d} ${hhmm(F.t[i]).padStart(5, '0')}`), L); fl.push(o != null || !!dp[i]); return o == null ? x : posunVal(x, o); });
    opr.press = fl;
  }
  if (sr.length) { const m0 = Math.min(...sr.map(k => { const [h, m] = (k.od || '00:00').split(':').map(Number); return h * 60 + m; })); opr.rain = F.t.map(t => t >= m0); }
  const out = { ...res, fine: { ...F, v, opr } };
  const ep = res.ext && res.ext.press;
  if (L.length && ep) {
    const at = t => { const o = t ? posunAt(tms(`${d} ${t.padStart(5, '0')}`), L) : null; return o; };
    const oh = at(ep.hiT), ol = at(ep.loT);
    out.ext = { ...res.ext, press: { ...ep, hi: oh == null ? ep.hi : posunVal(ep.hi, oh), lo: ol == null ? ep.lo : posunVal(ep.lo, ol) } };
  }
  return out;
}
// dny, kterých se oprava týká (kvůli obnovení uložených dat)
function opravDny(o) {
  const dny = new Set((o.srazky || []).map(k => k.den));
  for (const k of o.vyradit || []) for (let d = parseYmd(k.od.slice(0, 10)), e = parseYmd(k.do.slice(0, 10)); d <= e; d = addDays(d, 1)) dny.add(ymd(d));
  return dny;
}
async function nactiOpravy() {
  await nactiOpravyJen();
}
async function nactiOpravyJen() {
  if (!gh.ready()) return;
  try {
    const o = await gh.getFile('opravy.json'); if (!o) return;
    const novy = JSON.stringify(o), stary = JSON.stringify(opravy);
    if (novy === stary) return;
    // posun tlaku se přičítá až při zobrazení, uložená data kvůli němu znovu stahovat netřeba
    // (porovnávají se jen údaje, které mění uložená data; změna popisu nebo poznámky nic znovu nestahuje)
    const klic = x => JSON.stringify([((x || {}).srazky || []).map(k => [k.den, k.od, k.mm]), ((x || {}).vyradit || []).map(k => [k.velicina, k.od, k.do, k.nad])]);
    const jenPosun = klic(o) === klic(opravy);
    if (!jenPosun) {
      // podrobná měření dotčených dnů se opravují při stahování, proto se při otevření dne stáhnou znovu (jeden dotaz na den)
      const dny = new Set([...opravDny(o), ...opravDny(opravy || {})]);
      for (const d of dny) await idb.del('day5d/' + d);
    }
    opravy = o; LS.set('meteo.opravy', o);
  } catch (err) { note('Opravy dat: ' + err.message); }
}
async function wuGet(path, params = {}) {
  if (!cfg.station || !cfg.wuKey) throw new Error('Nejprve v nastavení zadejte ID stanice a přístupový klíč k Weather Underground.');
  await limiter();
  const q = new URLSearchParams({ stationId: cfg.station, format: 'json', units: 'm', numericPrecision: 'decimal', ...params, apiKey: cfg.wuKey });
  let r;
  try { r = await fetch(WU + path + '?' + q, { cache: 'no-store' }); }
  catch { throw new Error('Nepodařilo se spojit s Weather Underground. Jste připojen k internetu?'); }
  if (r.status === 204) return [];
  if (r.status === 401) throw new Error('Weather Underground odmítl přístupový klíč. Zkontrolujte ho v nastavení.');
  if (r.status === 429) throw new Error('Weather Underground hlásí příliš mnoho dotazů. Zkuste to za chvíli.');
  if (!r.ok) {
    let detail = '';
    try { const b = await r.text(); try { const j = JSON.parse(b); detail = (j.errors || []).map(e => (e.error && (e.error.code + ' ' + e.error.message)) || '').filter(Boolean).join('; '); } catch { detail = b.slice(0, 160); } } catch { }
    const shown = Object.entries(params).map(([k, v]) => k + '=' + v).join(' ');
    const e = new Error(`Weather Underground vrátil chybu ${r.status} (${path}${shown ? ' ' + shown : ''})${detail ? ': ' + detail : ''}`);
    e.status = r.status; throw e;
  }
  const t = await r.text(); if (!t.trim()) return [];
  const j = JSON.parse(t);
  // opravy se při stahování přidávají jen do podrobných měření; hodinová a denní data se ukládají původní a opravují při zobrazení
  const list = j.observations || j.summaries || [];
  return /\/all/.test(path) ? opravSrazky(list, path) : list;
}

function dedupe(recs, keyf) {
  const m = new Map();
  for (const r of recs) if (/^\d{4}-\d\d-\d\d$/.test(r.d) && (r.h === undefined || (r.h >= 0 && r.h < 24))) m.set(keyf(r), r);
  return [...m.values()].sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : (a.h || 0) - (b.h || 0));
}



// ---------- GitHub ----------
const b64enc = s => { const b = new TextEncoder().encode(s); let bin = ''; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(bin); };
const b64dec = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0)));
const gh = {
  shas: {},
  ready() { return !!(cfg.ghToken && cfg.ghOwner && cfg.ghRepo); },
  async api(path, opt = {}) {
    let r;
    try {
      r = await fetch('https://api.github.com' + path, {
        ...opt, cache: 'no-store',
        headers: { Authorization: 'Bearer ' + cfg.ghToken, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
      });
    } catch { throw new Error('nepodařilo se spojit s GitHubem'); }
    if (r.status === 404) return null;
    if (r.status === 401) throw new Error('GitHub odmítl přístupový klíč (neplatný nebo mu vypršela platnost)');
    if (r.status === 403) throw new Error('klíč nemá oprávnění k repozitáři (potřebuje Contents: Read and write)');
    if (!r.ok) { const t = await r.text(); const e = new Error('GitHub ' + r.status + ': ' + t.slice(0, 120)); e.status = r.status; throw e; }
    return r.json();
  },
  cpath(p) { return `/repos/${encodeURIComponent(cfg.ghOwner)}/${encodeURIComponent(cfg.ghRepo)}/contents/` + p.split('/').map(encodeURIComponent).join('/'); },
  async getFile(p) {
    const r = await this.api(this.cpath(p)); if (!r) return null;
    this.shas[p] = r.sha;
    if (r.content == null || r.content === '') return null;
    return JSON.parse(b64dec(r.content));
  },
  async putFile(p, obj, message, retry = true) {
    let sha = this.shas[p];
    if (sha === undefined) { const r = await this.api(this.cpath(p)); sha = r ? r.sha : null; }
    const body = { message, content: b64enc(JSON.stringify(obj)) }; if (sha) body.sha = sha;
    try {
      const r = await this.api(this.cpath(p), { method: 'PUT', body: JSON.stringify(body) });
      this.shas[p] = r && r.content ? r.content.sha : undefined;
    } catch (e) {
      if (retry && (e.status === 409 || e.status === 422)) { delete this.shas[p]; return this.putFile(p, obj, message, false); }
      throw e;
    }
  },
  async verify() {
    const u = await this.api('/user'); if (!u) throw new Error('klíč nefunguje');
    cfg.ghOwner = u.login;
    const r = await this.api(`/repos/${encodeURIComponent(cfg.ghOwner)}/${encodeURIComponent(cfg.ghRepo)}`);
    if (!r) throw new Error(`repozitář ${cfg.ghOwner}/${cfg.ghRepo} nenalezen, nebo k němu klíč nemá přístup`);
    if (!r.private) throw new Error(`repozitář ${r.full_name} je veřejný. Data by viděl kdokoli, nastavte ho jako soukromý (Private).`);
    return r.full_name;
  }
};

// ---------- databáze (db/ v úložišti dat, vytváří ji noční skript scripts/databaze.py) ----------
// Hodinová a denní data za celou dobu stanice spočtená z pětiminutových dat i s opravami a doplněními.
// Přehled db/index.json nese otisk každého měsíce; uložený měsíc se znovu stáhne, jen když se otisk změní.
// Dny po konci databáze (dnešek, ráno i včerejšek) si aplikace spočítá sama z pětiminutových dat (souhrnDne).
let dbIndex = null, dbIndexAt = 0, dbIndexP = null;
async function dbIdx() {
  if (!gh.ready()) return null;
  if (dbIndex && Date.now() - dbIndexAt < 30 * 60e3) return dbIndex;
  if (dbIndexP) return dbIndexP;
  dbIndexP = (async () => {
    try {
      const i = await gh.getFile('db/index.json');
      if (i && i.mesice && i.do) { dbIndex = i; dbIndexAt = Date.now(); await idb.set('db/index', i); }
    } catch (err) { note('Databáze: ' + err.message); }
    if (!dbIndex) { try { dbIndex = await idb.get('db/index'); } catch { } }
    return dbIndex;
  })().finally(() => { dbIndexP = null; });
  return dbIndexP;
}
const dbOn = () => !!(gh.ready() && dbIndex);
async function loadMonthDb(kind, ymStr, I) {
  if (monthState(ymStr) === 'future') return [];
  const key = 'db/' + kind + '/' + ymStr, ot = I.mesice[ymStr] && I.mesice[ymStr][kind];
  let recs = [];
  if (ot) {
    let e = await idb.get(key);
    if (!e || e.otisk !== ot) {
      setBusy(1);
      try {
        const g = await gh.getFile(`db/${kind}/${ymStr}.json`);
        if (g && Array.isArray(g.records)) { e = { otisk: ot, records: g.records }; await idb.set(key, e); }
      } catch (err) { note('Databáze: ' + err.message); }
      finally { setBusy(-1); }
    }
    if (e) recs = e.records.slice();
  }
  const td = ymd(today()), dny = [];
  for (let d = parseYmd(ymStr + '-01'); ymOf(d) === ymStr && ymd(d) <= td; d = addDays(d, 1)) if (ymd(d) > I.do) dny.push(ymd(d));
  if (dny.length) {
    const R = await Promise.all(dny.map(d => dayDetail(d).catch(() => null)));
    R.forEach((x, i) => { if (!x || !x.sum) return; if (kind === 'hourly') recs.push(...x.sum.hours.map(h => ({ d: dny[i], ...h }))); else recs.push({ d: dny[i], ...x.sum.day }); });
  }
  return recs;
}

// ---------- načítání dat po měsících ----------
const STALE = 10 * 60e3;
const inflight = new Map();
function monthState(ymStr) {
  const [y, m] = ymStr.split('-').map(Number);
  const first = new Date(y, m - 1, 1), next = new Date(y, m, 1);
  if (first > today()) return 'future';
  return Date.now() > next.getTime() + 6 * 3600e3 ? 'past' : 'current';
}
async function loadDnes(kind, ymStr) {
  const d = ymd(today()); if (ymStr !== d.slice(0, 7)) return [];
  const x = await dayDetail(d).catch(() => null); if (!x || !x.sum) return [];
  return kind === 'hourly' ? x.sum.hours.map(h => ({ d, ...h })) : [{ d, ...x.sum.day }];
}
function getMonth(kind, ymStr) {
  const k = kind + '/' + ymStr;
  if (inflight.has(k)) return inflight.get(k);
  // bez databáze jen dnešní den z podrobných měření (Weather Underground a Ecowitt)
  const p = dbIdx().then(I => I ? loadMonthDb(kind, ymStr, I) : loadDnes(kind, ymStr)).finally(() => inflight.delete(k));
  inflight.set(k, p); return p;
}
// Přesné hodinové srážky z podrobných měření (history/all, jen po dnech). Hodinová data WU totiž udávají
// úhrn od půlnoci k okamžiku, který neleží přesně na konci hodiny, takže se déšť posouvá mezi hodinami.
const r5inflight = new Map();
// podrobná měření dne: hodinové srážky a přesné časy maxim a minim
function dayDetail(d) {
  if (r5inflight.has(d)) return r5inflight.get(d);
  const p = nactiSvitVzor().then(() => rain5load(d)).then(res => ecoFine(d, res)).then(res => posunDen(d, res)).then(res => tlakSouhrn(d, res)).finally(() => r5inflight.delete(d)); r5inflight.set(d, p); return p;
}
const EXT = { temp: ['tempHigh', 'tempLow'], dew: ['dewptHigh', 'dewptLow'], hum: ['humidityHigh', 'humidityLow'], press: ['pressureMax', 'pressureMin'], wind: ['windspeedHigh', null], gust: ['windgustHigh', null], solar: ['solarRadiationHigh', null], uv: ['uvHigh', null] };
// podrobná měření dne z úložiště dat (fine/RRRR/MM/RRRR-MM-DD.json) převedená do tvaru měření WU; null, když tam den není
// u dnů s doplněním ze sousední stanice se bere jejich pětiminutová řada z databáze (db/pet/, sloupec „dopl“)
async function fineRepo(d, pet) {
  if (!gh.ready()) return null;
  let j;
  try { j = await gh.getFile(`${pet ? 'db/pet' : 'fine'}/${d.slice(0, 4)}/${d.slice(5, 7)}/${d}.json`); } catch (err) { note('Podrobná měření z úložiště: ' + err.message); return null; }
  if (!j || !Array.isArray(j.sloupce) || !Array.isArray(j.radky)) return null;
  const c = j.sloupce, ic = c.indexOf('cas');
  const list = j.radky.map(r => { const m = {}; c.forEach((k, i) => { if (i !== ic) m[k] = r[i]; }); return { obsTimeLocal: `${d} ${r[ic]}`, metric: m }; });
  // stejné opravy jako u měření z WU (vyřazení, odečtené srážky); data z databáze (db/pet/) už vyřazení mají
  // a doplněné hodnoty se vyřazovat nesmějí, proto u nich jen odečty srážek
  return opravSrazky(list, '', pet);
}
// ---------- souhrny dne z pětiminutových dat ----------
// Pro dny, které databáze ještě nemá (dnešek, ráno i včerejšek). STEJNÁ PRAVIDLA JAKO scripts/databaze.py
// v úložišti dat – při změně pravidel upravit obě místa: maximum z nejvyšších, minimum z nejnižších a průměr
// z průměrných hodnot měření, průměr jen při pokrytí aspoň 75 %, srážky jako součet přírůstků s vynulováním.
// Úplnost (stejná pravidla jako scripts/databaze.py): hodina aspoň 90 % měření, den aspoň 90 % měření a výpadek
// nejvýš 30 minut, delší období (týden, měsíc, rok) a souhrn aspoň 90 % měření (hranice z indexu databáze). Průměr jen u úplných (vítr vždy).
// Probíhající období se posuzuje podle dosud uplynulé doby a ve sloupcovém grafu je vždy obrysem.
const POKRYTI = 0.90, MAX_VYPADEK = 30;
const POKRYTI_OBDOBI = () => (dbIndex && dbIndex.pokryti_obdobi) || 0.90;
const SUM_HLA = { temp: ['tempHigh', 'tempLow', 'tempAvg'], dew: ['dewptHigh', 'dewptLow', 'dewptAvg'], hum: ['humidityHigh', 'humidityLow', 'humidityAvg'],
  wind: ['windspeedHigh', 'windspeedLow', 'windspeedAvg'], gust: ['windgustHigh', 'windgustLow', 'windgustAvg'],
  solar: ['solarRadiationHigh', 'solarRadiationLow', 'solarRadiationAvg'], uv: ['uvHigh', 'uvLow', 'uvAvg'] };
// záření a UV z WU a z úložiště mají jen maxima za interval – nejnižší a průměrná hodnota se pak berou z maxim (jako dosud)
const SUM_ZAL = { solarRadiationLow: 'solarRadiationHigh', solarRadiationAvg: 'solarRadiationHigh', uvLow: 'uvHigh', uvAvg: 'uvHigh' };
const gSum = (r, f) => { const v = r.g(f); return v != null || !SUM_ZAL[f] || r.pc ? v : r.g(SUM_ZAL[f]); };
// očekávaný počet pětiminutových měření v každé místní hodině dne (změny času); u dneška jen do doby před 10 minutami
function ocekavano(d) {
  const a = parseYmd(d), b = addDays(a, 1), now = Date.now() - 600e3, hod = new Array(24).fill(0);
  for (let t = a.getTime(); t < b.getTime() && t <= now; t += 300e3) hod[new Date(t).getHours()]++;
  return hod;
}
// nejdelší úsek bez měření (minuty) od začátku dne do konce (u dneška do doby před 10 minutami)
function vypadekMin(mins, konec) {
  const t = [...new Set(mins.map(m => Math.round(m / 5)))].sort((a, b) => a - b), body = [-1, ...t, Math.round(konec / 5)];
  let g = 0; for (let i = 1; i < body.length; i++) g = Math.max(g, (body[i] - body[i - 1] - 1) * 5); return g;
}
// značka neúplnosti a počty měření; den (konec != null) je neúplný i při výpadku delším než 30 minut
function neupl(z, v, n, o, mins, konec) {
  if (o && n < o) z.pocet = { ...(z.pocet || {}), [v]: n };
  z.oc = o;
  const g = konec != null && mins ? vypadekMin(mins, konec) : 0;
  if (g > MAX_VYPADEK) z.vypadek = { ...(z.vypadek || {}), [v]: g };
  const nu = n && o && (n / o < POKRYTI || g > MAX_VYPADEK);
  if (nu) z.neupl = { ...(z.neupl || {}), [v]: Math.round(Math.min(n / o, 1) * 100) };
  return !!nu;
}
const konecDne = d => d === ymd(today()) ? Math.max(5, Math.floor((Date.now() - 600e3 - parseYmd(d).getTime()) / 60000)) : 1440;
function souhrnSkupiny(rows, o, d) {
  const z = {}, konec = d ? konecDne(d) : null;
  for (const [v, [ch, cl, ca]] of Object.entries(SUM_HLA)) {
    const hi = rows.map(r => gSum(r, ch)).filter(x => x != null), lo = rows.map(r => gSum(r, cl)).filter(x => x != null), av = rows.map(r => gSum(r, ca)).filter(x => x != null);
    const nu = neupl(z, v, av.length, o, rows.filter(r => gSum(r, ca) != null).map(r => r.mi), konec);
    if (!hi.length && !lo.length && !av.length) { z[v] = [null, null, null]; continue; }
    const pr = av.length ? r2(av.reduce((a, b) => a + b, 0) / av.length) : null;
    z[v] = [hi.length ? r2(Math.max(...hi)) : null, lo.length ? r2(Math.min(...lo)) : null, !nu || v === 'wind' ? pr : null]; // vítr i z neúplných dat
    if (nu && v !== 'wind' && pr != null) z.sur = { ...(z.sur || {}), [v]: pr };
  }
  const dr = rows.map(r => r.g('winddirAvg')).filter(x => x != null);
  const sx = dr.reduce((a, x) => a + Math.sin(x * Math.PI / 180), 0), cx = dr.reduce((a, x) => a + Math.cos(x * Math.PI / 180), 0);
  z.dir = dr.length && (Math.abs(sx) > 1e-9 || Math.abs(cx) > 1e-9) ? Math.round(((Math.atan2(sx, cx) * 180 / Math.PI) + 360) % 360) : null;
  z.n = rows.length;
  return z;
}
// sluneční svit: záření aspoň k × vzor záření za jasné oblohy pro danou polohu Slunce a Slunce výš než min_vyska
// (vzor svit_vzor.json v úložišti dat, stejný výpočet jako scripts/databaze.py)
const POLOHA = [49.69894, 13.576763];
let svitVzor = null, svitVzorP = null;
function nactiSvitVzor() {
  if (svitVzorP) return svitVzorP;
  svitVzorP = (async () => {
    try { svitVzor = await idb.get('svit_vzor') || null; } catch { }
    if (!gh.ready()) return;
    try { const g = await gh.getFile('svit_vzor.json'); if (g && g.vzor) { svitVzor = g; await idb.set('svit_vzor', g); } } catch { }
  })();
  return svitVzorP;
}
function polohaSlunce(ep) {
  const d = ep / 86400 + 2440587.5 - 2451545.0, rad = Math.PI / 180;
  const g = ((357.529 + 0.98560028 * d) % 360) * rad, q = (280.459 + 0.98564736 * d) % 360;
  const lam = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad, e = (23.439 - 0.00000036 * d) * rad;
  const dec = Math.asin(Math.sin(e) * Math.sin(lam)), ra = Math.atan2(Math.cos(e) * Math.sin(lam), Math.cos(lam));
  const ha = (((18.697374558 + 24.06570982441908 * d) % 24) * 15 + POLOHA[1]) * rad - ra, la = POLOHA[0] * rad;
  const el = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha)) / rad;
  const az = ((Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(la) - Math.tan(dec) * Math.cos(la)) / rad + 180) % 360 + 360) % 360;
  return [el, az];
}
// 5 minut svitu, když Slunce svítí, jinak 0; null bez měření záření nebo bez vzoru
function svitMin(ep, g) {
  if (g == null || ep == null || !svitVzor || !svitVzor.vzor) return null;
  if (ep > 1e11) ep /= 1000;
  const [el, az] = polohaSlunce(ep), ref = el > 0 ? svitVzor.vzor[`${Math.floor(az / 5)},${Math.floor(el / 2)}`] : null;
  const k = el < svitVzor.hranice ? svitVzor.k_nizko : svitVzor.k_vysoko;
  return el > svitVzor.min_vyska && ref && g > k * ref ? 5 : 0;
}
function souhrnZObs(d, obs) {
  const rows = [];
  for (const o of obs) {
    const t = String(o.obsTimeLocal || ''); if (!t.startsWith(d)) continue;
    const mi = Number(t.slice(11, 13)) * 60 + Number(t.slice(14, 16)); if (!(mi >= 0 && mi < 1440)) continue;
    const m = o.metric || {}; rows.push({ mi, pc: !!o.pc, g: f => num(m[f] ?? o[f]), sv: svitMin(num(o.epoch) || (o.obsTimeUtc ? Date.parse(o.obsTimeUtc) / 1000 : Date.parse(t.slice(0, 19).replace(' ', 'T')) / 1000), num(o.solarRadiationHigh ?? m.solarRadiationHigh)) });
  }
  if (!rows.length) return null;
  rows.sort((a, b) => a.mi - b.mi);
  // srážky: přírůstky úhrnu; vynulování počítadla je jen pokles na nulu, po kterém se úhrn do 60 minut nevrátí
  const pts = rows.map(r => [r.mi, r.g('precipTotal')]).filter(x => x[1] != null), inc = [];
  let prev = null;
  pts.forEach(([m, v], i) => {
    if (prev == null) { inc.push([m, v]); prev = v; return; }
    if (v >= prev - 1e-9) { inc.push([m, r2(v - prev)]); prev = v; return; }
    if (v > 1e-9 || pts.slice(i + 1).some(([m2, v2]) => m2 - m <= 60 && v2 >= prev - 1e-9)) return;
    inc.push([m, v]); prev = v;
  });
  const oprR = new Set();
  for (const k of srazkyOpr().filter(k => k.den === d)) {
    const [hh, mm] = (k.od || '00:00').split(':').map(Number); let zb = k.mm;
    inc.forEach((x, j) => { if (x[0] < hh * 60 + mm || zb <= 0 || x[1] <= 0) return; const u = Math.min(x[1], zb); inc[j] = [x[0], r2(x[1] - u)]; zb = r2(zb - u); oprR.add(Math.floor(x[0] / 60)); });
  }
  const oc = ocekavano(d), nR = rows.filter(r => r.g('precipTotal') != null), hours = [];
  let rc = 0;
  for (let h = 0; h < 24; h++) {
    const ro = rows.filter(r => Math.floor(r.mi / 60) === h), ih = inc.filter(x => Math.floor(x[0] / 60) === h);
    rc = r2(rc + ih.reduce((a, x) => a + x[1], 0));
    if (!ro.length || !oc[h]) continue;
    const z = { h, ...souhrnSkupiny(ro, oc[h]) }, nr = ro.filter(r => r.g('precipTotal') != null).length;
    z.rain = nr ? r2(ih.reduce((a, x) => a + x[1], 0)) : null; z.rc = rc; neupl(z, 'rain', nr, oc[h]);
    const svh = ro.filter(r => r.sv != null); z.sun = svh.length ? r2(svh.reduce((a, r) => a + r.sv, 0) / 60) : null; if (svh.length) neupl(z, 'sun', svh.length, oc[h]);
    if (oprR.has(h)) z.opr = ['rain'];
    hours.push(z);
  }
  const O = oc.reduce((a, b) => a + b, 0), day = souhrnSkupiny(rows, O, d);
  day.rain = nR.length ? r2(inc.reduce((a, x) => a + x[1], 0)) : null; day.rc = day.rain; neupl(day, 'rain', nR.length, O, nR.map(r => r.mi), konecDne(d));
  if (oprR.size) day.opr = ['rain'];
  const svd = rows.filter(r => r.sv != null);
  day.sun = svd.length ? r2(svd.reduce((a, r) => a + r.sv, 0) / 60) : null; if (svd.length) neupl(day, 'sun', svd.length, O, svd.map(r => r.mi), konecDne(d));
  return { hours, day };
}
// tlak do souhrnů až po Ecowittu a posunech (z jemné řady dne)
function tlakSouhrn(d, res) {
  if (!res || !res.sum || !res.fine) return res;
  const F = res.fine, T = F.tp || F.t, P = F.v.press || [], fl = !F.tp && F.opr ? F.opr.press : null, oc = ocekavano(d);
  const by = Array.from({ length: 24 }, () => []), oh = new Set();
  T.forEach((t, i) => { if (P[i] == null) return; const h = Math.floor(t / 60); by[h].push(P[i]); if (fl && fl[i]) oh.add(h); });
  const byT = Array.from({ length: 24 }, () => []); T.forEach((t, i) => { if (P[i] != null) byT[Math.floor(t / 60)].push(t); });
  // u meteoserveru (záznam každých 16–32 s) se úplnost počítá z obsazených pětiminutových úseků jako u pětiminutových dat
  const pocet = (xs, ts) => res.src === 'pc' ? new Set(ts.map(t => Math.floor(t / 5))).size : xs.length;
  const znac = (z, xs, o, op, ts, konec, tsN) => {
    if (z.neupl) delete z.neupl.press; if (z.pocet) delete z.pocet.press; if (z.sur) delete z.sur.press; if (z.vypadek) delete z.vypadek.press;
    const nu = neupl(z, 'press', pocet(xs, tsN || ts || []), o, ts, konec), pr = xs.length ? r2(xs.reduce((a, b) => a + b, 0) / xs.length) : null;
    z.press = xs.length ? [r2(Math.max(...xs)), r2(Math.min(...xs)), nu ? null : pr] : [null, null, null];
    if (nu && pr != null) z.sur = { ...(z.sur || {}), press: pr };
    if (op) z.opr = [...new Set([...(z.opr || []), 'press'])]; return z;
  };
  const kopie = z => ({ ...z, neupl: z.neupl ? { ...z.neupl } : undefined, pocet: z.pocet ? { ...z.pocet } : undefined, sur: z.sur ? { ...z.sur } : undefined, vypadek: z.vypadek ? { ...z.vypadek } : undefined });
  const cist = z => { for (const k of ['neupl', 'pocet', 'sur', 'vypadek']) if (!z[k] || !Object.keys(z[k]).length) delete z[k]; return z; };
  const hours = res.sum.hours.map(z => cist(znac(kopie(z), by[z.h], oc[z.h], oh.has(z.h), undefined, undefined, byT[z.h])));
  const day = cist(znac(kopie(res.sum.day), by.flat(), oc.reduce((a, b) => a + b, 0), oh.size > 0, byT.flat(), konecDne(d)));
  if (!day.neupl) delete day.neupl;
  return { ...res, sum: { hours, day } };
}
async function rain5load(d) {
  const key = 'day5d/' + d, e = await idb.get(key), isToday = d === ymd(today());
  // dnešní podrobná data se stahují při každém obnovení (každých 5 minut)
  // den z úložiště platí trvale; den z WU (dřív stažený nebo v úložišti ještě nebyl) se po čase zkusí vzít z úložiště
  const petOt = dbIndex && dbIndex.pet ? dbIndex.pet[d] : null;
  if (e && e.sv === 9 && (petOt ? e.src === 'pet' && e.otisk === petOt : e.src === 'fine') ) return e;
  if (e && e.sv === 9 && !petOt && ( (e.final && !gh.ready()) || Date.now() - e.fetchedAt < (isToday ? (pcReady() ? 60e3 : 4 * 60e3) : e.final ? 6 * 3600e3 : STALE))) return e;
  setBusy(1);
  try {
    // u dneška bývá historie neúplná, proto se doplní měřeními za posledních 24 hodin
    let obs = [];
    // starší dny se berou z úložiště dat (fine/, noční stahování); z WU jen dnešek a dny, které tam ještě nejsou
    let src = 'wu';
    if (!isToday && petOt) { obs = await fineRepo(d, true); if (obs) src = 'pet'; }
    if (!isToday && src !== 'pet') { obs = await fineRepo(d); if (obs) src = 'fine'; }
    if (!isToday && obs == null) obs = await wuGet('history/all', { date: d.replace(/-/g, '') });
    // dnešek přednostně z meteoserveru na domácím počítači (plné rozlišení); když neodpoví, z WU jako dosud
    if (isToday && pcReady()) {
      try { const p = await pcDnes(); if (p.radky.length) { obs = opravSrazky(pcObs(p)); src = 'pc'; } }
      catch (err) { note('Meteoserver: ' + err.message); }
    }
    if (isToday && src !== 'pc') {
      let x = [];
      try { x = await wuGet('observations/all/1day'); } catch (err) { x = await wuGet('history/all', { date: d.replace(/-/g, '') }); }
      const seen = new Map(); for (const o of obs.concat(x)) { const t = String(o.obsTimeLocal || ''); if (t.startsWith(d)) seen.set(t, o); }
      obs = [...seen.values()].sort((a, b) => String(a.obsTimeLocal) < String(b.obsTimeLocal) ? -1 : 1);
    }
    const pts = obs.map(o => ({ t: String(o.obsTimeLocal || ''), c: num((o.metric || {}).precipTotal) }))
      .filter(x => x.t.startsWith(d) && x.c != null);
    let hours = null;
    if (pts.length) {
      const end = new Array(24).fill(null); let last = -1;
      for (const x of pts) { const h = Number(x.t.slice(11, 13)); if (!(h >= 0 && h < 24)) continue; end[h] = end[h] == null ? x.c : Math.max(end[h], x.c); if (h > last) last = h; }
      hours = new Array(24).fill(null); let prev = 0;
      for (let h = 0; h <= last; h++) {
        if (end[h] == null) { hours[h] = 0; continue; }
        hours[h] = r2(Math.max(0, end[h] - prev)); prev = Math.max(prev, end[h]);
      }
    }
    const ext = {};
    for (const [v, [fh, fl]] of Object.entries(EXT)) {
      const x = {};
      for (const o of obs) {
        const t = String(o.obsTimeLocal || ''); if (!t.startsWith(d)) continue;
        const m = o.metric || {}, g = f => num(m[f] ?? o[f]), hm = t.slice(11, 16).replace(/^0(\d)/, '$1');
        const h = g(fh) ?? g(fh.replace(/High$|Max$/, '')); if (h != null && (x.hi == null || h > x.hi)) { x.hi = h; x.hiT = hm; }
        if (fl) { const l = g(fl) ?? g(fl.replace(/Low$|Min$/, '')); if (l != null && (x.lo == null || l < x.lo)) { x.lo = l; x.loT = hm; } }
      }
      if (x.hi != null) ext[v] = x;
    }
    // jemná řada pro čárový graf dne: minuty od půlnoci a hodnoty (průměr za interval, u nárazů, záření a UV maximum, u srážek úhrn od půlnoci)
    const FINE = { temp: ['tempAvg', 'temp'], dew: ['dewptAvg', 'dewpt'], hum: ['humidityAvg', 'humidity'], wind: ['windspeedAvg', 'windSpeed'], gust: ['windgustHigh', 'windGust'], solar: ['solarRadiationHigh', 'solarRadiation'], uv: ['uvHigh', 'uv'], rain: ['precipTotal'], dir: ['winddirAvg', 'winddir'] };
    const fine = { t: [], v: Object.fromEntries([...Object.keys(FINE), 'press'].map(k => [k, []])) };
    const DOPL = ['temp', 'dew', 'hum', 'press'], dopl = Object.fromEntries(DOPL.map(k => [k, []]));
    for (const o of obs) {
      const t = String(o.obsTimeLocal || ''); if (!t.startsWith(d)) continue;
      const mi = Number(t.slice(11, 13)) * 60 + Number(t.slice(14, 16)) + (src === 'pc' ? (Number(t.slice(17, 19)) || 0) / 60 : 0); if (!(mi >= 0 && mi < 1440)) continue;
      const m = o.metric || {}, g = f => num(m[f] ?? o[f]);
      fine.t.push(mi);
      for (const [k, fs] of Object.entries(FINE)) { let v = null; for (const f of fs) { v = g(f); if (v != null) break; } fine.v[k].push(v); }
      const pmx = g('pressureMax'), pmn = g('pressureMin');
      fine.v.press.push(pmx != null && pmn != null ? (pmx + pmn) / 2 : (pmx ?? pmn ?? g('pressure')));
      const dp = String(m.dopl || '').split(','); DOPL.forEach(k => dopl[k].push(dp.includes(k)));
    }
    // doplněné hodnoty se v grafu dne vyznačí jako opravy a doplnění
    const op = Object.fromEntries(DOPL.filter(k => dopl[k].some(Boolean)).map(k => [k, dopl[k]]));
    if (Object.keys(op).length) fine.opr = op;
    if (src === 'pc') fine.pc = true;
    const final = Date.now() > addDays(parseYmd(d), 1).getTime() + 3600e3;
    const res = { sv: 9, final, src, otisk: src === 'pet' ? petOt : undefined, fetchedAt: Date.now(), hours, ext, fine, sum: souhrnZObs(d, src === 'pc' ? pcPet(d, obs) : obs) };
    await idb.set(key, res);
    return res;
  } catch (err) { note('Podrobná měření: ' + err.message); return e || null; }
  finally { setBusy(-1); }
}

async function getRange(kind, s, e) {
  const months = [];
  for (let d = new Date(s.getFullYear(), s.getMonth(), 1); d < e; d = addMonths(d, 1)) months.push(ymOf(d));
  const arrs = await Promise.all(months.map(m => getMonth(kind, m)));
  const S = ymd(s), E = ymd(e);
  return arrs.flat().filter(r => r.d >= S && r.d < E);
}

// ---------- předpovědi modelů (Open-Meteo a yr.no) ----------
const FC_VARS = ['temp', 'rain', 'wind', 'gust', 'press', 'hum', 'dew'];
const MODELS = [
  { k: 'aladin', n: 'ALADIN', full: 'ALADIN – ČHMÚ, Česko', om: 'chmi_aladin_seamless', c: '#7C3AED' },
  { k: 'icon', n: 'ICON', full: 'ICON – DWD, Německo', om: 'dwd_icon_seamless', c: '#BE185D' },
  { k: 'icond2', n: 'ICON-D2', full: 'ICON-D2 2 km – DWD, Německo', om: 'dwd_icon_d2_native', c: '#DB2777' },
  { k: 'ecmwf', n: 'ECMWF', full: 'ECMWF IFS 9 km – Evropské centrum', om: 'ecmwf_ifs', c: '#C2410C' },
  { k: 'yr', n: 'yr.no', full: 'yr.no – MET Norway', yr: true, c: '#2563EB' },
  { k: 'aifs', n: 'ECMWF AI', full: 'ECMWF AIFS – umělá inteligence', om: 'ecmwf_aifs025_single', c: '#EA580C' },
  { k: 'aicon', n: 'ICON AI', full: 'AICON – DWD, umělá inteligence', om: 'dwd_aicon_global_native', c: '#EC4899' },
  { k: 'gfs', n: 'GFS', full: 'GFS – NOAA, USA', om: 'ncep_gfs_seamless', c: '#4338CA' },
  { k: 'aigfs', n: 'GFS AI', full: 'AIGFS – NOAA, umělá inteligence', om: 'ncep_aigfs025', c: '#6366F1' },
  { k: 'mf', n: 'Météo-France', full: 'ARPEGE/AROME – Météo-France', om: 'meteofrance_seamless', c: '#1E3A8A' },
  { k: 'ukmo', n: 'UKMO', full: 'UK Met Office – Velká Británie', om: 'ukmo_seamless', c: '#4D7C0F' },
  { k: 'gem', n: 'GEM', full: 'GEM – Kanada', om: 'cmc_gem_seamless', c: '#B91C1C' },
  { k: 'jma', n: 'JMA', full: 'JMA – Japonsko', om: 'jma_seamless', c: '#A16207' },
  { k: 'cma', n: 'CMA', full: 'CMA GRAPES – Čína', om: 'cma_grapes_global', c: '#9F1239' },
  { k: 'meteoswiss', n: 'MeteoSwiss', full: 'ICON CH2 – MeteoSwiss, Švýcarsko', om: 'meteoswiss_icon_ch2', c: '#DC2626' },
  { k: 'geosphere', n: 'GeoSphere', full: 'C-LAEF – GeoSphere, Rakousko', om: 'geosphere_claef_austria', c: '#0F766E' },
  { k: 'knmi', n: 'KNMI', full: 'Harmonie Evropa – KNMI, Nizozemsko', om: 'knmi_harmonie_arome_europe', c: '#D97706' },
  { k: 'dmi', n: 'DMI', full: 'Harmonie Evropa – DMI, Dánsko', om: 'dmi_harmonie_arome_europe', c: '#57534E' }

];
const VAR_ORDER = ['temp', 'rain', 'wind', 'gust', 'press', 'hum', 'dew', 'solar', 'sun', 'uv'];
const MODEL = Object.fromEntries(MODELS.map(m => [m.k, m]));
let fcModels = LS.get('meteo.fcmodels', ['aladin', 'icon', 'ecmwf', 'yr']).filter(k => MODEL[k]);
let fcOn = LS.get('meteo.fcon', null) || fcModels.slice();
const fcMem = new Map(), fcInflight = new Map();
const fcStat = () => LS.get('meteo.fcstat', {});
const setFcStat = (k, v) => { const x = fcStat(); x[k] = v; LS.set('meteo.fcstat', x); };
const avg2 = (a, b) => a == null ? (b ?? null) : b == null ? a : (a + b) / 2;
const maxDay = () => st.scale === 'day' ? addDays(today(), 2) : today();

async function omFetch(id) {
  const q = new URLSearchParams({ latitude: cfg.lat, longitude: cfg.lon, hourly: 'temperature_2m,precipitation,wind_speed_10m,wind_gusts_10m,pressure_msl,wind_direction_10m,relative_humidity_2m,dew_point_2m', models: id, timezone: 'Europe/Prague', forecast_days: '3', wind_speed_unit: 'kmh' });
  let r; try { r = await fetch('https://api.open-meteo.com/v1/forecast?' + q, { cache: 'no-store' }); } catch { throw new Error('nepodařilo se spojit s Open-Meteo'); }
  if (!r.ok) { let m = ''; try { m = (await r.json()).reason || ''; } catch { } throw new Error('Open-Meteo ' + r.status + (m ? ': ' + m : '')); }
  const H = (await r.json()).hourly || {}, t = H.time || [];
  const T = H.temperature_2m || [], P = H.precipitation || [], W = H.wind_speed_10m || [], G = H.wind_gusts_10m || [], PR = H.pressure_msl || [], WD = H.wind_direction_10m || [];
  const RH = H.relative_humidity_2m || [], DP = H.dew_point_2m || [];
  // hodnoty k okamžiku → průměr začátku a konce hodiny; srážky a nárazy jsou za předchozí hodinu → bere se konec hodiny
  return t.map((x, i) => [x.slice(0, 10), Number(x.slice(11, 13)), avg2(T[i], T[i + 1]), P[i + 1] ?? null, avg2(W[i], W[i + 1]), G[i + 1] ?? null, avg2(PR[i], PR[i + 1]),
    T[i] ?? null, P[i] ?? null, W[i] ?? null, G[i] ?? null, PR[i] ?? null, WD[i] ?? null,
    avg2(RH[i], RH[i + 1]), avg2(DP[i], DP[i + 1]), RH[i] ?? null, DP[i] ?? null]); // 13–16: vlhkost a rosný bod
}
async function yrFetch() {
  const u = `https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=${Number(cfg.lat).toFixed(4)}&lon=${Number(cfg.lon).toFixed(4)}`;
  let r; try { r = await fetch(u); } catch { throw new Error('nepodařilo se spojit s yr.no'); }
  if (!r.ok) throw new Error('yr.no ' + r.status);
  const ts = ((await r.json()).properties || {}).timeseries || [];
  const t0 = today(), N = 73, idx = d => Math.round((d - t0) / 3600e3);
  const inst = { t: new Array(N).fill(null), w: new Array(N).fill(null), g: new Array(N).fill(null), p: new Array(N).fill(null), h: new Array(N).fill(null), dp: new Array(N).fill(null) }, rain = new Array(N).fill(null), sym = new Array(N).fill(null);
  for (const e of ts) {
    const d = new Date(e.time), i = idx(d); if (i < 0 || i >= N) continue;
    const det = ((e.data || {}).instant || {}).details || {};
    inst.t[i] = num(det.air_temperature); inst.p[i] = num(det.air_pressure_at_sea_level); inst.h[i] = num(det.relative_humidity); inst.dp[i] = num(det.dew_point_temperature);
    inst.w[i] = det.wind_speed != null ? det.wind_speed * 3.6 : null; inst.g[i] = det.wind_speed_of_gust != null ? det.wind_speed_of_gust * 3.6 : null;
    const n1 = ((e.data || {}).next_1_hours || {}).details, n6 = ((e.data || {}).next_6_hours || {}).details;
    const s1 = (((e.data || {}).next_1_hours || {}).summary || {}).symbol_code, s6 = (((e.data || {}).next_6_hours || {}).summary || {}).symbol_code;
    if (s1) sym[i] = s1; else if (s6) for (let k = 0; k < 6 && i + k < N; k++) if (!sym[i + k]) sym[i + k] = s6;
    if (n1 && n1.precipitation_amount != null) rain[i] = n1.precipitation_amount;
    else if (n6 && n6.precipitation_amount != null) for (let k = 0; k < 6 && i + k < N; k++) if (rain[i + k] == null) rain[i + k] = n6.precipitation_amount / 6;
  }
  // doplnění mezer (mimo první dva dny dává yr.no hodnoty po 6 hodinách)
  for (const a of Object.values(inst)) {
    let last = -1;
    for (let i = 0; i < N; i++) if (a[i] != null) { if (last >= 0 && i - last > 1 && i - last <= 6) for (let k = last + 1; k < i; k++) a[k] = a[last] + (a[i] - a[last]) * (k - last) / (i - last); last = i; }
  }
  const out = [];
  for (let i = 0; i < N - 1; i++) {
    const d = new Date(t0.getFullYear(), t0.getMonth(), t0.getDate(), i);
    const g = inst.g[i] == null ? inst.g[i + 1] : inst.g[i + 1] == null ? inst.g[i] : Math.max(inst.g[i], inst.g[i + 1]);
    out.push([ymd(d), d.getHours(), avg2(inst.t[i], inst.t[i + 1]), rain[i] != null ? r2(rain[i]) : null, avg2(inst.w[i], inst.w[i + 1]), g, avg2(inst.p[i], inst.p[i + 1]),
      inst.t[i], i > 0 && rain[i - 1] != null ? r2(rain[i - 1]) : null, inst.w[i], inst.g[i], inst.p[i], sym[i],
      avg2(inst.h[i], inst.h[i + 1]), avg2(inst.dp[i], inst.dp[i + 1]), inst.h[i], inst.dp[i]]);
  }
  return out;
}
function fcGet(k) {
  if (fcInflight.has(k)) return fcInflight.get(k);
  const p = fcLoad(k).finally(() => fcInflight.delete(k)); fcInflight.set(k, p); return p;
}
async function fcLoad(k) {
  const m = MODEL[k], ttl = m.yr ? 3 * 3600e3 : 3600e3, loc = cfg.lat + ',' + cfg.lon, day = ymd(today());
  const c = fcMem.get(k) || LS.get('meteo.fc5.' + k, null);
  if (c && c.loc === loc && c.day === day && Date.now() - c.at < ttl) { fcMem.set(k, c); return c; }
  try {
    const rows = m.yr ? await yrFetch() : await omFetch(m.om);
    const has = rows.some(x => x[2] != null);
    const e = { at: Date.now(), loc, day, rows: has ? rows : [] };
    fcMem.set(k, e); LS.set('meteo.fc5.' + k, e); setFcStat(k, has ? 'ok' : 'nodata');
    return e;
  } catch (err) {
    setFcStat(k, 'err'); note(m.n + ': ' + err.message);
    if (c) return c; throw err;
  }
}
// ikony počasí (yr.no) nad grafem dne: dnes až pozítří, vždy, nezávisle na tlačítkách modelů
function iconsWanted() {
  if (st.scale !== 'day' || st.cmp || cfg.lat == null) return false;
  const dd = dayDiff(today(), st.anchor); return dd >= 0 && dd <= 2;
}
function iconRow() {
  if (!iconsWanted() || !model || !model.icons || !model.icons.rows) return null;
  const d = ymd(st.anchor), mp = new Map(model.icons.rows.filter(x => x[0] === d).map(x => [x[1], x[12]]));
  const row = Array.from({ length: 24 }, (_, h) => mp.get(h) || null);
  return row.some(Boolean) ? row : null;
}
// šipky směru větru nad grafem dne (vítr a nárazy): naměřený směr, pro hodiny bez měření předpověď ALADIN
function windRow() {
  if (st.scale !== 'day' || st.cmp || !model) return null;
  const d = ymd(st.anchor), row = new Array(24).fill(null);
  const F = model.A && model.A.fine;
  if (F && F.v.dir) {
    const acc = Array.from({ length: 24 }, () => ({ x: 0, y: 0, sp: 0, n: 0 }));
    F.t.forEach((t, i) => {
      const dir = F.v.dir[i], sp = F.v.wind ? F.v.wind[i] : null; if (dir == null) return;
      const a = acc[Math.floor(t / 60)], w = sp != null ? Math.max(sp, 0.1) : 1;
      a.x += Math.sin(dir * Math.PI / 180) * w; a.y += Math.cos(dir * Math.PI / 180) * w; a.sp += sp || 0; a.n++;
    });
    acc.forEach((a, h) => { if (a.n) row[h] = { deg: (Math.atan2(a.x, a.y) * 180 / Math.PI + 360) % 360, calm: a.sp / a.n < 1, bf: beaufort(a.sp / a.n) }; });
  } else if (model.A) for (const r of model.A.h || []) if (r.d === d && r.dir != null) { const av = r.wind ? r.wind[2] : null; row[r.h] = { deg: r.dir, calm: av != null && av < 1, bf: beaufort(av) }; }
  const dd = dayDiff(today(), st.anchor), nowH = new Date().getHours();
  if (model.windFc && model.windFc.rows && dd >= 0) {
    const mp = new Map(model.windFc.rows.filter(x => x[0] === d).map(x => [x[1], x]));
    for (let h = 0; h < 24; h++) {
      if (row[h] || (dd === 0 && h < nowH)) continue;
      const x = mp.get(h); if (x && x[12] != null) row[h] = { deg: x[12], calm: x[9] != null && x[9] < 1 };
    }
  }
  return row.some(Boolean) ? row : null;
}
// stupeň Beaufortovy stupnice z průměrné rychlosti větru v km/h (meze podle WMO v m/s)
const BFT = [0.3, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7];
function beaufort(kmh) { if (kmh == null) return null; const ms = kmh / 3.6; let b = 0; while (b < 12 && ms >= BFT[b]) b++; return b; }
const bftSvg = (a, cx, cy) => a && a.bf != null ? `<text x="${Math.round(cx * 10) / 10}" y="${cy}" text-anchor="middle" font-size="9" font-weight="600" fill="#4B5563">${a.bf}</text>` : '';
// šipka míří tam, kam vítr fouká (směr větru udává, odkud fouká)
function arrowSvg(a, cx, cy) {
  const f1 = v => Math.round(v * 10) / 10;
  if (!a) return '';
  if (a.calm) return `<line x1="${f1(cx - 3.5)}" y1="${f1(cy)}" x2="${f1(cx + 3.5)}" y2="${f1(cy)}" stroke="#1F2937" stroke-width="1.5" stroke-linecap="round"/>`;
  return `<g transform="translate(${f1(cx)},${f1(cy)}) rotate(${Math.round(a.deg + 180)})"><line x1="0" y1="6" x2="0" y2="-2" stroke="#1F2937" stroke-width="1.4" stroke-linecap="round"/><path d="M0 -7 L3.2 -1.2 L-3.2 -1.2 Z" fill="#1F2937"/></g>`;
}
const iconSvg = (code, x, y, sz) => code && /^[a-z_]+$/.test(code) ? `<image href="ikony/${code}.svg" x="${Math.round(x * 10) / 10}" y="${y}" width="${sz}" height="${sz}"/>` : '';
function fcApplicable() {
  if (st.scale !== 'day' || st.cmp || !FC_VARS.includes(st.v) || cfg.lat == null) return false;
  const dd = dayDiff(today(), st.anchor); return dd >= 0 && dd <= 2;
}
async function loadForecasts() {
  if (!fcApplicable()) return {};
  const keys = fcModels.filter(k => fcOn.includes(k));
  const res = await Promise.allSettled(keys.map(fcGet));
  const out = {}; keys.forEach((k, i) => { if (res[i].status === 'fulfilled') out[k] = res[i].value; });
  return out;
}
// doplní předpovědi zapnutých modelů, které v načtených datech chybí (např. po přepnutí z veličiny bez předpovědí)
async function fillFc() {
  if (!model || !fcApplicable()) return;
  const m0 = model, miss = fcModels.filter(k => fcOn.includes(k) && !(m0.fc || {})[k]);
  if (!miss.length) return;
  const res = await Promise.allSettled(miss.map(fcGet));
  if (model !== m0) return;
  const add = {}; miss.forEach((k, i) => { if (res[i].status === 'fulfilled') add[k] = res[i].value; });
  if (!Object.keys(add).length) return;
  model.fc = { ...(model.fc || {}), ...add };
  if (fcApplicable()) draw();
}
const FCI = { temp: 2, rain: 3, wind: 4, gust: 5, press: 6, hum: 13, dew: 14 };
const FCI0 = { temp: 7, rain: 8, wind: 9, gust: 10, press: 11, hum: 15, dew: 16 };
// předpovědi pro jemný graf dne: body v celých hodinách 0–24 h (u srážek průběžný úhrn od půlnoci)
function fcFine(fc, dayStr, v) {
  const out = [], next = ymd(addDays(parseYmd(dayStr), 1));
  for (const k of fcModels) {
    if (!fcOn.includes(k) || !fc[k] || !fc[k].rows.length) continue;
    const mp = new Map(fc[k].rows.map(x => [x[0] + '|' + x[1], x]));
    const pts = []; let cum = 0, any = false;
    for (let h = 0; h <= 24; h++) {
      const x = h < 24 ? mp.get(dayStr + '|' + h) : mp.get(next + '|0');
      let val = x ? x[FCI0[v]] : null;
      if (v === 'rain') { if (h === 0) val = 0; else if (val != null) { cum += val; val = r2(cum); } }
      if (val != null) { pts.push([h * 60, val]); if (h > 0 || v !== 'rain') any = true; }
    }
    if (any) out.push({ k, n: MODEL[k].n, color: MODEL[k].c, pts });
  }
  return out;
}
function fcSeries(fc, Bk, v) {
  const out = [];
  for (const k of fcModels) {
    if (!fcOn.includes(k) || !fc[k] || !fc[k].rows.length) continue;
    const mp = new Map(fc[k].rows.map(x => [x[0] + '|' + x[1], x]));
    const vals = Bk.map(b => { const x = mp.get(b.d + '|' + b.h); return x && x[FCI[v]] != null ? x[FCI[v]] : null; });
    if (vals.some(x => x != null)) out.push({ k, n: MODEL[k].n, color: MODEL[k].c, vals });
  }
  return out;
}

// ---------- období ----------
// období „Max“: celá doba měření po letech (od prvního dne v databázi)
const PRVNI_DEN = () => (dbIndex && dbIndex.od) || '2014-07-13';
function periodOf(scale, a) {
  let s, e;
  if (scale === 'day') { s = a; e = addDays(a, 1); }
  else if (scale === 'week') { s = addDays(a, -((a.getDay() + 6) % 7)); e = addDays(s, 7); }
  else if (scale === 'month') { s = new Date(a.getFullYear(), a.getMonth(), 1); e = addMonths(s, 1); }
  else if (scale === 'max') { s = parseYmd(PRVNI_DEN()); e = addDays(today(), 1); }
  else { s = new Date(a.getFullYear(), 0, 1); e = new Date(a.getFullYear() + 1, 0, 1); }
  return { s, e, scale };
}
function clampDay(y, m, d) { return new Date(y, m, Math.min(d, new Date(y, m + 1, 0).getDate())); }
function shift(scale, a, n) {
  if (scale === 'day') return addDays(a, n);
  if (scale === 'max') return a;
  if (scale === 'week') return addDays(a, 7 * n);
  if (scale === 'month') { const t = new Date(a.getFullYear(), a.getMonth() + n, 1); return clampDay(t.getFullYear(), t.getMonth(), a.getDate()); }
  return clampDay(a.getFullYear() + n, a.getMonth(), a.getDate());
}
const yearAgo = a => clampDay(a.getFullYear() - 1, a.getMonth(), a.getDate());
function isoWeek(d) {
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const w1 = new Date(t.getFullYear(), 0, 4);
  return 1 + Math.round((dayDiff(w1, t) - 3 + ((w1.getDay() + 6) % 7)) / 7);
}
function periodLabel(p) {
  const s = p.s, e = addDays(p.e, -1), t = today();
  if (p.scale === 'day') {
    const dd = dayDiff(s, t);
    return { t: `${DOWL[s.getDay()]} ${s.getDate()}. ${s.getMonth() + 1}. ${s.getFullYear()}`, s: dd === 0 ? 'dnes' : dd === 1 ? 'včera' : dd === -1 ? 'zítra · předpověď' : dd === -2 ? 'pozítří · předpověď' : '' };
  }
  if (p.scale === 'week') {
    const a = s.getFullYear() !== e.getFullYear() ? `${s.getDate()}. ${s.getMonth() + 1}. ${s.getFullYear()}`
      : s.getMonth() !== e.getMonth() ? `${s.getDate()}. ${s.getMonth() + 1}.` : `${s.getDate()}.`;
    return { t: `${a}–${e.getDate()}. ${e.getMonth() + 1}. ${e.getFullYear()}`, s: `${isoWeek(s)}. týden` };
  }
  if (p.scale === 'max') return { t: `${s.getFullYear()}–${t.getFullYear()}`, s: `celá doba měření, od ${s.getDate()}. ${s.getMonth() + 1}. ${s.getFullYear()}` };
  if (p.scale === 'month') return { t: `${MONL[s.getMonth()]} ${s.getFullYear()}`, s: t >= s && t < p.e ? `zatím do ${t.getDate()}. ${t.getMonth() + 1}.` : '' };
  return { t: String(s.getFullYear()), s: t >= s && t < p.e ? `zatím do ${t.getDate()}. ${t.getMonth() + 1}.` : '' };
}

// ---------- výpočty ----------
function agg(recs, v) {
  const V = VARS[v];
  let hi = null, lo = null, hiAt = null, loAt = null, s = 0, n = 0, sum = null;
  for (const r of recs) {
    const x = r[v]; if (x == null) continue;
    if (V.kind === 'hla') {
      const [h, l, a] = x;
      if (h != null && (hi == null || h > hi)) { hi = h; hiAt = r; }
      if (l != null && (lo == null || l < lo)) { lo = l; loAt = r; }
      if (a != null) { s += a; n++; }
    } else {
      if (hi == null || x > hi) { hi = x; hiAt = r; }
      if (lo == null || x < lo) { lo = x; loAt = r; }
      s += x; n++; sum = (sum || 0) + x;
    }
  }
  return { hi, lo, hiAt, loAt, avg: n ? s / n : null, sum: sum == null ? null : r2(sum) };
}
function buildBuckets(scale, type, p) {
  const B = [], s = p.s;
  if (scale === 'day') for (let h = 0; h < 24; h++) B.push({ k: 'h', d: ymd(s), h });
  else if (scale === 'week' && type === 'line') for (let i = 0; i < 168; i++) B.push({ k: 'h', d: ymd(addDays(s, Math.floor(i / 24))), h: i % 24 });
  else if (scale === 'max') for (let y = s.getFullYear(); y <= addDays(p.e, -1).getFullYear(); y++) B.push({ k: 'y', y: String(y) });
  else if (scale === 'year' && type === 'bar') for (let m = 0; m < 12; m++) B.push({ k: 'm', m: `${s.getFullYear()}-${pad(m + 1)}` });
  else if (scale === 'year') {
    // roční čárový graf po týdnech (pondělí–neděle, první a poslední týden oříznuté na daný rok)
    let d = s;
    while (d < p.e) {
      let e = addDays(d, 7 - ((d.getDay() + 6) % 7)); if (e > p.e) e = p.e;
      B.push({ k: 'w', d: ymd(d), e: ymd(addDays(e, -1)) }); d = e;
    }
  }
  else for (let d = s; d < p.e; d = addDays(d, 1)) B.push({ k: 'd', d: ymd(d) });
  return B;
}
function fillBuckets(B, hourly, daily) {
  const hm = new Map(hourly.map(r => [r.d + '|' + r.h, r]));
  const dm = new Map(daily.map(r => [r.d, r]));
  for (const b of B) {
    if (b.k === 'h') { const r = hm.get(b.d + '|' + b.h); b.recs = r ? [r] : []; }
    else if (b.k === 'd') { const r = dm.get(b.d); b.recs = r ? [r] : []; }
    else if (b.k === 'w') b.recs = daily.filter(r => r.d >= b.d && r.d <= b.e);
    else if (b.k === 'y') b.recs = daily.filter(r => r.d.startsWith(b.y));
    else b.recs = daily.filter(r => r.d.startsWith(b.m));
  }
}
function bucketVals(B, v, mode) {
  const V = VARS[v];
  return B.map(b => {
    const a = agg(b.recs, v);
    const val = V.kind === 'sum' ? a.sum : mode === 'max' ? a.hi : mode === 'min' ? a.lo : a.avg;
    return { val, hi: a.hi, lo: a.lo, avg: a.avg };
  });
}
// položky souhrnu zobrazené veličiny; u dne maximum a minimum z podrobných měření (s přesným časem)
function souhrnPolozky(X) {
  const items = summary(st.v, st.scale, X.h, X.d, X.p);
  const ex = X.ext && X.ext[st.v];
  if (ex && st.scale === 'day') for (const it of items) {
    // podrobná měření se použijí, jen když nejsou zjevně neúplná (extrém musí být aspoň takový jako z hodinových dat)
    if (it.id === 'max' && ex.hi != null && (it.val == null || ex.hi >= it.val - 0.3)) { it.val = ex.hi; it.atText = 'v ' + ex.hiT; it.mi = hm2min(ex.hiT); }
    if (it.id === 'min' && ex.lo != null && (it.val == null || ex.lo <= it.val + 0.3)) { it.val = ex.lo; it.atText = 'v ' + ex.loT; it.mi = hm2min(ex.loT); }
  }
  return items;
}
const hm2min = t => { const m = /(\d+):(\d+)/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };
// skutečné maximum a minimum ze souhrnu jako popisky čárového grafu: [{ v, typ: 'hi'|'lo', x }] (x = minuty u dne a týdne, jinak index sloupce)
function extremyGrafu(o, a) {
  if (!model || model.B || chartType() !== 'line' || st.v === 'rain' || st.scale === 'max') return null;
  const out = [];
  for (const it of souhrnPolozky(model.A)) {
    if ((it.id !== 'max' && it.id !== 'min') || it.val == null) continue;
    const r = it.at; let x = null;
    if (o.fine) {
      const den = o.days ? (r ? dayDiff(o.start, parseYmd(r.d)) : null) : 0;
      const mi = it.mi != null ? it.mi : r && r.h != null ? r.h * 60 + 30 : null;
      if (den != null && mi != null) x = den * 1440 + mi;
    } else if (r && a && a.Bk) {
      x = a.Bk.findIndex(b => b.recs.includes(r));
      if (x < 0) x = a.Bk.findIndex(b => b.recs.some(q => q.d === r.d && (r.h == null || q.h === r.h)));
      if (x < 0) x = null;
    }
    if (x != null) out.push({ v: it.val, typ: it.id === 'max' ? 'hi' : 'lo', x });
  }
  return out.length ? out : null;
}
// popisky extrémů: malé číslo nad maximem a pod minimem, bez značky
function extPopisky(ext, X, Y, W, L, R, T, plotH, dec) {
  if (!ext) return '';
  let s = '';
  for (const e of ext) {
    const px = X(e.x), py = e.typ === 'hi' ? Math.max(T + 8, Y(e.v) - 4) : Math.min(T + plotH - 2, Y(e.v) + 11);
    const an = px < L + 14 ? 'start' : px > W - R - 14 ? 'end' : 'middle';
    s += `<text x="${Math.round(px * 10) / 10}" y="${Math.round(py * 10) / 10}" text-anchor="${an}" font-size="9" fill="#374151" stroke="#fff" stroke-width="3" paint-order="stroke" stroke-linejoin="round">${fmt(e.v, dec)}</text>`;
  }
  return s;
}
function fmtAt(r, scale) {
  if (!r) return '';
  const d = parseYmd(r.d), ds = `${DOW[d.getDay()]} ${d.getDate()}. ${d.getMonth() + 1}.`;
  if (r.h != null && (scale === 'day' || scale === 'week')) return scale === 'day' ? `v ${r.h}:00–${r.h + 1}:00` : `${ds} ${r.h}:00`;
  if (scale === 'max') return `${d.getDate()}. ${d.getMonth() + 1}. ${d.getFullYear()}`;
  return scale === 'year' ? `${d.getDate()}. ${d.getMonth() + 1}.` : ds;
}
function summary(v, scale, hourly, daily, p, cut = Infinity) {
  const V = VARS[v], items = [];
  const fine = (scale === 'day' || scale === 'week') ? hourly : daily;
  if (v === 'rain') {
    const tot = agg(daily, 'rain').sum;
    if (scale === 'max') {
      // jen úplné roky (první rok měření a letošní rok se do ročních úhrnů nepočítají)
      const roky = {}, ry = [...new Set(daily.map(r => r.d.slice(0, 4)))];
      for (const y of ry) { const yr = daily.filter(r => r.d.startsWith(y)); if (!probiha({ k: 'y', y }) && pokrytiDnu(yr, 'rain', y + '-01-01', (+y + 1) + '-01-01').uplne) roky[y] = yr.reduce((t, r) => t + (r.rain || 0), 0); }
      const R = Object.entries(roky), mx = R.reduce((m, x) => !m || x[1] > m[1] ? x : m, null), a = agg(daily, 'rain');
      items.push({ id: 'tot', l: 'Průměrný roční úhrn', val: R.length ? r2(R.reduce((t, x) => t + x[1], 0) / R.length) : null, cls: 'cold', n: R.length ? `z ${R.length} úplných let` : '' },
        { id: 'wet', l: 'Nejvíce za rok', val: mx ? r2(mx[1]) : null, n: mx ? 'rok ' + mx[0] : '' },
        { id: 'mx', l: 'Nejvíce za den', val: a.hi, at: a.hiAt });
    } else if (scale === 'day') {
      const a = agg(hourly, 'rain'), wet = hourly.filter(r => r.rain >= 0.1).length;
      items.push({ id: 'tot', l: 'Úhrn', val: tot, cls: 'cold' },
        { id: 'wet', l: 'Hodin se srážkami', val: hourly.length ? wet : null, dec: 0, u: '', n: hourly.length ? 'z ' + hourly.length : '' },
        { id: 'mx', l: 'Nejvíce za hodinu', val: a.hi, at: a.hiAt });
    } else {
      const a = agg(daily, 'rain'), wet = daily.filter(r => r.rain >= 0.1).length;
      items.push({ id: 'tot', l: 'Úhrn', val: tot, cls: 'cold', n: daily.length ? `za ${daily.length} ${daily.length === 1 ? 'den' : daily.length < 5 ? 'dny' : 'dní'}` : '' },
        { id: 'wet', l: 'Dny se srážkami', val: daily.length ? wet : null, dec: 0, u: '', n: daily.length ? 'z ' + daily.length : '' },
        { id: 'mx', l: 'Nejvíce za den', val: a.hi, at: a.hiAt });
    }
  } else if (v === 'sun') {
    const tot = agg(daily, 'sun').sum;
    if (scale === 'max') {
      // průměrný roční svit jen z úplných let
      const roky = {}, ry = [...new Set(daily.filter(r => r.sun != null).map(r => r.d.slice(0, 4)))];
      for (const y of ry) { const yr = daily.filter(r => r.d.startsWith(y)); if (!probiha({ k: 'y', y }) && pokrytiDnu(yr, 'sun', y + '-01-01', (+y + 1) + '-01-01').uplne) roky[y] = yr.reduce((t, r) => t + (r.sun || 0), 0); }
      const R = Object.entries(roky), mx = R.reduce((m, x) => !m || x[1] > m[1] ? x : m, null), a = agg(daily, 'sun');
      items.push({ id: 'tot', l: 'Průměrný roční svit', val: R.length ? r2(R.reduce((t, x) => t + x[1], 0) / R.length) : null, cls: 'warm', n: R.length ? `z ${R.length} úplných let` : '' },
        { id: 'wet', l: 'Nejvíce za rok', val: mx ? r2(mx[1]) : null, n: mx ? 'rok ' + mx[0] : '' },
        { id: 'mx', l: 'Nejvíce za den', val: a.hi, at: a.hiAt });
    } else if (scale === 'day') {
      items.push({ id: 'tot', l: 'Svit', val: tot, cls: 'warm' });
    } else {
      const a = agg(daily, 'sun'), n = daily.filter(r => r.sun != null).length;
      items.push({ id: 'tot', l: 'Svit celkem', val: tot, cls: 'warm', n: n ? `za ${n} ${n === 1 ? 'den' : n < 5 ? 'dny' : 'dní'}` : '' },
        { id: 'avgd', l: 'Průměr za den', val: n ? r2(tot / n) : null },
        { id: 'mx', l: 'Nejslunečnější den', val: a.hi, at: a.hiAt });
    }
  } else {
    const a = agg(fine, v);
    if (!V.jen || V.jen === 'max') items.push({ id: 'max', l: 'Maximum', val: a.hi, at: a.hiAt, cls: 'warm' });
    if (V.kind === 'hla' && !V.noMin) items.push({ id: 'min', l: 'Minimum', val: a.lo, at: a.loAt, cls: 'cold' });
    // průměr za zobrazené období: u dne podle úplnosti dne, jinak vážený všemi měřeními při pokrytí aspoň 90 % (vítr vždy)
    let avg = a.avg, nu = false;
    if (V.kind === 'hla' && p) {
      if (scale === 'day') { const r = daily[0]; avg = r && r[v] ? r[v][2] : null; nu = !!(r && r.neupl && r.neupl[v] != null); }
      else {
        let e = p.e; const zit = addDays(today(), 1); if (e > zit) e = zit;
        if (isFinite(cut)) { const c = addDays(p.s, Math.ceil(cut / 24)); if (c < e) e = c; }
        const P = pokrytiDnu(daily, v, ymd(p.s), ymd(e)); nu = !P.uplne; avg = P.uplne || v === 'wind' ? P.avg : null;
      }
    }
    if (!V.jen || V.jen === 'avg') items.push({ id: 'avg', l: V.kind === 'max' ? (fine === hourly ? 'Průměr hod. maxim' : 'Průměr denních maxim') : 'Průměr', val: avg, n: nu ? 'neúplná data' : '' });
    if (v === 'temp' && scale !== 'day' && scale !== 'max') {
      const fr = daily.filter(r => r.temp && r.temp[1] != null && r.temp[1] < 0).length;
      items.push({ id: 'frost', l: 'Dny s mrazem', val: daily.length ? fr : null, dec: 0, u: '', n: daily.length ? 'z ' + daily.length : '' });
    }
    // ledový den: maximum pod 0 °C, tropický den: maximum aspoň 30 °C
    if (v === 'temp' && scale !== 'day') {
      const sMax = daily.filter(r => r.temp && r.temp[0] != null), n = sMax.length ? 'z ' + sMax.length : '';
      items.push({ id: 'ice', l: 'Ledové dny', val: sMax.length ? sMax.filter(r => r.temp[0] < 0).length : null, dec: 0, u: '', n },
        { id: 'trop', l: 'Tropické dny', val: sMax.length ? sMax.filter(r => r.temp[0] >= 30).length : null, dec: 0, u: '', n });
    }
  }
  for (const i of items) { if (i.u === undefined) i.u = V.u; if (i.dec === undefined) i.dec = V.dec; }
  // pokrytí měřeními: kolik procent z teoreticky možných pětiminutových měření je k dispozici (u probíhajícího období do teď)
  if (p) {
    let n = 0, oc = 0;
    if (scale === 'day') { const d = ymd(p.s); oc = ocekDen(d); n = pocetZ(daily.find(r => r.d === d), v, oc); }
    else {
      let e = p.e; const zit = addDays(today(), 1); if (e > zit) e = zit;
      if (isFinite(cut)) { const c = addDays(p.s, Math.ceil(cut / 24)); if (c < e) e = c; }
      const P = pokrytiDnu(daily, v, ymd(p.s), ymd(e)); n = P.n; oc = P.oc;
    }
    if (oc) items.push({ id: 'pok', l: 'Datové záznamy', val: Math.floor(Math.min(n / oc, 1) * 1000) / 10, dec: n >= oc ? 0 : 1, u: '%' });
  }
  return items;
}
// u srovnání se porovnává jen stejně dlouhý úsek, pokud jedno z období ještě běží (počítáno v hodinách od začátku)
function elapsedCut(p) {
  const t = today(); if (t < p.s || t >= p.e) return Infinity;
  return dayDiff(p.s, t) * 24 + new Date().getHours() + 1;
}
// první sloupec (bod) grafu, který už leží za srovnávaným úsekem
function cutIndex(Bk, p, cut) {
  if (!isFinite(cut)) return null;
  const i = Bk.findIndex(b => (b.k === 'm' ? dayDiff(p.s, parseYmd(b.m + '-01')) * 24 : b.k === 'w' ? dayDiff(p.s, parseYmd(b.e)) * 24 + 24 : dayDiff(p.s, parseYmd(b.d)) * 24 + (b.k === 'h' ? b.h : 0)) >= cut);
  return i < 0 ? null : i;
}
function cutRecs(X, cut) {
  if (!isFinite(cut)) return X;
  const f = r => dayDiff(X.p.s, parseYmd(r.d)) * 24 + (r.h != null ? r.h : 0) < cut;
  return { p: X.p, h: X.h.filter(f), d: X.d.filter(f) };
}

// ---------- graf ----------
// rozsah osy: zaokrouhlení na celé dílky; když je krajní hodnota blíž k okraji než 8 % rozsahu, přidá se další celý dílek
function nice(mn, mx, zero, cap) {
  if (cap != null) { mx = cap; mn = Math.min(mn, cap - 10); } // pevná horní mez (vlhkost 100 %)
  if (zero) mn = Math.min(0, mn);
  if (mx - mn < 1e-9) { mn -= 1; mx += 1; if (zero && mn < 0) { mx -= mn; mn = 0; } }
  const span = mx - mn, raw = span / 4, mag = 10 ** Math.floor(Math.log10(raw));
  // zkusí několik kroků a vybere nejužší osu, která má u krajních hodnot aspoň 5 % volného místa a 4–9 popisků
  let best = null;
  for (const e of [mag / 10, mag, mag * 10]) for (const q of (e >= 1 ? [1, 2, 5] : [1, 2, 2.5, 5])) { // krok 25, 250… se nepoužívá
    const step = q * e; if (step < raw / 3 || step > raw * 3) continue;
    let lo = Math.floor(mn / step + 1e-9) * step, hi = Math.ceil(mx / step - 1e-9) * step;
    for (let k = 0; k < 3; k++) {
      const pad = (hi - lo) * 0.05;
      if (cap == null && hi - mx < pad) hi += step;
      if (!(zero && lo >= 0) && mn - lo < pad) lo -= step;
    }
    if (cap != null) hi = Math.min(hi, cap);
    const nt = Math.round((hi - lo) / step) + 1;
    if (nt < 4 || nt > 9) continue;
    const r = hi - lo;
    // při stejně široké ose vyhraje krok s počtem popisků nejblíž 6
    if (!best || r < best.r - 1e-9 || (Math.abs(r - best.r) < 1e-9 && Math.abs(nt - 6) < Math.abs(best.nt - 6))) best = { lo, hi, step, r, nt };
  }
  if (!best) { // záloha: původní postup
    const step = [1, 2, 2.5, 5, 10].map(q => q * mag).find(q => q >= raw - 1e-12);
    let lo = Math.floor(mn / step + 1e-9) * step, hi = Math.ceil(mx / step - 1e-9) * step;
    if (hi - mx < span * 0.08) hi += step;
    if (cap != null) hi = Math.min(hi, cap);
    if (!(zero && lo >= 0) && mn - lo < span * 0.08) lo -= step;
    best = { lo, hi, step };
  }
  const { lo, hi, step } = best;
  const ticks = []; for (let t = lo; t <= hi + step / 1000; t += step) ticks.push(Math.round(t / step) * step);
  return { lo, hi, step, ticks };
}
// teplota a rosný bod: osa po 5 °C, od nejbližšího násobku 5 pod minimem do nejbližšího nad maximem (m = rezerva ve °C);
// když by osa neměla aspoň 3 dílky, je po 1 °C
function nice5(mn, mx, m) {
  let step = 5, lo = Math.floor((mn - m) / 5 + 1e-9) * 5, hi = Math.ceil((mx + m) / 5 - 1e-9) * 5;
  if (hi - lo < 15) { step = 1; lo = Math.floor(mn - m + 1e-9); hi = Math.max(lo + 1, Math.ceil(mx + m - 1e-9)); }
  lo += 0; hi += 0; // bez záporné nuly
  const ticks = []; for (let t = lo; t <= hi; t += step) ticks.push(t + 0);
  return { lo, hi, step, ticks };
}
function drawChart(el, o) {
  const W = Math.max(260, Math.floor(el.clientWidth || 340)), H = 230;
  const all = [];
  for (const s of o.series) {
    for (const v of s.vals) if (v != null) all.push(v);
    if (s.band) for (const b of s.band) if (b) { if (b[0] != null) all.push(b[0]); if (b[1] != null) all.push(b[1]); }
  }
  // měřítko osy se počítá ze všech hodnot (max, min i průměr), aby se při přepínání neměnilo
  if (o.fc) for (const f of o.fc) for (const v of f.vals) if (v != null) all.push(v);
  if (o.tail) all.push(o.tail.v);
  const hasData = all.length > 0;
  if (o.extra) for (const v of o.extra) if (v != null) all.push(v);
  if (!hasData) { el.innerHTML = `<div class="empty">${o.emptyMsg || 'Pro toto období nejsou žádná data.'}</div>`; return null; }
  let mn = all[0], mx = all[0]; for (const v of all) { if (v < mn) mn = v; if (v > mx) mx = v; }
  const sc = st.v === 'temp' || st.v === 'dew' ? nice5(mn, mx, o.type === 'bar' ? 0.5 : 0.3) : nice(mn, mx, o.zero, o.cap);
  const tdec = sc.step < 1 ? (sc.step < 0.1 ? 2 : 1) : (sc.step % 1 ? 1 : 0);
  // levý okraj jen tak široký, aby se vešly popisky osy
  const L = Math.max(20, Math.max(...sc.ticks.map(t => fmt(t, tdec).length)) * 5.6 + 6), R = 4, Bm = 22, n = o.n, slot = (W - L - R) / n;
  let lab = null, T = 12, txt = null; const ISZ = (W - 40) / 24 >= 18 ? 19 : 15, IR = o.arrows ? (o.bft ? 29 : 18) : o.icons ? ISZ + 3 : 0; // větší ikony jen na širokém displeji
  if (o.type === 'bar' && o.series.length === 1) {
    txt = o.series[0].vals.map(v => v == null ? '' : fmt(v, o.dec));
    const tw = Math.max(...txt.map(t => t.length)) * 5.6;
    if (slot >= tw + 2) lab = 'h'; else if (slot >= 9.5) lab = 'r';
  }
  T += IR;
  const plotH = H - T - Bm;
  const y = v => T + (sc.hi - v) / (sc.hi - sc.lo) * plotH;
  // u sloupců s popisky se osa nahoře prodlužuje o celé dílky, dokud se nad nejvyšší sloupec nevejde jeho hodnota
  if (lab) for (let k = 0; k < 12; k++) {
    const vals = o.series[0].vals;
    const fits = vals.every((v, i) => v == null || Number(v.toFixed(o.dec)) === 0 || Math.min(y(v), y(sc.lo) - 1) - 3 - (lab === 'h' ? 9 : txt[i].length * 5.4) >= T);
    if (fits) break;
    sc.hi += sc.step;
    if (o.cap == null || sc.hi <= o.cap) sc.ticks.push(Math.round(sc.hi / sc.step) * sc.step);
  }
  const xc = i => L + slot * (i + 0.5);
  const f1 = x => Math.round(x * 10) / 10;
  let s = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.aria || 'Graf')}">`;
  s += `<defs><linearGradient id="gA" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#34E89E"/><stop offset="0.55" stop-color="#3EE6F2"/><stop offset="1" stop-color="#38BDF8"/></linearGradient>`
    + `<linearGradient id="gB" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FDBA74"/><stop offset="1" stop-color="#EA580C"/></linearGradient>`
    + `<linearGradient id="gL" gradientUnits="userSpaceOnUse" x1="0" y1="${T}" x2="0" y2="${H - Bm}"><stop offset="0" stop-color="#14C07C"/><stop offset="0.55" stop-color="#10BCD3"/><stop offset="1" stop-color="#1D8FE0"/></linearGradient>`
    + HATCH_DEFS + FADE_DEFS + (o.tempColor ? tempGrad(y) : '') + '<pattern id="hW" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2" height="5" fill="#fff" fill-opacity="0.6"/></pattern>' + `</defs>`;
  if (o.type === 'bar') for (let i = 0; i < n; i += 2) s += `<rect x="${f1(L + slot * i)}" y="${T}" width="${f1(slot)}" height="${f1(plotH)}" fill="#F5F6F8"/>`;
  s += '<g font-size="10" fill="#4B5563" font-family="inherit">';
  for (const t of sc.ticks) {
    const yy = f1(y(t));
    s += `<line x1="${L}" y1="${yy}" x2="${W - R}" y2="${yy}" stroke="${t === 0 && sc.lo < 0 ? '#9CA3AF' : '#E5E7EB'}" stroke-width="1"/>`;
    s += `<text x="${L - 3}" y="${yy + 3.5}" text-anchor="end">${fmt(t, tdec)}</text>`;
  }
  for (let i = 0; i < n; i++) {
    // mřížka: true = na začátku úseku, číslo = poměrná poloha uvnitř úseku (0 až 1)
    const g = o.xGrid ? o.xGrid(i) : false;
    if (g === true || typeof g === 'number') { const gx = f1(L + slot * (i + (g === true ? 0 : g))); s += `<line x1="${gx}" y1="${T}" x2="${gx}" y2="${T + plotH}" stroke="#E5E7EB" stroke-dasharray="2 3"/>`; }
    const lb = o.xLabel ? o.xLabel(i) : ''; if (lb) { const lx = o.xLabX ? o.xLabX(i) : null; s += `<text x="${f1(lx != null ? L + slot * lx : o.xEdge ? L + slot * i : xc(i))}" y="${H - 6}" text-anchor="middle" font-size="11">${esc(lb)}</text>`; }
  }
  s += '</g>';
  if (o.icons && n === 24) o.icons.forEach((c, h) => { s += iconSvg(c, L + slot * (h + 0.5) - ISZ / 2, T - IR + 1, ISZ); });
  if (o.arrows && n === 24) o.arrows.forEach((a, h) => { s += arrowSvg(a, L + slot * (h + 0.5), T - IR + 8.5) + (o.bft ? bftSvg(a, L + slot * (h + 0.5), T - IR + 26) : ''); });
  const base = y(sc.lo);
  if (o.type === 'bar') {
    const two = o.series.length > 1, w = Math.max(1, slot * (two ? 0.4 : 0.78));
    o.series.forEach((se, k) => {
      se.vals.forEach((v, i) => {
        if (v == null) return;
        const top = Math.min(y(v), base - 1);
        const x = two ? (k === 0 ? xc(i) - w - 0.5 : xc(i) + 0.5) : xc(i) - w / 2;
        const ww = !two && o.partial && o.partial.i === i ? Math.max(1, w * o.partial.frac) : w;
        const op = se.opr && se.opr[i] && st.scale !== 'year' && st.scale !== 'max'; // měsíce a roky se nešrafují
        // neúplná data: jen obrys sloupce
        if (se.neupl && se.neupl[i]) s += `<rect x="${f1(x + 0.6)}" y="${f1(top + 0.6)}" width="${f1(Math.max(0.5, ww - 1.2))}" height="${f1(Math.max(0.5, base - top - 1.2))}" rx="${Math.min(2, w / 3)}" fill="none" stroke="${k === 0 ? 'url(#gL)' : '#C2410C'}" stroke-width="1.2"/>`;
        // barvy jako v grafu rozpětí: přechod podle výšky na ose, opravené / doplněné hodnoty bílým šrafováním
        else if (k === 0) s += `<rect x="${f1(x)}" y="${f1(top)}" width="${f1(ww)}" height="${f1(base - top)}" rx="${Math.min(2, w / 3)}" fill="url(#gL)"/>` + (op ? `<rect x="${f1(x)}" y="${f1(top)}" width="${f1(ww)}" height="${f1(base - top)}" rx="${Math.min(2, w / 3)}" fill="url(#hW)"/>` : '');
        else s += `<rect x="${f1(x)}" y="${f1(top)}" width="${f1(ww)}" height="${f1(base - top)}" rx="${Math.min(2, w / 3)}" fill="url(#${op ? 'h' : 'g'}B)"/>`;
      });
    });
    // neúplný sloupec, jehož obrys není poznat (chybí nebo je nižší než 3 px): kroužek nad sloupcem (nad popiskem)
    const s0 = o.series[0], barvaY = yy => barvaGL((yy - T) / (H - Bm - T));
    if (s0.neupl) s0.neupl.forEach((nu, i) => {
      if (!nu) return; const v = s0.vals[i]; if (v == null) return; // chybějící sloupec (průměr z neúplných dat) se neznačí
      const top = Math.min(y(v), base - 1);
      if (base - top >= 3) return;
      const nad = lab && v != null && Number(v.toFixed(o.dec)) !== 0 ? (lab === 'h' ? 14 : txt[i].length * 5.6 + 8) : 6;
      s += `<circle cx="${f1(two ? xc(i) - w / 2 - 0.5 : xc(i))}" cy="${f1(top - nad)}" r="2.5" fill="#fff" stroke="${barvaY(top)}" stroke-width="1.4"/>`; // barva sloupce
    });
    if (lab) {
      s += '<g font-size="9" font-weight="600" fill="#1F2937" font-family="inherit">';
      o.series[0].vals.forEach((v, i) => {
        if (v == null || Number(v.toFixed(o.dec)) === 0) return; const top = f1(Math.min(y(v), base - 1) - 3);
        const lx = o.partial && o.partial.i === i ? xc(i) - slot * 0.39 + slot * 0.39 * o.partial.frac : xc(i);
        s += lab === 'h' ? `<text x="${f1(lx)}" y="${top}" text-anchor="middle">${txt[i]}</text>`
          : `<text transform="translate(${f1(lx + 3)},${top}) rotate(-90)">${txt[i]}</text>`;
      });
      s += '</g>';
    }
  } else {
    if (o.now != null) {
      const xn = f1(L + slot * o.now);
      s += `<line x1="${xn}" y1="${T}" x2="${xn}" y2="${T + plotH}" stroke="#111827" stroke-width="1" stroke-dasharray="3 3" stroke-opacity="0.45"/>`;
    }
    if (o.fc) for (const f of o.fc) {
      let d = '', run = 0;
      f.vals.forEach((v, i) => { if (v == null) { run = 0; return; } d += (run ? 'L' : 'M') + f1(xc(i)) + ' ' + f1(y(v)); run++; });
      if (d) s += `<path d="${d}" fill="none" stroke="${f.color}" stroke-opacity="0.9" stroke-width="1.5" stroke-dasharray="4 3" stroke-linejoin="round"/>`;
    }
    // druhé období se kreslí jako první, aby bylo v pozadí
    o.series.map((se, k) => [se, k]).reverse().forEach(([se, k]) => {
      const col = k === 0 ? (o.tempColor ? 'url(#gT)' : 'url(#gL)') : '#C2410C';
      if (se.band) {
        let seg = [];
        const flush = () => {
          if (seg.length > 1) s += `<polygon fill="${o.tempColor ? '#94A3B8' : 'url(#gA)'}" fill-opacity="${o.tempColor ? 0.2 : 0.22}" points="${seg.map(([x, h]) => f1(x) + ',' + f1(y(h))).join(' ')} ${seg.slice().reverse().map(([x, , l]) => f1(x) + ',' + f1(y(l))).join(' ')}"/>`;
          seg = [];
        };
        let lastB = -1; se.band.forEach((b, i) => { if (b && b[0] != null && b[1] != null) lastB = i; });
        se.band.forEach((b, i) => {
          if (b && b[0] != null && b[1] != null) {
            seg.push([xc(i), b[0], b[1]]);
            // podkres se zúží k aktuálnímu měření
            if (k === 0 && i === lastB && o.tail && o.tail.x > i + 0.5) seg.push([L + slot * o.tail.x, o.tail.v, o.tail.v]);
          } else flush();
        }); flush();
      }
      let d = '', run = 0, lastI = -1, dOpr = '', dAll = '', prevOp = false;
      se.vals.forEach((v, i) => {
        if (v == null) { if (run === 1) s += `<circle cx="${f1(xc(lastI))}" cy="${f1(y(se.vals[lastI]))}" r="2.2" fill="${col}"/>`; run = 0; prevOp = false; return; }
        // úsek k opravené nebo doplněné hodnotě se kreslí čárkovaně (zvlášť, plná čára ho vynechá)
        const op = se.opr && (se.opr[i] || (run && se.opr[lastI]));
        dAll += (run ? 'L' : 'M') + f1(xc(i)) + ' ' + f1(y(v));
        // čárkovaná část je jedna souvislá čára, aby se vzor čárek u krátkých úseků neopakoval od začátku
        if (run && op) { dOpr += (prevOp ? '' : 'M' + f1(xc(lastI)) + ' ' + f1(y(se.vals[lastI]))) + 'L' + f1(xc(i)) + ' ' + f1(y(v)); d += 'M' + f1(xc(i)) + ' ' + f1(y(v)); }
        else d += (run ? 'L' : 'M') + f1(xc(i)) + ' ' + f1(y(v));
        prevOp = !!(run && op);
        if (!run && se.opr && se.opr[i]) dOpr += 'M' + f1(xc(i) - 0.1) + ' ' + f1(y(v)) + 'L' + f1(xc(i) + 0.1) + ' ' + f1(y(v));
        run++; lastI = i;
      });
      if (run === 1) s += `<circle cx="${f1(xc(lastI))}" cy="${f1(y(se.vals[lastI]))}" r="2.2" fill="${col}"/>`;
      // dokreslení k aktuálnímu měření (probíhající hodina ještě nemá hodinový záznam)
      if (k === 0 && o.tail && lastI >= 0 && o.tail.x > lastI + 0.5) { const tp = f1(L + slot * o.tail.x) + ' ' + f1(y(o.tail.v)); d += (d ? 'L' : 'M') + tp; dAll += (dAll ? 'L' : 'M') + tp; }
      // plocha pod čarou slábnoucí k ose (týdenní graf)
      if (k === 0 && o.area && dAll) {
        const base = f1(y(sc.lo));
        for (const part of dAll.split('M').filter(Boolean)) {
          const pts = part.split('L'); if (pts.length < 2) continue;
          const x0 = pts[0].split(' ')[0], x1 = pts[pts.length - 1].split(' ')[0];
          s += `<path d="M${part}L${x1} ${base}L${x0} ${base}Z" ${o.tempColor ? 'fill="url(#gT)" mask="url(#mF)"' : 'fill="url(#gF)"'} stroke="none"/>`;
        }
      }
      const sw = o.thin ? 1.3 : n > 100 ? 1.8 : 2.4;
      if (d) s += `<path d="${d}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round"${k ? ' stroke-opacity="0.85"' : ''}/>`;
      if (dOpr) s += `<path d="${dOpr}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-dasharray="${OPR_DASH}" stroke-linecap="butt"${k ? ' stroke-opacity="0.85"' : ''}/>`;
    });
  }
  // část za srovnávaným úsekem (souhrn ji nezapočítává) je ztlumená
  { const DX = o.dimFrom != null && o.dimFrom < n ? L + slot * o.dimFrom : null; if (DX != null) s += `<rect x="${f1(DX)}" y="${T}" width="${f1(W - R - DX)}" height="${f1(plotH)}" fill="#fff" fill-opacity="0.72"/><line x1="${f1(DX)}" y1="${T}" x2="${f1(DX)}" y2="${T + plotH}" stroke="#6B7280" stroke-width="1" stroke-dasharray="3 3"/>`; }
  if (o.sel != null && o.sel < n) {
    s += `<line x1="${f1(xc(o.sel))}" y1="${T}" x2="${f1(xc(o.sel))}" y2="${T + plotH}" stroke="#111827" stroke-width="1" stroke-opacity="0.5"/>`;
    if (o.type === 'line' && o.fc) for (const f of o.fc) { const v = f.vals[o.sel]; if (v != null) s += `<circle cx="${f1(xc(o.sel))}" cy="${f1(y(v))}" r="3" fill="#fff" stroke="${f.color}" stroke-width="1.5"/>`; }
    if (o.type === 'line') o.series.forEach((se, k) => { const v = se.vals[o.sel]; if (v != null) s += `<circle cx="${f1(xc(o.sel))}" cy="${f1(y(v))}" r="4" fill="#fff" stroke="${k ? '#C2410C' : '#10A9C4'}" stroke-width="2"/>`; });
  }
  s += extPopisky(o.ext, xc, y, W, L, R, T, plotH, o.dec);
  s += '</svg>';
  el.innerHTML = s;
  return { L, slot, n };
}
// graf rozpětí teploty: sloupec od minima do maxima v barvách teplotní stupnice (barva podle výšky na ose),
// čára průměrů s body, nad sloupcem maximum a pod ním minimum; neúplná data jen obrysem a bez průměru,
// opravené nebo doplněné hodnoty šrafované
const RANGE_VARS = { temp: 'Rozpětí teplot', dew: 'Rozpětí rosného bodu', hum: 'Rozpětí vlhkosti', press: 'Rozpětí tlaku' };
function drawRange(el, a) {
  const n = a.Bk.length, V = a.vals.map(x => x || {}), all = [];
  V.forEach(x => { for (const k of ['hi', 'lo', 'avg']) if (x[k] != null) all.push(x[k]); });
  if (!all.length) { el.innerHTML = ''; return null; }
  const VERT = st.scale === 'month' && st.v === 'temp';
  const W = Math.max(260, Math.floor(el.clientWidth || 340)), H = 250, R = 4, Bm = 22, T = 14, VV = VARS[st.v], tep = st.v === 'temp' || st.v === 'dew';
  // rezerva na popisky nad nejvyšším a pod nejnižším sloupcem
  // měsíční graf teploty: vodorovné popisky maxima a minima u každého sloupce, zaokrouhlené na celá čísla
  // teplota a rosný bod: osa po 5 °C, rezerva jen na popisky (asi 13 px nad a pod sloupci)
  const mn0 = Math.min(...all), mx0 = Math.max(...all), pad = (mx0 - mn0) * 0.1 + 0.5;
  const sc = tep ? nice5(mn0, mx0, (mx0 - mn0) * 13 / (H - T - Bm - 26) + 0.3)
    : nice(mn0 - pad, VV.cap != null ? Math.min(VV.cap, mx0 + pad) : mx0 + pad, false, VV.cap);
  const tdec = sc.step < 1 ? 1 : 0;
  const L = Math.max(20, Math.max(...sc.ticks.map(t => fmt(t, tdec).length)) * 5.6 + 6), slot = (W - L - R) / n, plotH = H - T - Bm;
  const y = v => T + (sc.hi - v) / (sc.hi - sc.lo) * plotH, xc = i => L + slot * (i + 0.5), f1 = x => Math.round(x * 10) / 10;
  const ax = xAxis(st.scale, 'bar', a.Bk), w = Math.max(2, slot * 0.62);
  // popisky: s desetinou, jen když se vejdou; když se nevejdou ani celá čísla, popisky se vynechají
  const fs = slot >= 14 ? 9 : 8, cis = (x, d) => x.toFixed(d).replace('.', ',').replace('-', '−'), sir = (x, d) => cis(x, d).length * fs * 0.56;
  let dec = Math.min(VV.dec, slot >= 22 ? 1 : 0);
  const nejsir = d => Math.max(0, ...V.flatMap(x => [x.hi, x.lo]).filter(x => x != null).map(x => sir(x, d)));
  while (dec > 0 && nejsir(dec) > slot * 0.98) dec--;
  const popisky = nejsir(dec) <= slot * 1.02;
  let s = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc('Rozpětí: ' + VV.n + ', ' + periodLabel(model.A.p).t)}">`;
  s += '<defs>' + (tep ? tempGrad(y, 'gTR') : `<linearGradient id="gTR" gradientUnits="userSpaceOnUse" x1="0" y1="${T}" x2="0" y2="${T + plotH}"><stop offset="0" stop-color="#14C07C"/><stop offset="0.55" stop-color="#10BCD3"/><stop offset="1" stop-color="#1D8FE0"/></linearGradient>`) + '<pattern id="hR" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2" height="5" fill="#fff" fill-opacity="0.6"/></pattern></defs>';
  s += '<g font-size="10" fill="#4B5563" font-family="inherit">';
  for (const t of sc.ticks) {
    const yy = f1(y(t));
    s += `<line x1="${L}" y1="${yy}" x2="${W - R}" y2="${yy}" stroke="${t === 0 && sc.lo < 0 ? '#9CA3AF' : '#E5E7EB'}" stroke-width="1"/>`;
    s += `<text x="${L - 3}" y="${yy + 3.5}" text-anchor="end">${fmt(t, tdec)}</text>`;
  }
  for (let i = 0; i < n; i++) {
    const g = ax.grid ? ax.grid(i) : false;
    if (g === true || typeof g === 'number') { const gx = f1(L + slot * (i + (g === true ? 0 : g))); s += `<line x1="${gx}" y1="${T}" x2="${gx}" y2="${T + plotH}" stroke="#E5E7EB" stroke-dasharray="2 3"/>`; }
    const lb = ax.lab ? ax.lab(i) : ''; if (lb) { const lx = ax.labX ? ax.labX(i) : null; s += `<text x="${f1(lx != null ? L + slot * lx : ax.edge ? L + slot * i : xc(i))}" y="${H - 6}" text-anchor="middle" font-size="11">${esc(lb)}</text>`; }
  }
  s += '</g>';
  // sloupce rozpětí
  V.forEach((x, i) => {
    if (x.hi == null || x.lo == null) return;
    const top = y(x.hi), bot = Math.max(y(x.lo), top + 1.5), xx = xc(i) - w / 2, rx = Math.min(2, w / 3);
    if (a.neupl && a.neupl[i]) s += `<rect x="${f1(xx + 0.6)}" y="${f1(top + 0.6)}" width="${f1(Math.max(0.5, w - 1.2))}" height="${f1(Math.max(0.5, bot - top - 1.2))}" rx="${rx}" fill="none" stroke="url(#gTR)" stroke-width="1.4"/>`;
    else {
      s += `<rect x="${f1(xx)}" y="${f1(top)}" width="${f1(w)}" height="${f1(bot - top)}" rx="${rx}" fill="url(#gTR)"/>`;
      if (a.opr && a.opr[i] && a.Bk[i].k !== 'm' && a.Bk[i].k !== 'y') s += `<rect x="${f1(xx)}" y="${f1(top)}" width="${f1(w)}" height="${f1(bot - top)}" rx="${rx}" fill="url(#hR)"/>`; // měsíce v ročním grafu se nešrafují
    }
  });
  // průměr (přerušený, kde chybí): tmavá čára s malými plnými tečkami; u dne a měsíce (hustší sloupce) tenčí
  const slaba = st.scale === 'day' || st.scale === 'month';
  const lw = slaba ? 1.1 : 1.6, op = 1, rr = slaba ? 1.5 : 2;
  let seg = [];
  const kresli = () => { if (seg.length > 1) s += `<polyline points="${seg.map(p => p.join(',')).join(' ')}" fill="none" stroke="#334155" stroke-width="${lw}" stroke-opacity="${op}" stroke-linejoin="round"/>`; seg = []; };
  V.forEach((x, i) => { if (x.avg == null) { kresli(); return; } seg.push([f1(xc(i)), f1(y(x.avg))]); });
  kresli();
  V.forEach((x, i) => { if (x.avg != null) s += `<circle cx="${f1(xc(i))}" cy="${f1(y(x.avg))}" r="${rr}" fill="#334155"/>`; });
  // popisky maxim a minim
  s += `<g font-size="${fs}" fill="#374151" font-family="inherit" text-anchor="middle">`;
  // u dne a měsíce (hustě vedle sebe) jen nejvyšší maximum a nejnižší minimum období
  const jenKraj = (st.scale === 'day' || st.scale === 'month') && !VERT;
  let iMax = -1, iMin = -1;
  V.forEach((x, i) => { if (x.hi != null && (iMax < 0 || x.hi > V[iMax].hi)) iMax = i; if (x.lo != null && (iMin < 0 || x.lo < V[iMin].lo)) iMin = i; });
  if (jenKraj) { dec = Math.min(VV.dec, 1); }
  if (VERT) { const cel = x => cis(Math.sign(x) * Math.round(Math.abs(x)) || 0, 0); V.forEach((x, i) => {
    if (x.hi != null) s += `<text x="${f1(xc(i))}" y="${f1(y(x.hi) - 3)}">${cel(x.hi)}</text>`;
    if (x.lo != null) s += `<text x="${f1(xc(i))}" y="${f1(Math.max(y(x.lo), y(x.hi) + 1.5) + fs + 1)}">${cel(x.lo)}</text>`;
  }); }
  else if (popisky || jenKraj) V.forEach((x, i) => {
    if (jenKraj) {
      if (i === iMax) s += `<text x="${f1(Math.min(W - R - 12, Math.max(L + 12, xc(i))))}" y="${f1(y(x.hi) - 3)}" font-weight="600">${cis(x.hi, dec)}</text>`;
      if (i === iMin) s += `<text x="${f1(Math.min(W - R - 12, Math.max(L + 12, xc(i))))}" y="${f1(Math.max(y(x.lo), y(x.hi) + 1.5) + fs + 1)}" font-weight="600">${cis(x.lo, dec)}</text>`;
      return;
    }
    if (x.hi != null) s += `<text x="${f1(xc(i))}" y="${f1(y(x.hi) - 3)}">${cis(x.hi, dec)}</text>`;
    if (x.lo != null) s += `<text x="${f1(xc(i))}" y="${f1(Math.max(y(x.lo), y(x.hi) + 1.5) + fs + 1)}">${cis(x.lo, dec)}</text>`;
  });
  s += '</g>';
  // neúplný sloupec, jehož obrys není poznat (nižší než 3 px): kroužek nad sloupcem, případně nad popiskem maxima
  if (a.neupl) a.neupl.forEach((nu, i) => {
    const x = V[i]; if (!nu || x.hi == null || x.lo == null) return;
    const top = y(x.hi), bot = Math.max(y(x.lo), top + 1.5); if (bot - top >= 3) return;
    const popsan = jenKraj ? i === iMax : popisky;
    s += `<circle cx="${f1(xc(i))}" cy="${f1(top - (VERT || popsan ? fs + 7 : 6))}" r="2.5" fill="#fff" stroke="${tep ? tempBarva(x.hi) : barvaGL((top - T) / plotH)}" stroke-width="1.4"/>`; // barva sloupce
  });
  if (st.sel != null && st.sel < n) s += `<line x1="${f1(xc(st.sel))}" y1="${T}" x2="${f1(xc(st.sel))}" y2="${T + plotH}" stroke="#111827" stroke-width="1" stroke-opacity="0.5"/>`;
  s += '</svg>';
  el.innerHTML = s;
  return { L, slot, n };
}
function drawRange2() {
  const el = $('chart2'); if (!el || !current) return;
  if (chartType() === 'bar' && RANGE_VARS[st.v] && !current.b && !current.geo?.fine) current.geo2 = drawRange(el, current.a) || null;
  else { el.innerHTML = ''; current.geo2 = null; }
}
// vyhlazení čáry monotónní kubickou křivkou (nepřekmitává přes naměřené hodnoty)
function monoPath(P) {
  const f1 = x => Math.round(x * 10) / 10, n = P.length;
  if (!n) return '';
  let d = `M${f1(P[0][0])} ${f1(P[0][1])}`;
  if (n === 1) return d + `L${f1(P[0][0] + 0.1)} ${f1(P[0][1])}`;
  const dx = [], m = [], t = new Array(n);
  for (let i = 0; i < n - 1; i++) { dx[i] = P[i + 1][0] - P[i][0] || 1e-6; m[i] = (P[i + 1][1] - P[i][1]) / dx[i]; }
  t[0] = m[0]; t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i], h = a * a + b * b;
    if (h > 9) { const k = 3 / Math.sqrt(h); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
  }
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${f1(P[i][0] + h)} ${f1(P[i][1] + t[i] * h)} ${f1(P[i + 1][0] - h)} ${f1(P[i + 1][1] - t[i + 1] * h)} ${f1(P[i + 1][0])} ${f1(P[i + 1][1])}`;
  }
  return d;
}
// rozdělení na souvislé úseky (mezera v měření delší než 30 minut čáru přeruší, stejně jako se od 30 minut doplňují data)
function segments(pts, gap = 30) {
  const out = []; let cur = [];
  // poslední aktuální měření se ke křivce připojí vždy, i po delší mezeře
  pts.forEach((p, i) => { if (cur.length && p[0] - cur[cur.length - 1][0] > gap && !(pts.live && i === pts.length - 1)) { out.push(cur); cur = []; } cur.push(p); });
  if (cur.length) out.push(cur);
  return out;
}
// vyhlazení dat z meteoserveru v denním grafu: okno od t − pred do t + po minut, průměr nebo (max) nejvyšší hodnota
function klouz(pts, pred, po, max = false) {
  const out = []; let a = 0, b = 0, sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const t = pts[i][0];
    while (b < pts.length && pts[b][0] <= t + po) sum += pts[b++][1];
    while (pts[a][0] < t - pred) sum -= pts[a++][1];
    let v;
    if (max) { v = -Infinity; for (let j = a; j < b; j++) if (pts[j][1] > v) v = pts[j][1]; }
    else v = Math.round(sum / (b - a) * 100) / 100;
    out.push(pts[i][2] ? [t, v, 1] : [t, v]);
  }
  return out;
}
// teplota, rosný bod a tlak: 10 minut kolem bodu; vítr průměr a nárazy maximum za posledních 10 minut (jako na dlaždici)
const KLOUZ_PC = { temp: [5, 5], dew: [5, 5], press: [5, 5], wind: [10, 0], gust: [10, 0, true] };
// vyhlazení klouzavým průměrem přes 1 hodinu (±30 minut kolem bodu), u nárazů (max) nejvyšší hodnotou v tomto okně; příznak úpravy a živé měření zůstávají
function vyhlad(pts, pul = 30, max = false) {
  const out = []; let a = 0, b = 0, sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const t = pts[i][0];
    while (b < pts.length && pts[b][0] <= t + pul) sum += pts[b++][1];
    while (pts[a][0] < t - pul) sum -= pts[a++][1];
    let v;
    if (max) { v = -Infinity; for (let j = a; j < b; j++) if (pts[j][1] > v) v = pts[j][1]; }
    else v = Math.round(sum / (b - a) * 100) / 100;
    out.push(pts[i][2] ? [t, v, 1] : [t, v]);
  }
  if (pts.live) out.live = true;
  return out;
}
function nearestPt(pts, min, maxDist = 15) {
  if (!pts || !pts.length) return null;
  let best = null, bd = Infinity;
  for (const p of pts) { const d = Math.abs(p[0] - min); if (d < bd) { bd = d; best = p; } }
  return bd <= maxDist ? best : null;
}
// barevná stupnice teploty: pořadí barev podle Windy, sytost a jas jako ostatní grafy (pevná, nezávislá na rozsahu osy)
const TEMP_SCALE = [[-20, '#8B5CF6'], [-15, '#38C6E0'], [-10, '#22B8C9'], [-5, '#1AA3B8'], [0, '#1D8FE0'], [5, '#14C07C'], [10, '#7CC21A'], [15, '#C2C412'], [20, '#F2C200'], [25, '#F7931E'], [30, '#F0521D'], [35, '#D9341A'], [40, '#A8211A']];
// barva přechodu v daném místě: stupnice [[poloha, '#rrggbb'], …] seřazená podle polohy
function barvaStupnice(st0, x) {
  const S = st0.slice().sort((a, b) => a[0] - b[0]); if (x <= S[0][0]) return S[0][1]; if (x >= S[S.length - 1][0]) return S[S.length - 1][1];
  for (let i = 1; i < S.length; i++) if (x <= S[i][0]) {
    const [a, ca] = S[i - 1], [b, cb] = S[i], k = (x - a) / (b - a), h = c => [1, 3, 5].map(j => parseInt(c.slice(j, j + 2), 16));
    const A = h(ca), B = h(cb); return '#' + A.map((v, j) => Math.round(v + (B[j] - v) * k).toString(16).padStart(2, '0')).join('');
  }
}
const barvaGL = f => barvaStupnice([[0, '#14C07C'], [0.55, '#10BCD3'], [1, '#1D8FE0']], f); // přechod sloupců (0 = nahoře grafu)
const tempBarva = t => barvaStupnice(TEMP_SCALE, t);
function tempGrad(y, id = 'gT') {
  const y1 = y(40), y2 = y(-20);
  return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="${y1}" x2="0" y2="${y2}">` + TEMP_SCALE.slice().reverse().map(([t, c]) => `<stop offset="${((y(t) - y1) / (y2 - y1)).toFixed(4)}" stop-color="${c}"/>`).join('') + '</linearGradient>';
}
// plocha pod čarou slábnoucí k ose (obecná barva a maska pro barvu teploty)
const FADE_DEFS = `<linearGradient id="gF" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#14C07C" stop-opacity="0.5"/><stop offset="0.5" stop-color="#10BCD3" stop-opacity="0.22"/><stop offset="1" stop-color="#1D8FE0" stop-opacity="0.02"/></linearGradient>`
  + `<linearGradient id="gMf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.6"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.28"/><stop offset="1" stop-color="#fff" stop-opacity="0.03"/></linearGradient><mask id="mF" maskContentUnits="objectBoundingBox"><rect width="1" height="1" fill="url(#gMf)"/></mask>`;
const hhmm = mi => `${Math.floor(mi / 60)}:${pad(Math.round(mi % 60))}`;
// označení opravených a doplněných hodnot: čárkovaná čára, šrafovaný sloupec
const OPR_DASH = '5 4';
const HATCH_DEFS = `<pattern id="hA" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="#A5ECF0"/><rect width="2" height="5" fill="#0E9FB8"/></pattern>`
  + `<pattern id="hB" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="#FED7AA"/><rect width="2" height="5" fill="#EA580C"/></pattern>`;
// rozdělení souvislého úseku na části s opravenými a neopravenými body (sousední části sdílejí krajní bod); null, když nic opravené není
function runsOpr(sg) {
  if (!sg.some(p => p[2])) return null;
  const out = []; let cur = null;
  sg.forEach((p, i) => {
    const op = !!p[2] || (i > 0 && !!sg[i - 1][2]);
    if (!cur || cur.opr !== op) { cur = { opr: op, pts: i > 0 ? [sg[i - 1]] : [] }; out.push(cur); }
    cur.pts.push(p);
  });
  return out.filter(r => r.pts.length > 1 || out.length === 1);
}
function drawFine(el, o) {
  const W = Math.max(260, Math.floor(el.clientWidth || 340)), H = 230, R = 4, Bm = 22; let T = 10;
  const all = [];
  for (const s2 of [o.a, o.b]) if (s2) for (const p of s2) all.push(p[1]);
  for (const f of o.fc || []) for (const p of f.pts) all.push(p[1]);
  if (!all.length) { el.innerHTML = `<div class="empty">${o.emptyMsg || 'Pro tento den nejsou žádná data.'}</div>`; return null; }
  let mn = all[0], mx = all[0]; for (const v of all) { if (v < mn) mn = v; if (v > mx) mx = v; }
  const ISZ = (W - 40) / 24 >= 18 ? 19 : 15, IR = o.arrows ? (o.bft ? 29 : 18) : o.icons ? ISZ + 3 : 0; T += IR; // větší ikony jen na širokém displeji
  const sc = st.v === 'temp' || st.v === 'dew' ? nice5(mn, mx, 0.3) : nice(mn, mx, o.zero, o.cap), plotH = H - T - Bm;
  const tdec = sc.step < 1 ? (sc.step < 0.1 ? 2 : 1) : (sc.step % 1 ? 1 : 0);
  const DNY = o.days || 1, NH = 24 * DNY; // týden: 7 dní za sebou, minuty od začátku týdne
  const L = Math.max(20, Math.max(...sc.ticks.map(t => fmt(t, tdec).length)) * 5.6 + 6), slot = (W - L - R) / NH;
  const x = mi => L + slot * mi / 60, y = v => T + (sc.hi - v) / (sc.hi - sc.lo) * plotH, f1 = v => Math.round(v * 10) / 10;
  const px = pts => pts.map(p => [x(p[0]), y(p[1])]);
  let s = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.aria || 'Graf')}">`;
  s += `<defs><linearGradient id="gA" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#34E89E"/><stop offset="0.55" stop-color="#3EE6F2"/><stop offset="1" stop-color="#38BDF8"/></linearGradient>`
    + `<linearGradient id="gL" gradientUnits="userSpaceOnUse" x1="0" y1="${T}" x2="0" y2="${H - Bm}"><stop offset="0" stop-color="#14C07C"/><stop offset="0.55" stop-color="#10BCD3"/><stop offset="1" stop-color="#1D8FE0"/></linearGradient>`
    + `<linearGradient id="gW" gradientUnits="userSpaceOnUse" x1="0" y1="${T}" x2="0" y2="${H - Bm}"><stop offset="0" stop-color="#34E89E"/><stop offset="0.55" stop-color="#3EE6F2"/><stop offset="1" stop-color="#38BDF8"/></linearGradient>`
    + FADE_DEFS
    + tempGrad(y)
    + `</defs>`;
  s += '<g font-size="10" fill="#4B5563" font-family="inherit">';
  for (const t of sc.ticks) {
    const yy = f1(y(t));
    s += `<line x1="${L}" y1="${yy}" x2="${W - R}" y2="${yy}" stroke="${t === 0 && sc.lo < 0 ? '#9CA3AF' : '#E5E7EB'}" stroke-width="1"/><text x="${L - 3}" y="${yy + 3.5}" text-anchor="end">${fmt(t, tdec)}</text>`;
  }
  if (DNY > 1) for (let d = 0; d < DNY; d++) {
    if (d > 0) s += `<line x1="${f1(x(d * 1440))}" y1="${T}" x2="${f1(x(d * 1440))}" y2="${T + plotH}" stroke="#E5E7EB" stroke-dasharray="2 3"/>`;
    s += `<text x="${f1(x(d * 1440 + 720))}" y="${H - 6}" text-anchor="middle" font-size="11">${esc((o.dayLabels || [])[d] || '')}</text>`;
  }
  else for (let h = 0; h < 24; h++) {
    if (h % 6 === 0 && h > 0) s += `<line x1="${f1(x(h * 60))}" y1="${T}" x2="${f1(x(h * 60))}" y2="${T + plotH}" stroke="#E5E7EB" stroke-dasharray="2 3"/>`;
    if (h % 3 === 0) s += `<text x="${f1(x(h * 60))}" y="${H - 6}" text-anchor="middle" font-size="11">${h}h</text>`;
  }
  s += '</g>';
  if (o.icons) o.icons.forEach((c, h) => { s += iconSvg(c, L + slot * (h + 0.5) - ISZ / 2, T - IR + 1, ISZ); });
  if (o.arrows) o.arrows.forEach((a, h) => { s += arrowSvg(a, L + slot * (h + 0.5), T - IR + 8.5) + (o.bft ? bftSvg(a, L + slot * (h + 0.5), T - IR + 26) : ''); });
  if (o.now != null) s += `<line x1="${f1(x(o.now))}" y1="${T}" x2="${f1(x(o.now))}" y2="${T + plotH}" stroke="#111827" stroke-width="1" stroke-dasharray="3 3" stroke-opacity="0.45"/>`;
  for (const f of o.fc || []) s += `<path d="${monoPath(px(f.pts))}" fill="none" stroke="${f.color}" stroke-opacity="0.9" stroke-width="1.5" stroke-dasharray="4 3"/>`;
  if (o.b) for (const sg of segments(o.b)) for (const r of runsOpr(sg) || [{ pts: sg }]) s += `<path d="${monoPath(px(r.pts))}" fill="none" stroke="#C2410C" stroke-opacity="0.85" stroke-width="2" stroke-linejoin="round"${r.opr ? ` stroke-dasharray="${OPR_DASH}" stroke-linecap="butt"` : ' stroke-linecap="round"'}/>`;
  if (o.a) for (const sg of segments(o.a)) {
    const d = monoPath(px(sg)), oprRuns = runsOpr(sg);
    // podkres od čáry dolů k ose
    const base = f1(y(sc.lo)), x0 = f1(x(sg[0][0])), x1 = f1(x(sg[sg.length - 1][0]));
    const TT = st.v === 'temp'; // plocha slábne směrem k ose, u teploty barva podle hodnoty
    const fill = TT ? 'fill="url(#gT)" mask="url(#mF)"' : 'fill="url(#gF)"';
    s += `<path d="${d}L${x1} ${base}L${x0} ${base}Z" ${fill} stroke="none"/>`
      + (oprRuns ? oprRuns.map(r => `<path d="${monoPath(px(r.pts))}" fill="none" stroke="url(#${TT ? 'gT' : 'gL'})" stroke-width="${o.thin ? 1.3 : 2.4}" stroke-linejoin="round"${r.opr ? ` stroke-dasharray="${OPR_DASH}" stroke-linecap="butt"` : ' stroke-linecap="round"'}/>`).join('')
        : `<path d="${d}" fill="none" stroke="url(#${TT ? 'gT' : 'gL'})" stroke-width="${o.thin ? 1.3 : 2.4}" stroke-linejoin="round" stroke-linecap="round"/>`);
  }
  // část za srovnávaným úsekem (souhrn ji nezapočítává) je ztlumená
  { const DX = o.dimFromMin != null ? x(o.dimFromMin) : null; if (DX != null) s += `<rect x="${f1(DX)}" y="${T}" width="${f1(W - R - DX)}" height="${f1(plotH)}" fill="#fff" fill-opacity="0.72"/><line x1="${f1(DX)}" y1="${T}" x2="${f1(DX)}" y2="${T + plotH}" stroke="#6B7280" stroke-width="1" stroke-dasharray="3 3"/>`; }
  if (o.sel != null) {
    s += `<line x1="${f1(x(o.sel))}" y1="${T}" x2="${f1(x(o.sel))}" y2="${T + plotH}" stroke="#111827" stroke-width="1" stroke-opacity="0.5"/>`;
    const pa = nearestPt(o.a, o.sel), pb = nearestPt(o.b, o.sel);
    if (pb) s += `<circle cx="${f1(x(pb[0]))}" cy="${f1(y(pb[1]))}" r="3.5" fill="#fff" stroke="#C2410C" stroke-width="2"/>`;
    if (pa) s += `<circle cx="${f1(x(pa[0]))}" cy="${f1(y(pa[1]))}" r="4" fill="#fff" stroke="#10A9C4" stroke-width="2"/>`;
    for (const f of o.fc || []) { const q = nearestPt(f.pts, o.sel, 30); if (q) s += `<circle cx="${f1(x(q[0]))}" cy="${f1(y(q[1]))}" r="3" fill="#fff" stroke="${f.color}" stroke-width="1.5"/>`; }
  }
  s += extPopisky(o.ext, x, y, W, L, R, T, plotH, o.dec);
  s += '</svg>';
  el.innerHTML = s;
  return { L, slot, n: NH, fine: true, maxMi: DNY * 1440 - 1 };
}

function xAxis(scale, type, B) {
  const D = i => B[i] && B[i].d ? parseYmd(B[i].d) : null;
  // u hodin je popisek na hranici hodiny (14h = 14:00), bod hodinové hodnoty leží uprostřed hodiny
  if (scale === 'day') return { lab: i => i % 3 === 0 ? i + 'h' : '', grid: i => i % 6 === 0 && i > 0, edge: true };
  if (scale === 'week' && type === 'line') return { lab: i => i % 24 === 12 && D(i) ? DOW[D(i).getDay()] : '', grid: i => i % 24 === 0 && i > 0 };
  if (scale === 'week') return { lab: i => D(i) ? DOW[D(i).getDay()] : '', grid: () => false };
  if (scale === 'max') return { lab: i => B[i] && (B.length <= 9 || i % 2 === 0) ? B[i].y : '', grid: () => false };
  if (scale === 'month') return { lab: i => [0, 4, 9, 14, 19, 24, 29].includes(i) ? (i + 1) + '.' : '', grid: () => false };
  if (type === 'bar') return { lab: i => MON[i] || '', grid: () => false };
  if (B[0] && B[0].k === 'w') {
    const has = (i, day) => { const b = B[i]; if (!b) return null; for (let d = parseYmd(b.d); ymd(d) <= b.e; d = addDays(d, 1)) if (d.getDate() === day) return d; return null; };
    // čára měsíce leží přesně na hranici měsíce: uvnitř týdne poměrně podle počtu dní před 1. dnem měsíce
    const hranice = i => {
      if (i === 0) return false; const d = has(i, 1); if (!d) return false;
      const a = parseYmd(B[i].d), len = dayDiff(a, parseYmd(B[i].e)) + 1;
      return dayDiff(a, d) / len;
    };
    // poloha dne v jednotkách úseků (týdnů); název měsíce leží uprostřed mezi čarami jeho začátku a konce
    const poloha = d => {
      for (let i = 0; i < B.length; i++) { const a = parseYmd(B[i].d), e = parseYmd(B[i].e); if (d <= e) return i + dayDiff(a, d) / (dayDiff(a, e) + 1); }
      return B.length;
    };
    const stred = i => { const d = has(i, 15); if (!d) return null; const a = new Date(d.getFullYear(), d.getMonth(), 1); return (poloha(a) + poloha(new Date(d.getFullYear(), d.getMonth() + 1, 1))) / 2; };
    return { lab: i => { const d = has(i, 15); return d ? MON[d.getMonth()] : ''; }, labX: stred, grid: hranice };
  }
  return { lab: i => D(i) && D(i).getDate() === 15 ? MON[D(i).getMonth()] : '', grid: i => i > 0 && D(i) && D(i).getDate() === 1 };
}
function bucketName(b, scale) {
  if (!b) return '';
  if (b.k === 'h') { const d = parseYmd(b.d); return (scale === 'day' ? '' : `${DOW[d.getDay()]} ${d.getDate()}. ${d.getMonth() + 1}. `) + `${b.h}:00–${b.h + 1}:00`; }
  if (b.k === 'd') { const d = parseYmd(b.d); return `${DOW[d.getDay()]} ${d.getDate()}. ${d.getMonth() + 1}. ${d.getFullYear()}`; }
  if (b.k === 'w') { const a = parseYmd(b.d), e = parseYmd(b.e); return `${isoWeek(a)}. týden · ${a.getDate()}. ${a.getMonth() + 1}.–${e.getDate()}. ${e.getMonth() + 1}. ${e.getFullYear()}`; }
  if (b.k === 'y') return 'rok ' + b.y + (probiha(b) ? ' (zatím)' : '');
  const [y, m] = b.m.split('-'); return MONL[+m - 1] + ' ' + y;
}

// ---------- vykreslení ----------
let model = null, current = null, cur = null, seq = 0;
const fmtU = (v, V, dec) => fmt(v, dec ?? V.dec) + (V.u ? ' ' + V.u : '');

function renderControls() {
  $('vars').innerHTML = VAR_ORDER.map(k => [k, VARS[k]]).map(([k, V]) => `<button class="chip${k === st.v ? ' on' : ''}" data-v="${k}" aria-pressed="${k === st.v}">${V.n}</button>`).join('');
  for (const b of $('scales').children) { const on = b.dataset.s === st.scale; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
  for (const b of $('types').children) { const on = b.dataset.t === chartType(); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
  const V = VARS[st.v];
  $('modes').style.visibility = V.kind === 'sum' || ((st.scale === 'day' || st.scale === 'week') && chartType() === 'line' && !V.jen) ? 'hidden' : '';
  $('types').style.visibility = jenSloupce() ? 'hidden' : '';
  for (const b of $('modes').children) { const on = b.dataset.m === curMode(); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); b.hidden = V.jen ? b.dataset.m !== V.jen : b.dataset.m === 'min' && !!V.noMin; }
  $('modes').className = 'seg small ' + (V.jen ? 's1' : V.noMin ? 's2m' : 's3'); // vítr a nárazy: jediné trvale stisknuté tlačítko
  const t = today();
  const navHtml = (which, anchor) => {
    const p = periodOf(st.scale, anchor), lb = periodLabel(p);
    if (st.scale === 'max' || bezDb) return `<div class="nav"><span></span><div class="mid"><span class="t">${esc(lb.t)}</span><span class="s">${esc(lb.s)}</span></div><span></span></div>`;
    const nextDis = periodOf(st.scale, shift(st.scale, anchor, 1)).s > (which === 'a' ? maxDay() : t);
    const boxed = st.cmp ? ` boxed${which === 'b' ? ' b' : ''}` : '';
    const leg = st.cmp ? `<span class="leg${which === 'b' ? ' b' : ''}"></span>` : '';
    return `<div class="nav${boxed}">
<button class="iconbtn" data-nav="${which}" data-d="-1" aria-label="Předchozí období"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg></button>
<button class="mid pick" data-pick="${which}" aria-label="Vybrat období"><span class="t">${leg}${esc(lb.t)}<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="margin-left:6px;vertical-align:middle;opacity:.6"><path d="M6 9l6 6 6-6"/></svg></span><span class="s">${esc(lb.s)}</span></button>
<button class="iconbtn" data-nav="${which}" data-d="1" aria-label="Následující období"${nextDis ? ' disabled' : ''}><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg></button>
</div>`;
  };
  $('navs').innerHTML = navHtml('a', st.anchor) + (st.cmp ? '<div style="height:8px"></div>' + navHtml('b', st.cmp) : '');
  $('scales').hidden = bezDb; $('btnCmp').hidden = bezDb;
  $('btnCmp').textContent = st.cmp ? 'Zrušit srovnání' : 'Srovnat s…';
  $('btnCmp').classList.toggle('dark', !!st.cmp);
  $('sumTitle').textContent = st.cmp ? 'Srovnání' : { day: 'Souhrn za den', week: 'Souhrn za týden', month: 'Souhrn za měsíc', year: 'Souhrn za rok' }[st.scale];
}

async function refresh() {
  const my = ++seq;
  bezDb = !(await dbIdx());
  $('dbwarn').hidden = !bezDb;
  if (bezDb) { st.scale = 'day'; st.anchor = today(); st.cmp = null; st.sel = null; }
  renderControls();
  const pA = periodOf(st.scale, st.anchor), pB = st.cmp ? periodOf(st.scale, st.cmp) : null;
  const needH = st.scale === 'day' || st.scale === 'week';
  const load = async p => {
    const wantDet = st.scale === 'day' && p.s <= today();
    const [h, d, det] = await Promise.all([needH ? getRange('hourly', p.s, p.e) : [], getRange('daily', p.s, p.e),
      wantDet ? dayDetail(ymd(p.s)).catch(() => null) : null]);
    // čárový graf týdne: podrobná měření všech dní týdne (budoucí dny null)
    const wk = st.scale === 'week' && chartType() === 'line' && p.s <= today()
      ? await Promise.all(Array.from({ length: 7 }, (_, i) => addDays(p.s, i)).map(x => x > today() ? null : dayDetail(ymd(x)).then(r => r && r.fine && r.fine.t.length ? r.fine : null).catch(() => null)))
      : null;
    return { p, h, d, wk, ext: det && det.ext ? det.ext : null, fine: det && det.fine && det.fine.t.length ? det.fine : null };
  };
  setBusy(1);
  // když načítání trvá, nenechávat v grafu data předchozího období
  const ph = setTimeout(() => {
    if (my !== seq) return;
    model = null; current = null;
    $('chart').innerHTML = '<div class="empty">Načítám data…</div>';
    $('summary').innerHTML = ''; $('info').innerHTML = '';
  }, 250);
  try {
    const fcP = loadForecasts().catch(() => ({}));
    const icP = iconsWanted() ? fcGet('yr').catch(() => null) : Promise.resolve(null);
    const wdP = iconsWanted() && (st.v === 'wind' || st.v === 'gust') ? fcGet('aladin').catch(() => null) : Promise.resolve(null);
    const [A, B] = await Promise.all([load(pA), pB ? load(pB) : null]);
    clearTimeout(ph);
    if (my !== seq) return;
    model = { A, B, fc: {} }; showErr(''); draw();
    const fc = await fcP;
    if (my !== seq || !model) return;
    const ic = await icP, wd = await wdP;
    if (my !== seq || !model) return;
    model.fc = { ...(model.fc || {}), ...fc }; model.icons = ic; model.windFc = wd;
    if (Object.keys(fc).length || ic || wd) draw();
  } catch (err) {
    if (my !== seq) return;
    model = null; current = null; showErr(err.message);
    $('chart').innerHTML = '<div class="empty">Data se nepodařilo načíst.</div>'; $('summary').innerHTML = ''; $('info').innerHTML = '';
  } finally { clearTimeout(ph); setBusy(-1); }
}

function extraVals(a, b) {
  if (VARS[st.v].kind === 'sum' || VARS[st.v].jen) return null; // vítr a nárazy: osa jen ze zobrazených hodnot
  const out = [], noMin = VARS[st.v].noMin;
  for (const X of [a, b]) if (X) for (const x of X.vals) out.push(x.hi, noMin ? x.avg : x.lo);
  return out;
}
// záření a UV: WU posílá za hodinu jen maximum, proto se max / min / průměr hodiny počítají z měření po 5 minutách
function fineHours(X, src) {
  if (!src || !src.fine) return;
  const vv = src.fine.v[st.v] || [], by = Array.from({ length: 24 }, () => []);
  ((st.v === 'press' && src.fine.tp) || src.fine.t).forEach((t, i) => { if (vv[i] != null) by[Math.floor(t / 60)].push(vv[i]); });
  const mode = curMode();
  by.forEach((xs, h) => {
    if (!xs.length || !X.vals[h]) return;
    const hi = Math.max(...xs), lo = Math.min(...xs), avg = xs.reduce((p, q) => p + q, 0) / xs.length;
    X.vals[h] = { val: mode === 'max' ? hi : mode === 'min' ? lo : avg, hi, lo, avg };
  });
}
// sloupec probíhající hodiny z podrobných měření a aktuálního měření (hodinový záznam WU se objevuje se zpožděním)
function liveHour(a) {
  if (dayDiff(today(), st.anchor) !== 0 || !model.A.fine) return;
  const F = model.A.fine, vv = F.v[st.v] || [], pts = [];
  ((st.v === 'press' && F.tp) || F.t).forEach((t, i) => { if (vv[i] != null) pts.push([t, vv[i]]); });
  // probíhající hodina se počítá jen z pětiminutových dat, bez okamžitého měření
  if (!pts.length) return;
  const h = Math.floor(pts[pts.length - 1][0] / 60), inH = pts.filter(p => Math.floor(p[0] / 60) === h);
  if (!inH.length || !a.vals[h]) return;
  let v;
  if (st.v === 'rain') {
    const before = pts.filter(p => p[0] < h * 60), c0 = before.length ? before[before.length - 1][1] : 0;
    const sum = r2(Math.max(0, inH[inH.length - 1][1] - c0)); v = { val: sum, hi: sum, lo: sum, avg: sum };
  } else {
    const xs = inH.map(p => p[1]), hi = Math.max(...xs), lo = Math.min(...xs), avg = xs.reduce((p, q) => p + q, 0) / xs.length;
    const mode = curMode(); v = { val: mode === 'max' ? hi : mode === 'min' ? lo : avg, hi, lo, avg };
  }
  a.vals[h] = v;
}
function chartOpts(a, b) {
  const o = chartOpts0(a, b);
  if (o && o.type !== 'bar') o.ext = extremyGrafu(o, a);
  // svit po hodinách: osa vždy aspoň do 1 hodiny
  if (o && st.v === 'sun' && st.scale === 'day') o.extra = [...(o.extra || []), 1];
  return o;
}
function chartOpts0(a, b) {
  const type = chartType(), V = VARS[st.v];
  const n = Math.max(a.Bk.length, b ? b.Bk.length : 0);
  const padTo = arr => { const r = arr.slice(); while (r.length < n) r.push(null); return r; };
  const ax = xAxis(st.scale, type, b && b.Bk.length > a.Bk.length ? b.Bk : a.Bk);
  const series = [{ opr: padTo(a.opr || []), neupl: padTo(a.neupl || []), vals: padTo(a.vals.map(x => x.val)), band: !b && type === 'line' && V.kind === 'hla' && !V.jen && st.scale !== 'week' ? padTo(a.vals.map(x => x.hi == null ? null : [x.hi, V.noMin ? x.avg : x.lo])) : null }];
  if (b) series.push({ opr: padTo(b.opr || []), neupl: padTo(b.neupl || []), vals: padTo(b.vals.map(x => x.val)) });
  const wv = st.v === 'wind' || st.v === 'gust';
  const o = { type, n, series, icons: st.scale === 'day' && !b && !wv ? iconRow() : null, arrows: st.scale === 'day' && !b && wv ? windRow() : null, bft: st.v === 'wind', thin: st.v === 'wind' || st.v === 'gust', cap: V.cap, xEdge: !!ax.edge, extra: extraVals(a, b), zero: !!V.zero, dec: V.dec, xLabel: ax.lab, xLabX: ax.labX, xGrid: ax.grid, sel: st.sel, aria: `${V.n}, ${periodLabel(model.A.p).t}` };
  if (!b && type === 'line') { o.area = st.scale === 'week' || ((!!V.jen || st.v === 'rain') && (st.scale === 'month' || st.scale === 'year' || st.scale === 'max')); o.tempColor = st.v === 'temp'; }
  const cutAB = b ? Math.min(elapsedCut(model.A.p), elapsedCut(model.B.p)) : Infinity;
  if (b && isFinite(cutAB)) { const lb = b.Bk.length > a.Bk.length ? [b.Bk, model.B.p] : [a.Bk, model.A.p]; o.dimFrom = cutIndex(lb[0], lb[1], cutAB); }
  const future = st.scale === 'day' && !b && st.anchor > today();
  // čárový graf dne z podrobných měření
  if (st.scale === 'day' && type === 'line' && (model.A.fine || future || (b && model.B && model.B.fine))) {
    const toPts = (X, isToday) => {
      if (!X || !X.fine) return null;
      const vv = X.fine.v[st.v] || [], pts = [], fl = (X.fine.opr || {})[st.v];
      ((st.v === 'press' && X.fine.tp) || X.fine.t).forEach((t, i) => { if (vv[i] != null) pts.push(fl && fl[i] ? [t, vv[i], 1] : [t, vv[i]]); });
      if (X.fine.pc && KLOUZ_PC[st.v] && pts.length) pts.splice(0, pts.length, ...klouz(pts, ...KLOUZ_PC[st.v]));
      if (isToday && cur && String(cur.obsTimeLocal || '').startsWith(ymd(today()))) {
        const m = cur.metric || {}, cv = num({ temp: m.temp, dew: m.dewpt, hum: cur.humidity, press: m.pressure, wind: m.windSpeed, gust: m.windGust, solar: cur.solarRadiation, uv: cur.uv, rain: m.precipTotal }[st.v]);
        const ct = String(cur.obsTimeLocal).slice(11, 16).split(':').map(Number), mi = ct[0] * 60 + ct[1];
        if (cv != null && (!pts.length || mi > pts[pts.length - 1][0] + 2)) { pts.push([mi, cv]); pts.live = true; }
      }
      return pts.length ? pts : null;
    };
    const isT = dayDiff(today(), st.anchor) === 0;
    const isWind = st.v === 'wind' || st.v === 'gust';
    const fo = { fine: true, icons: isWind ? null : iconRow(), arrows: isWind ? windRow() : null, bft: st.v === 'wind', thin: st.v === 'wind' || st.v === 'gust', cap: V.cap, a: toPts(model.A, isT), b: b ? toPts(model.B, false) : null, zero: !!V.zero, dec: V.dec, sel: st.sel, aria: `${V.n}, ${periodLabel(model.A.p).t}` };
    if (b && isFinite(cutAB) && cutAB < 24) fo.dimFromMin = cutAB * 60;
    if (fcApplicable()) fo.fc = fcFine(model.fc || {}, ymd(st.anchor), st.v);
    if (isT && !b) { const nw = new Date(); fo.now = nw.getHours() * 60 + nw.getMinutes(); }
    if (future) fo.emptyMsg = !FC_VARS.includes(st.v) ? 'Předpověď pro tuto veličinu není k dispozici.'
      : !fcModels.length ? 'Nejsou vybrané žádné modely předpovědi (nastavení).'
      : !fcModels.some(k => fcOn.includes(k)) ? 'Zapněte některý model pod grafem.'
      : cfg.lat == null ? 'Čekám na polohu stanice…' : 'Načítám předpověď…';
    return fo;
  }
  // čárový graf týdne z pětiminutových měření, vyhlazený klouzavým průměrem přes 1 hodinu, nárazy hodinovým maximem (srážky součtem od začátku týdne bez vyhlazení)
  if (st.scale === 'week' && type === 'line' && model.A.wk) {
    const wkPts = (X, live) => {
      if (!X || !X.wk) return null;
      const rain = st.v === 'rain', pts = []; let off = 0;
      X.wk.forEach((F, i) => {
        if (!F) return;
        const vv = F.v[st.v] || [], fl = (F.opr || {})[st.v]; let last = null;
        ((st.v === 'press' && F.tp) || F.t).forEach((t, j) => {
          const v = vv[j]; if (v == null) return;
          const val = rain ? r2(v + off) : v; pts.push(fl && fl[j] ? [i * 1440 + t, val, 1] : [i * 1440 + t, val]); if (rain) last = v;
        });
        if (rain && last != null) off += last;
      });
      const ti = dayDiff(X.p.s, today());
      if (live && ti >= 0 && ti < 7 && cur && String(cur.obsTimeLocal || '').startsWith(ymd(today()))) {
        const m = cur.metric || {}, cv = num({ temp: m.temp, dew: m.dewpt, hum: cur.humidity, press: m.pressure, wind: m.windSpeed, gust: m.windGust, solar: cur.solarRadiation, uv: cur.uv, rain: m.precipTotal }[st.v]);
        const ct = String(cur.obsTimeLocal).slice(11, 16).split(':').map(Number), mi = ti * 1440 + ct[0] * 60 + ct[1];
        if (cv != null && (!pts.length || mi > pts[pts.length - 1][0] + 2)) { pts.push([mi, st.v === 'rain' ? r2(cv + off) : cv]); pts.live = true; }
      }
      if (!pts.length) return null;
      return st.v === 'rain' ? pts : vyhlad(pts, 30, st.v === 'gust');
    };
    const dayLabels = Array.from({ length: 7 }, (_, i) => DOW[addDays(model.A.p.s, i).getDay()]);
    const fo = { fine: true, days: 7, dayLabels, start: model.A.p.s, thin: st.v === 'wind' || st.v === 'gust', cap: V.cap, a: wkPts(model.A, !b), b: b ? wkPts(model.B, false) : null, zero: !!V.zero, dec: V.dec, sel: st.sel, aria: `${V.n}, ${periodLabel(model.A.p).t}` };
    if (b && isFinite(cutAB) && cutAB < 168) fo.dimFromMin = cutAB * 60;
    const ti = dayDiff(model.A.p.s, today());
    if (!b && ti >= 0 && ti < 7) { const nw = new Date(); fo.now = ti * 1440 + nw.getHours() * 60 + nw.getMinutes(); }
    return fo;
  }
  // probíhající hodina, den, měsíc či rok se ve sloupcovém grafu kreslí obrysem (označí se jako neúplné v draw)
  if (fcApplicable() && type === 'line') {
    o.fc = fcSeries(model.fc || {}, a.Bk, st.v);
    if (dayDiff(today(), st.anchor) === 0) { const nw = new Date(); o.now = nw.getHours() + nw.getMinutes() / 60; }
  }
  if (st.scale === 'day' && !b && type === 'line' && dayDiff(today(), st.anchor) === 0 && cur && cur.obsTimeLocal && String(cur.obsTimeLocal).startsWith(ymd(today()))) {
    const m = cur.metric || {}, cv = { temp: m.temp, dew: m.dewpt, hum: cur.humidity, press: m.pressure, wind: m.windSpeed, gust: m.windGust, solar: cur.solarRadiation, uv: cur.uv }[st.v];
    const ct = String(cur.obsTimeLocal).slice(11, 16).split(':').map(Number);
    if (num(cv) != null) o.tail = { x: ct[0] + ct[1] / 60, v: num(cv) };
  }
  if (future) o.emptyMsg = !FC_VARS.includes(st.v) ? 'Předpověď pro tuto veličinu není k dispozici.'
    : type !== 'line' ? 'Předpověď se zobrazuje jen v čárovém grafu.'
    : !fcModels.length ? 'Nejsou vybrané žádné modely předpovědi (nastavení).'
    : !fcModels.some(k => fcOn.includes(k)) ? 'Zapněte některý model pod grafem.'
    : cfg.lat == null ? 'Čekám na polohu stanice…' : 'Načítám předpověď…';
  return o;
}
// neúplná data (pokrytí pod 90 %): v čárovém grafu po hodinách mezera (dnes se čárový graf týdne kreslí z pětiminutových dat), jinak bez průměru (jen maximum a minimum);
// ve sloupcovém grafu se průměr nekreslí a maximum / minimum je jen obrysem (drawChart podle neupl);
// týden je neúplný, když má aspoň jeden neúplný den; měsíc v ročním sloupcovém grafu, když má neúplný nebo chybějící den;
// probíhající období je ve sloupcovém grafu také neúplné
function neuplVals(Bk, vals, nu) {
  const line = chartType() === 'line', mode = curMode();
  if (VARS[st.v].kind === 'sum' || VARS[st.v].jen) return; // vítr a nárazy: hodnota zůstává, neúplnost jen obrysem
  vals.forEach((x, i) => {
    if (!nu[i]) return;
    if (line && Bk[i].k === 'h') { vals[i] = { val: null, hi: null, lo: null, avg: null }; return; }
    x.avg = null; if (mode === 'avg') x.val = null;
  });
}
const kumSrazky = () => st.v === 'rain' && chartType() === 'line' && ['week', 'month', 'year'].includes(st.scale);
// ---------- úplnost a vážené průměry ----------
const maHodnotu = x => Array.isArray(x) ? x.some(y => y != null) : x != null;
const _ocek = new Map();
function ocekDen(d) { // očekávaný počet měření za den (dnešek jen do teď)
  if (d === ymd(today())) return ocekavano(d).reduce((a, b) => a + b, 0);
  if (!_ocek.has(d)) _ocek.set(d, ocekavano(d).reduce((a, b) => a + b, 0));
  return _ocek.get(d);
}
// počet měření veličiny v záznamu (hodina nebo den) a průměr včetně neúplných dat
const pocetZ = (r, v, oc) => !r || !maHodnotu(r[v]) ? 0 : Math.min(oc, r.pocet && r.pocet[v] != null ? r.pocet[v] : (r.oc || oc));
const prumerZ = (r, v) => r && Array.isArray(r[v]) ? (r[v][2] != null ? r[v][2] : r.sur && r.sur[v] != null ? r.sur[v] : null) : null;
// pokrytí dnů od a (včetně) do e (bez) z denních záznamů: { n, oc, avg (vážený všemi měřeními), uplne }
function pokrytiDnu(recs, v, a, e) {
  // celé období sloupce (i před začátkem měření, např. rok 2014), budoucí dny se nepočítají
  const m = new Map(recs.map(r => [r.d, r])), t = ymd(today());
  let n = 0, oc = 0, s = 0, w = 0;
  for (let d = parseYmd(a); ymd(d) < e; d = addDays(d, 1)) {
    const k = ymd(d); if (k > t) continue;
    const o = ocekDen(k); oc += o; const r = m.get(k), c = pocetZ(r, v, o); n += c;
    const p = prumerZ(r, v); if (p != null && c) { s += p * c; w += c; }
  }
  return { n, oc, avg: w ? r2(s / w) : null, uplne: oc > 0 && n / oc >= POKRYTI_OBDOBI() };
}
// pokrytí sloupce: hodina a den podle značky z databáze (90 %, u dne i výpadek), delší období podle počtu měření (90 %)
function pokrytiSloupce(b, v) {
  if (b.k === 'h' || b.k === 'd') {
    const r = b.recs[0], oc = b.k === 'h' ? ocekavano(b.d)[b.h] : ocekDen(b.d), n = pocetZ(r, v, oc);
    return { n, oc, avg: null, uplne: !!r && maHodnotu(r[v]) && !(r.neupl && r.neupl[v] != null) };
  }
  const [a, e] = b.k === 'w' ? [b.d, ymd(addDays(parseYmd(b.e), 1))] : b.k === 'm' ? [b.m + '-01', ymOf(addMonths(parseYmd(b.m + '-01'), 1)) + '-01'] : [b.y + '-01-01', (+b.y + 1) + '-01-01'];
  return pokrytiDnu(b.recs, v, a, e);
}
// probíhající hodina, den, týden, měsíc nebo rok
function probiha(b) {
  const t = ymd(today());
  if (b.k === 'h') return b.d === t && b.h === new Date().getHours();
  if (b.k === 'd') return b.d === t;
  if (b.k === 'w') return b.d <= t && t <= b.e;
  if (b.k === 'm') return t.startsWith(b.m);
  return b.k === 'y' && t.startsWith(b.y);
}
function draw() {
  if (!model) return;
  const { A, B } = model;
  const mk = X => {
    const Bk = buildBuckets(st.scale, chartType(), X.p); fillBuckets(Bk, X.h, X.d);
    // úplnost každého sloupce podle vlastních měření; průměr delšího období vážený všemi měřeními
    const bar = chartType() === 'bar', V = VARS[st.v], mode = curMode();
    const vals = bucketVals(Bk, st.v, mode), P = Bk.map(b => pokrytiSloupce(b, st.v));
    if (V.kind === 'hla') Bk.forEach((b, i) => {
      if (b.k === 'h' || b.k === 'd') return;
      vals[i].avg = P[i].uplne || st.v === 'wind' ? P[i].avg : null;
      if (mode === 'avg') vals[i].val = vals[i].avg;
    });
    const nek = Bk.map((b, i) => b.recs.length > 0 && !P[i].uplne);
    // obrys: neúplné, ve sloupcovém grafu (a grafu rozpětí) navíc vždy probíhající období
    const nu = Bk.map((b, i) => nek[i] || (bar && b.recs.length > 0 && probiha(b)));
    neuplVals(Bk, vals, nek);
    // čárový graf srážek je ve všech obdobích kumulativní (od začátku období), stejně jako u dne
    if (kumSrazky()) { let c = 0; for (const x of vals) if (x.val != null) { c += x.val; x.val = r2(c); } }
    // srážky: úpravy se značí jen u dne a týdne; v ročním grafu (čára i sloupce) a v Max se úpravy v grafu neznačí
    const bezUprav = (st.v === 'rain' && st.scale !== 'day' && st.scale !== 'week') || st.scale === 'year' || st.scale === 'max';
    return { Bk, vals, neupl: nu, nek, pok: P, opr: Bk.map(b => !bezUprav && b.recs.some(r => (r.opr && r.opr.includes(st.v)) || (r.dopl && r.dopl.includes(st.v)))) };
  };
  const a = mk(A), b = B ? mk(B) : null;
  if (st.scale === 'day' && chartType() === 'bar' && VARS[st.v].kind === 'max') { fineHours(a, A); if (b) fineHours(b, B); }
  if (!B && st.scale === 'day' && chartType() === 'bar') liveHour(a);
  if (st.sel != null && !((st.scale === 'day' || st.scale === 'week') && chartType() === 'line') && st.sel >= Math.max(a.Bk.length, b ? b.Bk.length : 0)) st.sel = null;
  const o = chartOpts(a, b);
  current = { a, b, fc: o.fc || null, fineO: o.fine ? o : null, geo: o.fine ? drawFine($('chart'), o) : drawChart($('chart'), o) };
  // nad sloupcovým grafem ještě graf rozpětí (zatím bez srovnání)
  drawRange2();
  renderFcBar(); renderInfo(); renderSummary();
}
// při posouvání prstem se překresluje jen graf a řádek s hodnotami
function drawGraphOnly() {
  if (!current || !model) return;
  const o = chartOpts(current.a, current.b);
  current.fc = o.fc || null; current.fineO = o.fine ? o : null; current.geo = o.fine ? drawFine($('chart'), o) : drawChart($('chart'), o);
  drawRange2();
  renderInfo();
}
function renderFcBar() {
  const el = $('fcbar');
  if (!fcApplicable() || chartType() !== 'line' || !fcModels.length) { el.hidden = true; el.innerHTML = ''; return; }
  const stt = fcStat();
  el.hidden = false;
  el.innerHTML = '<span class="fcl">Předpověď:</span>' + fcModels.map(k => {
    const m = MODEL[k], on = fcOn.includes(k), bad = stt[k] === 'nodata';
    return `<button class="fcb${on && !bad ? ' on' : ''}${bad ? ' bad' : ''}" data-fc="${k}" aria-pressed="${on}" style="--c:${m.c}"${bad ? ' title="Pro vaši polohu nemá data"' : ''}>${esc(m.n)}${bad ? ' ✕' : ''}</button>`;
  }).join('');
}
function fcTableHtml(fc, Bk, v, title) {
  const V = VARS[v], rows = fcSeries(fc, Bk, v);
  if (!rows.length) return '';
  const cols = v === 'rain' ? [['Úhrn', x => x.sum]] : V.noMin ? [['Maximum', x => x.hi], ['Průměr', x => x.avg]] : [['Maximum', x => x.hi], ['Minimum', x => x.lo], ['Průměr', x => x.avg]];
  const st2 = vals => { const a = vals.filter(x => x != null); if (!a.length) return {}; return { hi: Math.max(...a), lo: Math.min(...a), avg: a.reduce((p, q) => p + q, 0) / a.length, sum: a.reduce((p, q) => p + q, 0) }; };
  return `<h2 style="margin:0 0 8px">${esc(title)}</h2><table class="cmp fct"><thead><tr><th>model</th>${cols.map(c => `<th>${c[0]}</th>`).join('')}</tr></thead><tbody>`
    + rows.map(r => { const x = st2(r.vals); return `<tr><td style="color:${r.color};font-weight:700">${esc(r.n)}</td>${cols.map(c => `<td>${fmt(c[1](x), V.dec)}${V.u ? ' ' + esc(V.u) : ''}</td>`).join('')}</tr>`; }).join('')
    + '</tbody></table>';
}

function renderInfo() {
  const el = $('info'), c = current, V = VARS[st.v];
  // bez vybrané hodnoty nic, jen pod sloupcovým grafem s obrysem vysvětlivka obrysu
  if (!c || !c.geo || st.sel == null) {
    const obrys = chartType() === 'bar' && c && [c.a, c.b].some(x => x && x.neupl && x.neupl.some(Boolean));
    el.innerHTML = obrys ? '<span class="hint">Obrys sloupce: neúplná data nebo probíhající období.</span>' : ''; return;
  }
  if (c.geo.fine) {
    const fo = c.fineO, pa = nearestPt(fo.a, st.sel), pb = nearestPt(fo.b, st.sel);
    const val = p => p ? fmtU(p[1], V) : 'bez dat';
    const kdy = mi => { if (!fo.days) return hhmm(mi); const d = addDays(fo.start, Math.floor(mi / 1440)); return `${DOW[d.getDay()]} ${d.getDate()}. ${d.getMonth() + 1}. ${hhmm(mi % 1440)}`; };
    let t = `<div class="il a"><b>${kdy(pa ? pa[0] : st.sel)}</b> · ${val(pa)}${V.kind === 'sum' ? (fo.days ? ' od začátku týdne' : ' od půlnoci') : ''}</div>`;
    if (fo.b) t += `<div class="il b"><b>${esc(periodLabel(model.B.p).t)}</b> · ${val(pb)}</div>`;
    const fcs = (fo.fc || []).map(f => { const q = nearestPt(f.pts, st.sel, 30); return q ? { f, q } : null; }).filter(Boolean);
    if (fcs.length) t += `<div class="muted" style="font-size:12px;margin-top:2px">Předpověď ${hhmm(fcs[0].q[0])}: ${fcs.map(({ f, q }) => `<span style="color:${f.color};font-weight:600">${esc(f.n)}</span> ${fmt(q[1], V.dec)}`).join(' · ')}</div>`;
    el.innerHTML = `<div>${t}</div>`;
    return;
  }
  const i = st.sel;
  const line = (X, cls) => {
    const bk = X.Bk[i]; if (!bk) return '';
    const v = X.vals[i];
    let t = `<b>${esc(bucketName(bk, st.scale))}</b>: ${v.val == null ? 'bez dat' : fmtU(v.val, V) + (kumSrazky() ? ` od začátku ${st.scale === 'week' ? 'týdne' : st.scale === 'month' ? 'měsíce' : 'roku'}` : '')}`;
    if (!st.cmp && V.kind === 'hla' && !V.jen && v.hi != null) t += ` <span class="muted">(max ${fmt(v.hi, V.dec)}${V.noMin ? '' : ' · min ' + fmt(v.lo, V.dec)} · prům. ${fmt(v.avg, V.dec)})</span>`;
    return `<div class="il ${cls}">${t}</div>`;
  };
  const bk = c.a.Bk[i];
  const drill = bk && (bk.k === 'd' || bk.k === 'm' || bk.k === 'y') ? `<button class="drill" id="btnDrill">${bk.k === 'd' ? 'Den' : bk.k === 'y' ? 'Rok' : 'Měsíc'} ›</button>` : '';
  const fcl = c.fc && c.fc.length ? `<div class="muted" style="font-size:12px;margin-top:2px">${c.fc.filter(f => f.vals[i] != null).map(f => `<span style="color:${f.color};font-weight:600">${esc(f.n)}</span> ${fmt(f.vals[i], V.dec)}`).join(' · ')}</div>` : '';
  el.innerHTML = `<div>${line(c.a, 'a')}${c.b ? line(c.b, 'b') : ''}${fcl}</div>${drill}`;
  if (drill) $('btnDrill').onclick = () => {
    const toDate = x => x.k === 'd' ? parseYmd(x.d) : x.k === 'y' ? (x.y === String(today().getFullYear()) ? today() : parseYmd(x.y + '-12-31')) : parseYmd(x.m + '-01');
    const bb = c.b && c.b.Bk[i];
    st.scale = bk.k === 'd' ? 'day' : bk.k === 'y' ? 'year' : 'month';
    st.anchor = toDate(bk);
    if (st.cmp) st.cmp = bb ? toDate(bb) : yearAgo(st.anchor);
    st.sel = null; saveView(); refresh();
  };
}

function renderSummary() {
  const el = $('summary'), V = VARS[st.v];
  if (!model) { el.innerHTML = ''; return; }
  const { A, B } = model;
  const fcCard = $('fcCard'), dd = dayDiff(today(), st.anchor);
  const fcHtml = fcApplicable() && chartType() === 'line' && current ? fcTableHtml(model.fc || {}, current.a.Bk, st.v, 'Předpověď na celý den') : '';
  $('btnCmp').hidden = (st.scale === 'day' && dd > 0 && !B) || st.scale === 'max' || bezDb;
  if (!B && st.scale === 'day' && dd > 0) {
    fcCard.hidden = true;
    $('sumTitle').textContent = 'Předpověď na celý den';
    el.innerHTML = fcHtml ? fcHtml.replace(/^<h2[^>]*>.*?<\/h2>/, '') : '<p class="note">Předpověď je k dispozici pro teplotu, srážky, vítr, nárazy a tlak v čárovém grafu.</p>';
    return;
  }
  fcCard.hidden = !fcHtml || !!B; fcCard.innerHTML = fcHtml;
  if (!B) {
    const items = souhrnPolozky(A);
    if (!A.d.length && !A.h.length) { el.innerHTML = '<p class="note">Pro toto období nejsou žádná data.</p>'; return; }
    const pk = items.find(x => x.id === 'pok'), zaz = pk ? zazHtml(fmt(pk.val, pk.dec) + ' %') : '';
    items.splice(items.indexOf(pk), pk ? 1 : 0);
    el.innerHTML = '<div class="tiles">' + items.map(it => `<div class="st"><span class="l">${esc(it.l)}</span><span class="v ${it.cls || ''}">${fmt(it.val, it.dec)}${it.val != null && it.u ? ' ' + esc(it.u) : ''}</span><span class="n">${esc(it.atText || (it.at ? fmtAt(it.at, st.scale) : (it.n || '')))}</span></div>`).join('') + '</div>' + oprHtml() + zaz;
    return;
  }
  const cut = Math.min(elapsedCut(A.p), elapsedCut(B.p));
  const a = cutRecs(A, cut), b = cutRecs(B, cut);
  const ia = summary(st.v, st.scale, a.h, a.d, A.p, cut), ib = summary(st.v, st.scale, b.h, b.d, B.p, cut);
  const yA = periodLabel(A.p).t, yB = periodLabel(B.p).t;
  let note = '';
  if (isFinite(cut)) note = st.scale === 'day' ? `Srovnáno za stejnou dobu: 0:00–${cut}:00.` : `Srovnáno za stejný úsek: prvních ${Math.ceil(cut / 24)} ${Math.ceil(cut / 24) === 1 ? 'den' : Math.ceil(cut / 24) < 5 ? 'dny' : 'dní'}.`;
  const short = t => t.length > 14 ? t.replace(/^\S+ /, '') : t;
  // datové záznamy jako drobná poznámka vpravo dole (oddělená od meteorologických hodnot)
  const pa = ia.find(x => x.id === 'pok'), pb = ib.find(x => x.id === 'pok');
  const zaz = pa || pb ? zazHtml(`${short(yA)} ${pa ? fmt(pa.val, pa.dec) + ' %' : '–'} · ${short(yB)} ${pb ? fmt(pb.val, pb.dec) + ' %' : '–'}`) : '';
  ia.splice(0, ia.length, ...ia.filter(x => x.id !== 'pok')); ib.splice(0, ib.length, ...ib.filter(x => x.id !== 'pok'));
  el.innerHTML = (note ? `<p class="note">${esc(note)}</p>` : '') +
    `<table class="cmp"><thead><tr><th></th><th class="a">${esc(short(yA))}</th><th class="b">${esc(short(yB))}</th><th>rozdíl</th></tr></thead><tbody>` +
    ia.map((it, k) => {
      const jb = ib[k], d = it.val != null && jb && jb.val != null ? it.val - jb.val : null;
      const ds = d == null ? '–' : (d > 0 ? '+' : '') + fmt(d, it.dec);
      return `<tr><td>${esc(it.l)}</td><td>${fmt(it.val, it.dec)}</td><td>${fmt(jb ? jb.val : null, it.dec)}</td><td>${ds}</td></tr>`;
    }).join('') + `</tbody></table><p class="note" style="margin:8px 0 0">Jednotky: ${esc(V.u || 'index UV')}</p>` + oprHtml() + zaz;
}
const zazHtml = t => `<div class="zaz">Datové záznamy: ${esc(t)}</div>`;

// vysvětlení oprav a doplnění, které zasahují do zobrazeného období (jen pro zobrazenou veličinu; vyřazené hodnoty se neuvádějí)
const RADY = { 'CHMI-11450': 'ze stanice ČHMÚ Plzeň-Mikulka', ERA5: 'z modelu ERA5' };
const VAR_NAZEV = Object.fromEntries(Object.entries(OPR_VAR).map(([k, v]) => [v, k]));
function oprPolozky(v, obdobi) {
  const out = [], o = opravy || {};
  const prekryv = (a, b) => obdobi.some(p => a < p.e.getTime() && b >= p.s.getTime());
  const cas = (x, konec) => {
    const d = parseYmd(x.slice(0, 10)), t = x.slice(11, 16), ds = `${d.getDate()}. ${d.getMonth() + 1}. ${d.getFullYear()}`;
    return !t || t === (konec ? '23:59' : '00:00') ? ds : ds + ' ' + t.replace(/^0(\d)/, '$1');
  };
  const cislo = x => fmt(Math.abs(x), 1);
  // stejný den se nevypisuje dvakrát: „2. 12. 2023 10:24–19:38“
  const rozsah = (od, dd) => { const a = cas(od), b = cas(dd, true); if (od.slice(0, 10) !== dd.slice(0, 10)) return a + ' – ' + b; const t = dd.slice(11, 16); return t && t !== '23:59' ? a + '–' + t.replace(/^0(\d)/, '$1') : a; };
  if (v === 'press') for (const k of o.posun || []) {
    if (k.velicina !== 'tlak') continue;
    const od = celyCas(k.od), dd = celyCas(k.do, true);
    if (!prekryv(tms(od), tms(dd) + 59999)) continue;
    const zm = k.useky ? `chybné záznamy zvýšeny o ${cislo(k.o)} hPa` : k.o2 != null ? `${(k.o + k.o2) / 2 >= 0 ? 'zvýšen' : 'snížen'} plynule o ${cislo(k.o)} až ${cislo(k.o2)} hPa` : `${k.o >= 0 ? 'zvýšen' : 'snížen'} o ${cislo(k.o)} hPa`;
    out.push({ t: tms(od), h: `<b>Tlak ${esc(rozsah(od, dd))}</b> ${zm}. ${esc(k.popis || '')}` });
  }
  if (v === 'rain' && (st.scale === 'day' || st.scale === 'week')) for (const k of o.srazky || []) {
    const od = k.den + ' ' + (k.od || '00:00');
    if (!prekryv(tms(od), tms(k.den + ' 23:59') + 59999)) continue;
    out.push({ t: tms(od), h: `<b>Srážky ${esc(cas(od))}</b> od této chvíle sníženy o ${fmt(k.mm, 1)} mm. ${esc(k.popis || k.pozn || '')}` });
  }
  // doplněné hodnoty: [{ velicina, od, do, zdroj, popis }]
  // dlouhé řady (Mikulka, ERA5) mají v opravách celé roky; vypíší se jen dny, kde databáze hodnoty opravdu doplnila
  // a které nepokrývá dřívější doplnění (to má přednost)
  const dnyDopl = new Set();
  if (model) for (const X of [model.A, model.B]) if (X) for (const r of X.d || []) if (r.dopl && r.dopl.includes(v)) dnyDopl.add(r.d);
  const vice = new Set(obdobi.map(p => p.s.getFullYear())).size > 1;
  const pred = [];
  for (const k of o.doplneni || []) {
    if (OPR_VAR[k.velicina] !== v) continue;
    const od = celyCas(k.od), dd = celyCas(k.do, true), nazev = esc(k.velicina[0].toUpperCase() + k.velicina.slice(1));
    if (!prekryv(tms(od), tms(dd) + 59999)) { pred.push([od, dd]); continue; }
    if (RADY[k.zdroj]) {
      const dny = [...dnyDopl].filter(d => d >= od.slice(0, 10) && d <= dd.slice(0, 10) && !pred.some(([a, b]) => d >= a.slice(0, 10) && d <= b.slice(0, 10)));
      if (dny.length) out.push({ t: tms(dny.sort()[0] + ' 00:00'), h: `<b>${nazev} ${esc(dnyText(new Set(dny), vice))}</b> doplněno ${RADY[k.zdroj]}. ${esc(k.popis || '')}` });
    } else out.push({ t: tms(od), h: `<b>${nazev} ${esc(rozsah(od, dd))}</b> doplněno${k.zdroj ? ' ze stanice ' + esc(k.zdroj) : ''}. ${esc(k.popis || '')}` });
    pred.push([od, dd]);
  }
  return out.sort((a, b) => a.t - b.t);
}
// roční přehled: jen které veličiny a ve kterých dnech jsou upravené nebo doplněné, bez podrobností
function oprSouhrn(obdobi) {
  if (st.v === 'rain') return []; // srážky: v ročním přehledu a v období Max se úpravy neuvádějí
  const o = opravy || {}, upr = {}, dop = {};
  const S = obdobi.map(p => [ymd(p.s), ymd(p.e)]), uvnitr = d => S.some(([a, b]) => d >= a && d < b);
  const pridej = (M, v, d) => { if (!VARS[v] || !uvnitr(d)) return; (M[v] = M[v] || new Set()).add(d); };
  const useky = (M, v, od, dd) => { for (let d = parseYmd(od.slice(0, 10)), e = parseYmd(dd.slice(0, 10)); d <= e; d = addDays(d, 1)) pridej(M, v, ymd(d)); };
  if (dbOn() && model) {
    // podle značek v záznamech databáze (jen opravy a doplnění, vyřazení se neznačí)
    for (const X of [model.A, model.B]) if (X) for (const r of X.d) { for (const v of r.opr || []) pridej(upr, v, r.d); for (const v of r.dopl || []) pridej(dop, v, r.d); }
  } else {
    for (const k of o.posun || []) if (k.velicina === 'tlak') for (const [a, b] of k.useky || [[k.od, k.do]]) useky(upr, 'press', a, b);
    for (const k of o.srazky || []) pridej(upr, 'rain', k.den);
    for (const k of o.doplneni || []) if (OPR_VAR[k.velicina]) useky(dop, OPR_VAR[k.velicina], k.od, k.do);
  }
  // u období Max se dny sečtou po letech: „2015: 63 dní, 2016: 92 dní“
  const poRocich = set => { const c = {}; for (const d of set) c[d.slice(0, 4)] = (c[d.slice(0, 4)] || 0) + 1; return Object.entries(c).sort().map(([y, n]) => `${y}: ${n} ${n === 1 ? 'den' : n < 5 ? 'dny' : 'dní'}`).join(', '); };
  const dny = set => st.scale === 'max' ? poRocich(set) : dnyText(set, new Set(obdobi.map(p => p.s.getFullYear())).size > 1);
  const out = [];
  for (const v of [st.v]) { // jen zobrazená veličina
    const c = [];
    if (upr[v]) c.push('upraveno ' + dny(upr[v]));
    if (dop[v]) c.push('doplněno ' + dny(dop[v]));
    if (c.length) out.push({ h: `<b>${esc(VARS[v].n)}:</b> ${esc(c.join('; '))}` });
  }
  return out;
}
// souvislé dny se slučují: „5.–8. 4.“, přes hranici měsíce „30. 6. – 2. 7.“
function dnyText(set, roky) {
  {
    const D = [...set].sort(), out = [];
    const t = (d, mes = true) => `${d.getDate()}.${mes ? ` ${d.getMonth() + 1}.` : ''}${mes && roky ? ' ' + d.getFullYear() : ''}`;
    for (let i = 0; i < D.length;) {
      let j = i; while (j + 1 < D.length && ymd(addDays(parseYmd(D[j]), 1)) === D[j + 1]) j++;
      const a = parseYmd(D[i]), b = parseYmd(D[j]);
      out.push(i === j ? t(a) : a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear() ? `${a.getDate()}.–${t(b)}` : `${t(a)} – ${t(b)}`);
      i = j + 1;
    }
    return out.join(', ');
  }
}
// neúplná data zobrazené veličiny (pokrytí pod 75 %): dny s pokrytím, v denním pohledu i hodiny; v ročním jen dny
// poznámka o neúplných datech: neúplné hodiny (den), dny (týden, měsíc), měsíce (rok) nebo roky (Max) s pokrytím;
// probíhající období se neuvádí (je obrysem vždy)
function neuplHtml() {
  if (!model || !dbOn()) return '';
  const v = st.v, V = VARS[v], cast = [];
  const pct = P => P.oc ? Math.round(Math.min(P.n / P.oc, 1) * 100) : 0;
  const hm = m => m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ' ' + (m % 60) + ' min' : ''}` : m + ' min';
  for (const X of [model.A, model.B]) if (X) {
    const pre = model.B ? periodLabel(X.p).t + ': ' : '';
    if (st.scale === 'max' || st.scale === 'year') {
      const B = st.scale === 'max' ? buildBuckets('max', 'bar', X.p) : Array.from({ length: 12 }, (_, m) => ({ k: 'm', m: `${X.p.s.getFullYear()}-${pad(m + 1)}` }));
      fillBuckets(B, [], X.d);
      const L = B.filter(b => b.recs.some(r => r[v] != null) && !probiha(b)).map(b => [b, pokrytiSloupce(b, v)]).filter(([, P]) => !P.uplne)
        .map(([b, P]) => `${b.k === 'y' ? b.y : MONL[+b.m.slice(5) - 1].toLowerCase()} (${pct(P)} %)`);
      if (L.length) cast.push(pre + (st.scale === 'max' ? 'neúplné roky: ' : 'neúplné měsíce: ') + L.join(', '));
    } else {
      const dny = X.d.filter(r => r.d >= ymd(X.p.s) && r.d < ymd(X.p.e) && r.d !== ymd(today()) && r.neupl && r.neupl[v] != null)
        .map(r => { const d = parseYmd(r.d), g = r.vypadek && r.vypadek[v]; return `${d.getDate()}. ${d.getMonth() + 1}. (${r.neupl[v]} %${g ? ', výpadek ' + hm(g) : ''})`; });
      if (dny.length) cast.push(pre + (st.scale === 'day' ? 'neúplný den ' : 'neúplné dny: ') + dny.join(', '));
      if (st.scale === 'day') {
        const h = X.h.filter(r => r.neupl && r.neupl[v] != null && !probiha({ k: 'h', d: r.d, h: r.h })).map(r => r.h);
        if (h.length) cast.push(pre + 'neúplné hodiny: ' + [...new Set(h)].sort((a, b) => a - b).join(', ') + ' h');
      }
    }
  }
  if (!cast.length) return '';
  const t = cast.join('; ').replace(/^./, c => c.toUpperCase());
  const ico = '<svg width="14" height="14" aria-hidden="true"><rect x="1.5" y="1.5" width="11" height="11" rx="2" fill="none" stroke="#1D8FE0" stroke-width="1.2"/></svg>';
  return `<div class="opr"><h3>Neúplná data v tomto období</h3><p>${ico}<span>${esc(t)}${t.endsWith('.') ? '' : '.'}</span></p></div>`;
}
function oprHtml() {
  if (!model) return '';
  const obd = [model.A.p, ...(model.B ? [model.B.p] : [])];
  const L = st.scale === 'year' || st.scale === 'max' ? oprSouhrn(obd) : oprPolozky(st.v, obd);
  if (!L.length) return neuplHtml();
  const ico = chartType() === 'bar'
    ? '<svg width="14" height="14" aria-hidden="true"><defs>' + HATCH_DEFS + '</defs><rect x="1" y="1" width="12" height="12" rx="2" fill="url(#hA)"/></svg>'
    : '<svg width="22" height="12" aria-hidden="true"><line x1="1" y1="6" x2="21" y2="6" stroke="#10A9C4" stroke-width="2.4" stroke-dasharray="' + OPR_DASH + '"/></svg>';
  return `<div class="opr"><h3>Opravy a doplnění v tomto období</h3>${L.map(x => `<p>${ico}<span>${x.h}</span></p>`).join('')}</div>` + neuplHtml();
}
const DIRS = ['S', 'SV', 'V', 'JV', 'J', 'JZ', 'Z', 'SZ'];
function renderCurrent() {
  if (!cur) { $('now').innerHTML = ''; return; }
  const m = cur.metric || {};
  const tiles = [
    ['Teplota', fmt(num(m.temp), 1), '°C', 'temp'], ['Vlhkost', fmt(num(cur.humidity), 0), '%', 'hum'],
    ['Tlak', fmt(num(m.pressure), 1), 'hPa', 'press'], ['Srážky dnes', fmt(num(m.precipTotal), 1) + (num(m.precipRate) > 0 ? `<small class="ri"> ${fmt(num(m.precipRate), 1)}/h</small>` : ''), 'mm', 'rain'],
    ['Vítr', fmt(num(m.windSpeed), 1), 'km/h' + (cur.klid ? ' · bezvětří' : num(cur.winddir) != null ? ' · ' + DIRS[Math.round(cur.winddir / 45) % 8] : ''), 'wind'],
    ['Nárazy', fmt(num(m.windGust), 1), 'km/h', 'gust'], ['Záření', fmt(num(cur.solarRadiation), 0), 'W/m²', 'solar'], ['UV', fmt(num(cur.uv), 1), '', 'uv']
  ];

  // dlaždice jsou tlačítka: přepnou na denní graf dané veličiny za dnešek
  $('now').innerHTML = tiles.map(([l, v, u, k]) => `<button type="button" class="tile" data-tv="${k}" aria-label="${l}: denní graf za dnešek"><span class="l">${l}</span><span class="v">${v}</span><span class="u">${u || '&nbsp;'}</span></button>`).join('');
  const nb = cur.neighborhood ? cur.neighborhood + ' · ' : '';
  void nb;
  renderStatus();
}
function renderStatus() {
  const s = $('status');
  let txt = '', warn = false;
  if (cur && cur.epoch) {
    const age = Date.now() - cur.epoch * 1000, hm = String(cur.obsTimeLocal || '').slice(11, 16);
    if (age > 30 * 60e3) { warn = true; txt = `Stanice neposílá data od ${String(cur.obsTimeLocal || '').slice(0, 16)}.`; }
    else txt = `Poslední měření ${hm}` + (cur.zdroj === 'pc' ? '' : pcReady() ? ` · náhradní zdroj ${cur.zdroj === 'eco' ? 'Ecowitt' : 'Weather Underground'} (meteoserver ${pcChyba || 'neodpovídá'})`
      : cur.zdroj === 'eco' ? ' · náhradní zdroj Ecowitt (Weather Underground neodpovídá)' : '');
  }
  if (!warn && s.dataset.note) txt = s.dataset.note;
  const t = today(), dt = `${DOWL[t.getDay()]} ${t.getDate()}. ${t.getMonth() + 1}. ${t.getFullYear()}`;
  // aktuální datum pod nadpisem, ve stavovém řádku jen čas měření
  $('stationName').innerHTML = `<span class="today">${esc(dt.charAt(0).toUpperCase() + dt.slice(1))}</span>`;
  s.textContent = txt; s.classList.toggle('warn', warn);
}
// poloha stanice pro předpovědi; vrací true, když byla zjištěna poprvé
function setCoords(o) {
  const la = num(o.lat), lo = num(o.lon);
  if (la == null || lo == null || (cfg.lat === la && cfg.lon === lo)) return false;
  const first = cfg.lat == null; cfg.lat = la; cfg.lon = lo; LS.set('meteo.cfg', cfg);
  return first;
}
// ---------- meteoserver na domácím počítači (přes Tailscale Funnel, na počítači http://localhost:8081) ----------
const pcReady = () => !!(cfg.pcUrl && cfg.pcKey);
async function pcGet(path, params = {}) {
  const q = new URLSearchParams(params).toString(), ac = new AbortController(), to = setTimeout(() => ac.abort(), 8000);
  try {
    const r = await fetch(cfg.pcUrl.replace(/\/+$/, '') + path + (q ? '?' + q : ''), { headers: { 'X-Klic': cfg.pcKey }, cache: 'no-store', signal: ac.signal });
    if (r.status === 403) throw new Error('odmítl klíč pro čtení');
    if (!r.ok) throw new Error('odpověděl chybou ' + r.status);
    return await r.json();
  } catch (err) { throw err.name === 'AbortError' ? new Error('neodpovídá') : err; }
  finally { clearTimeout(to); }
}
// záznamy dneška; při dalším volání se stáhnou jen nové (od posledního času měření)
let pcCache = { d: '', sloupce: null, radky: [] }, pcInflight = null;
function pcDnes() {
  if (pcInflight) return pcInflight;
  pcInflight = (async () => {
    const d = ymd(today());
    if (pcCache.d !== d) pcCache = { d, sloupce: null, radky: [] };
    const ie = pcCache.sloupce ? pcCache.sloupce.indexOf('epoch') : 1, posl = pcCache.radky.length ? pcCache.radky[pcCache.radky.length - 1][ie] : 0;
    const x = await pcGet('/api/den', posl ? { d, od: posl } : { d });
    if (!Array.isArray(x.radky) || !Array.isArray(x.sloupce)) throw new Error('vrátil neplatná data');
    const je = x.sloupce.indexOf('epoch');
    pcCache.sloupce = x.sloupce; pcCache.radky.push(...x.radky.filter(r => r[je] > posl));
    return pcCache;
  })().finally(() => { pcInflight = null; });
  return pcInflight;
}
// záznamy z meteoserveru ve tvaru měření WU (každý záznam zvlášť, okamžité hodnoty)
function pcObs(p, od = 0) {
  const c = p.sloupce, i = n => c.indexOf(n);
  const I = Object.fromEntries(['cas', 'epoch', 'teplota', 'vlhkost', 'rosny_bod', 'tlak_more', 'vitr', 'narazy', 'smer', 'zareni', 'uv', 'srazky_den', 'srazky_intenzita'].map(n => [n, i(n)]));
  return p.radky.filter(r => r[I.epoch] > od).map(r => {
    const g = n => I[n] < 0 ? null : num(r[I[n]]), t = g('teplota'), dw = g('rosny_bod'), h = g('vlhkost'), v = g('vitr'), n = g('narazy'), pr = g('tlak_more'), sm = g('smer'), z = g('zareni'), u = g('uv');
    return { pc: true, obsTimeLocal: p.d + ' ' + r[I.cas], epoch: r[I.epoch] / 1000,
      humidity: h, humidityHigh: h, humidityLow: h, humidityAvg: h, winddir: sm, winddirAvg: sm, solarRadiation: z, solarRadiationHigh: z, uv: u, uvHigh: u,
      metric: { temp: t, tempHigh: t, tempLow: t, tempAvg: t, dewpt: dw, dewptHigh: dw, dewptLow: dw, dewptAvg: dw, windSpeed: v, windspeedHigh: v, windspeedLow: v, windspeedAvg: v,
        windGust: n, windgustHigh: n, windgustLow: n, windgustAvg: n, pressure: pr, pressureMax: pr, pressureMin: pr, precipTotal: g('srazky_den'), precipRate: g('srazky_intenzita') } };
  });
}
// pětiminutové skupiny záznamů pro souhrny dne (úplnost a svit jako u pětiminutových dat; maximum, minimum a průměr ze všech záznamů)
function pcPet(d, obs) {
  const sk = new Map(), t0 = parseYmd(d).getTime() / 1000;
  for (const o of obs) { const t = o.obsTimeLocal, mi = Number(t.slice(11, 13)) * 60 + Number(t.slice(14, 16)), b = mi - mi % 5; if (!sk.has(b)) sk.set(b, []); sk.get(b).push(o); }
  return [...sk.keys()].sort((a, b) => a - b).map(b => {
    const os = sk.get(b), hod = f => os.map(o => num((o.metric || {})[f] ?? o[f])).filter(x => x != null);
    const mx = f => { const v = hod(f); return v.length ? Math.max(...v) : null; }, mn = f => { const v = hod(f); return v.length ? Math.min(...v) : null; };
    const pr = f => { const v = hod(f); return v.length ? v.reduce((a, x) => a + x, 0) / v.length : null; }, posl = f => { const v = hod(f); return v.length ? v[v.length - 1] : null; };
    let sx = 0, cx = 0; for (const o of os) { const w = num((o.metric || {}).windspeedAvg), s0 = num(o.winddirAvg); if (w > 0 && s0 != null) { sx += w * Math.sin(s0 * Math.PI / 180); cx += w * Math.cos(s0 * Math.PI / 180); } }
    return { pc: true, obsTimeLocal: `${d} ${pad(Math.floor(b / 60))}:${pad(b % 60)}:00`, epoch: t0 + (b + 2.5) * 60,
      humidityHigh: mx('humidityHigh'), humidityLow: mn('humidityLow'), humidityAvg: pr('humidityAvg'), winddirAvg: sx || cx ? (Math.atan2(sx, cx) * 180 / Math.PI + 360) % 360 : null,
      solarRadiationHigh: mx('solarRadiationHigh'), solarRadiationLow: mn('solarRadiationHigh'), solarRadiationAvg: pr('solarRadiationHigh'),
      uvHigh: mx('uvHigh'), uvLow: mn('uvHigh'), uvAvg: pr('uvHigh'),
      metric: { tempHigh: mx('tempHigh'), tempLow: mn('tempLow'), tempAvg: pr('tempAvg'), dewptHigh: mx('dewptHigh'), dewptLow: mn('dewptLow'), dewptAvg: pr('dewptAvg'),
        windspeedHigh: mx('windspeedHigh'), windspeedLow: mn('windspeedLow'), windspeedAvg: pr('windspeedAvg'), windgustHigh: mx('windgustHigh'), windgustLow: mn('windgustLow'), windgustAvg: pr('windgustAvg'),
        pressureMax: mx('pressureMax'), pressureMin: mn('pressureMin'), pressure: pr('pressure'), precipTotal: posl('precipTotal') } };
  });
}
// aktuální hodnoty z meteoserveru: okamžité z posledního záznamu, vítr, nárazy, směr, záření a UV za posledních 10 minut
async function pcAktualni() {
  const p = await pcDnes(), ie = p.sloupce.indexOf('epoch'), posl = p.radky.length ? p.radky[p.radky.length - 1][ie] : 0;
  if (!posl || Date.now() - posl > 5 * 60e3) throw new Error('nemá měření z posledních 5 minut');
  const obs = opravSrazky(pcObs(p, posl - 10 * 60e3)), o = obs[obs.length - 1], m = o.metric;
  const hod = f => obs.map(x => num((x.metric || {})[f] ?? x[f])).filter(x => x != null), pr = f => { const v = hod(f); return v.length ? v.reduce((a, x) => a + x, 0) / v.length : null; };
  const g = hod('windGust'), vitr = pr('windSpeed');
  let sx = 0, cx = 0; for (const x of obs) { const w = num(x.metric.windSpeed), s0 = num(x.winddir); if (w > 0 && s0 != null) { sx += w * Math.sin(s0 * Math.PI / 180); cx += w * Math.cos(s0 * Math.PI / 180); } }
  const klid = vitr != null && Math.round(vitr * 10) === 0;
  return { zdroj: 'pc', epoch: o.epoch, obsTimeLocal: o.obsTimeLocal, humidity: o.humidity, klid, winddir: klid || !(sx || cx) ? null : (Math.atan2(sx, cx) * 180 / Math.PI + 360) % 360,
    solarRadiation: pr('solarRadiationHigh'), uv: pr('uvHigh'),
    metric: { temp: m.temp, dewpt: m.dewpt, pressure: m.pressure, precipTotal: m.precipTotal, precipRate: m.precipRate, windSpeed: vitr, windGust: g.length ? Math.max(...g) : null } };
}
let pcChyba = '';
// aktuální měření z Ecowittu ve tvaru měření WU (náhradní zdroj, když WU neodpoví)
async function ecoAktualni() {
  const x = await ecoGet('real_time', { call_back: 'outdoor,pressure,wind,solar_and_uvi,rainfall', wind_speed_unitid: 7, rainfall_unitid: 12, solar_irradiance_unitid: 16 });
  const v = (a, b) => ecoVal((x[a] || {})[b]), te = v('outdoor', 'temperature'), hu = v('outdoor', 'humidity');
  const ts = num(((x.outdoor || {}).temperature || {}).time);
  if (te == null || ts == null) throw new Error('nevrátil aktuální měření');
  const dt = new Date(ts * 1000), p2 = n => String(n).padStart(2, '0');
  return {
    zdroj: 'eco', epoch: ts, obsTimeLocal: `${ymd(dt)} ${p2(dt.getHours())}:${p2(dt.getMinutes())}:${p2(dt.getSeconds())}`,
    humidity: hu, winddir: v('wind', 'wind_direction'), solarRadiation: v('solar_and_uvi', 'solar'), uv: v('solar_and_uvi', 'uvi'),
    metric: { temp: te, pressure: mslp(v('pressure', 'absolute'), te, hu), precipTotal: v('rainfall', 'daily'), windSpeed: v('wind', 'wind_speed'), windGust: v('wind', 'wind_gust') }
  };
}
// aktuální hodnoty: standardně z WU (tlak z Ecowittu); když WU neodpoví nebo má měření starší než 15 minut, vezmou se celé z Ecowittu
async function loadCurrent() {
  if (pcReady()) {
    try {
      cur = await pcAktualni(); pcChyba = ''; renderCurrent();
      if (model && st.scale === 'day' && !st.cmp && dayDiff(today(), st.anchor) === 0) draw();
      return;
    } catch (err) { pcChyba = err.message; }
  }
  let o = null, chyba = '';
  try { o = (await wuGet('observations/current'))[0] || null; if (!o) chyba = 'Weather Underground nevrátil aktuální měření.'; }
  catch (err) { chyba = err.message; }
  if (o && ecoReady()) {
    o.metric = o.metric || {}; o.metric.pressure = null;
    try {
      const x = await ecoGet('real_time', { call_back: 'outdoor,pressure' });
      o.metric.pressure = mslp(ecoVal(x.pressure && x.pressure.absolute), ecoVal(x.outdoor && x.outdoor.temperature), ecoVal(x.outdoor && x.outdoor.humidity));
    } catch (err) { note('Tlak z Ecowittu: ' + err.message); }
  }
  const stare = o && o.epoch && Date.now() - o.epoch * 1000 > 15 * 60e3;
  if ((!o || stare) && ecoReady()) {
    try { const e = await ecoAktualni(); if (!o || e.epoch > o.epoch) o = e; }
    catch (err) { chyba = (chyba ? chyba + ' ' : '') + 'Ecowitt: ' + err.message; }
  }
  if (!o) { if (chyba) note(chyba); return; }
  cur = o; renderCurrent();
  // konec křivky dneška se posune k novému okamžitému měření
  if (model && st.scale === 'day' && !st.cmp && dayDiff(today(), st.anchor) === 0) draw();
  if (setCoords(o) && st.scale === 'day') refresh();
}

// ---------- panely (nastavení, výběr období); systémové tlačítko Zpět je zavře ----------
function openSheet(id) {
  $(id).hidden = false;
  try { history.pushState({ sheet: id }, ''); } catch { }
}
function closeSheet(id) {
  if ($(id).hidden) return;
  $(id).hidden = true;
  try { if (history.state && history.state.sheet === id) history.back(); } catch { }
}
window.addEventListener('popstate', () => { for (const id of ['settings', 'picker']) $(id).hidden = true; });

// ---------- výběr období rolovacími kolečky ----------
const ROW = 40;
function weeksInYear(y) { return isoWeek(new Date(y, 11, 28)); }
function isoMonday(y, w) { const j4 = new Date(y, 0, 4); return addDays(j4, -((j4.getDay() + 6) % 7) + 7 * (w - 1)); }
function isoYear(d) { return addDays(d, 3 - ((d.getDay() + 6) % 7)).getFullYear(); }
// výběrové kolečko se setrvačností: švihnutí roztočí, plynulé zpomalení, dojezd na nejbližší položku; vzhled válce
function makeWheel(el, items, idx, onSettle) {
  const w = { el, items, idx, onSettle };
  const track = document.createElement('div'); track.className = 'wtrack'; el.appendChild(track);
  let pos = idx * ROW, raf = 0, nodes = [], goal = null; // goal = cílová položka probíhajícího dojezdu
  const maxPos = () => (w.items.length - 1) * ROW;
  const paint = () => {
    track.style.transform = `translateY(${80 - pos}px)`;
    const c = pos / ROW, on = Math.max(0, Math.min(w.items.length - 1, Math.round(c)));
    nodes.forEach((n, i) => {
      const d = i - c, a = Math.min(Math.abs(d), 3.2);
      if (a > 3.1) { n.style.visibility = 'hidden'; return; }
      n.style.visibility = '';
      n.style.transform = `rotateX(${(-d * 20).toFixed(1)}deg) scale(${(1 - a * 0.07).toFixed(3)})`;
      n.style.opacity = (1 - a * 0.27).toFixed(2);
      n.classList.toggle('on', i === on);
    });
  };
  const render = () => {
    track.innerHTML = w.items.map((it, i) => `<div class="witem" data-i="${i}">${esc(it.l)}</div>`).join('');
    nodes = [...track.children]; pos = w.idx * ROW; goal = null; paint();
  };
  const settle = () => {
    const i = Math.max(0, Math.min(w.items.length - 1, Math.round(pos / ROW)));
    if (i !== w.idx) { w.idx = i; w.onSettle && w.onSettle(); }
  };
  // plynulý dojezd na cíl (exponenciální zpomalení)
  const animateTo = (target, tau = 120) => {
    cancelAnimationFrame(raf);
    target = Math.max(0, Math.min(maxPos(), Math.round(target / ROW) * ROW)); goal = target / ROW;
    const from = pos, amp = target - from, t0 = performance.now();
    if (Math.abs(amp) < 0.5) { pos = target; goal = null; paint(); settle(); return; }
    const step = now => {
      const e = Math.exp(-(now - t0) / tau);
      pos = target - amp * e; paint();
      if (Math.abs(amp * e) > 1) raf = requestAnimationFrame(step); else { pos = target; goal = null; paint(); settle(); }
    };
    raf = requestAnimationFrame(step);
  };
  // tažení prstem nebo myší
  let drag = null;
  el.addEventListener('pointerdown', e => {
    cancelAnimationFrame(raf);
    drag = { y: e.clientY, pos, moved: false, samples: [[performance.now(), e.clientY]], target: e.target };
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener('pointermove', e => {
    if (!drag) return;
    const dy = e.clientY - drag.y;
    if (Math.abs(dy) > 4) drag.moved = true;
    let p = drag.pos - dy;
    if (p < 0) p = p / 3; else if (p > maxPos()) p = maxPos() + (p - maxPos()) / 3; // pružný okraj
    pos = p; paint();
    const now = performance.now(); drag.samples.push([now, e.clientY]);
    while (drag.samples.length > 2 && now - drag.samples[0][0] > 100) drag.samples.shift();
  });
  const end = e => {
    if (!drag) return;
    const d = drag; drag = null;
    if (!d.moved) { // klepnutí: přitočit položku doprostřed
      const r = el.getBoundingClientRect(), off = Math.round((e.clientY - r.top - 80 - ROW / 2) / ROW);
      animateTo(pos + off * ROW, 90); return;
    }
    const [t0, y0] = d.samples[0], now = performance.now(), dt = Math.max(1, now - t0);
    const v = (now - t0 > 150) ? 0 : -(e.clientY - y0) / dt; // px/ms
    animateTo(pos + v * 300, Math.abs(v) > 0.3 ? 200 : 90);
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  // kolečko myši: po jedné položce
  el.addEventListener('wheel', e => { e.preventDefault(); const dir = Math.sign(e.deltaY); if (dir) animateTo((goal ?? Math.round(pos / ROW)) * ROW + dir * ROW, 70); }, { passive: false });
  w.set = (items, i) => { w.items = items; w.idx = Math.max(0, Math.min(items.length - 1, i)); render(); };
  // hodnota je položka, na které kolečko skončí, i když ještě dojíždí nebo je pod prstem
  w.val = () => w.items[Math.max(0, Math.min(w.items.length - 1, goal ?? Math.round(pos / ROW)))].v;
  render(); return w;
}
function openPicker(which) {
  const a = which === 'b' ? st.cmp : st.anchor, t = today(), ty = t.getFullYear(), sc = st.scale;
  const years = []; for (let y = 2000; y <= ty; y++) years.push({ v: y, l: String(y) });
  const box = $('pkWheels'); box.innerHTML = '';
  const col = cls => { const d = document.createElement('div'); d.className = 'wheel ' + (cls || ''); box.appendChild(d); return d; };
  $('pkTitle').textContent = which === 'b' ? 'Srovnávané období' : (st.cmp ? 'První období' : 'Vybrat období');
  let get;
  if (sc === 'year') {
    const wy = makeWheel(col(), years, a.getFullYear() - 2000);
    get = () => new Date(wy.val(), 0, 1);
  } else if (sc === 'month') {
    const wm = makeWheel(col('wide'), MONL.map((m, i) => ({ v: i, l: m })), a.getMonth());
    const wy = makeWheel(col(), years, a.getFullYear() - 2000);
    get = () => new Date(wy.val(), wm.val(), 1);
  } else if (sc === 'week') {
    const iy = isoYear(a);
    const weekItems = y => { const r = []; for (let w = 1; w <= weeksInYear(y); w++) { const m = isoMonday(y, w), e = addDays(m, 6); r.push({ v: w, l: `${w}. týden · ${m.getDate()}. ${m.getMonth() + 1}.–${e.getDate()}. ${e.getMonth() + 1}.` }); } return r; };
    let wy;
    const ww = makeWheel(col('wide'), weekItems(iy), isoWeek(a) - 1);
    wy = makeWheel(col(), years, Math.min(iy, ty) - 2000, () => ww.set(weekItems(wy.val()), ww.idx));
    get = () => isoMonday(wy.val(), ww.val());
  } else {
    const dayItems = (y, m) => { const r = []; const n = new Date(y, m + 1, 0).getDate(); for (let d = 1; d <= n; d++) r.push({ v: d, l: `${d}. ${DOW[new Date(y, m, d).getDay()]}` }); return r; };
    let wm, wy;
    const wd = makeWheel(col(), dayItems(a.getFullYear(), a.getMonth()), a.getDate() - 1);
    const upd = () => wd.set(dayItems(wy.val(), wm.val()), wd.idx);
    wm = makeWheel(col('wide'), MONL.map((m, i) => ({ v: i, l: m })), a.getMonth(), () => upd());
    wy = makeWheel(col(), years, a.getFullYear() - 2000, () => upd());
    get = () => clampDay(wy.val(), wm.val(), wd.val());
  }
  $('pkToday').onclick = () => {
    if (which === 'b') st.cmp = today(); else st.anchor = today();
    closeSheet('picker'); st.sel = null; refresh();
  };
  $('pkOk').onclick = () => {
    let d = get(); const mx = which === 'b' ? t : maxDay(); if (d > mx) d = mx;
    if (which === 'b') st.cmp = d; else st.anchor = d;
    closeSheet('picker'); st.sel = null; refresh();
  };
  openSheet('picker');
}

// ---------- ovládání ----------
function navigate(which, d) {
  if (st.scale === 'max') return; // celá doba měření, není kam posouvat
  if (which === 'a' || which === 'both') st.anchor = shift(st.scale, st.anchor, d);
  if (st.cmp && (which === 'b' || which === 'both')) st.cmp = shift(st.scale, st.cmp, d);
  const t = today();
  if (periodOf(st.scale, st.anchor).s > maxDay()) st.anchor = maxDay();
  if (st.cmp && periodOf(st.scale, st.cmp).s > t) st.cmp = t;
  st.sel = null; refresh();
}
const zoomed = () => !!(window.visualViewport && window.visualViewport.scale > 1.02);
// čárový graf týdne bez načtených podrobných měření (po přepnutí ze sloupcového grafu nebo jiné veličiny)
const chybiTyden = () => st.scale === 'week' && chartType() === 'line' && !!model && (!model.A.wk || (!!model.B && !model.B.wk)) && model.A.p.s <= today();
function bindUI() {
  $('now').addEventListener('click', e => {
    const b = e.target.closest('[data-tv]'); if (!b) return;
    st.v = b.dataset.tv; st.scale = 'day'; st.anchor = today(); st.cmp = null; st.sel = null; saveView(); refresh();
  });
  $('vars').addEventListener('click', e => {
    const b = e.target.closest('[data-v]'); if (!b) return;
    st.v = b.dataset.v; st.sel = null; saveView();
    if ((st.v === 'rain' && (st.scale === 'day' || st.scale === 'week')) || chybiTyden() || ((st.v === 'wind' || st.v === 'gust') && iconsWanted() && !(model && model.windFc))) refresh(); else { renderControls(); draw(); fillFc(); }
  });
  $('scales').addEventListener('click', e => { const b = e.target.closest('[data-s]'); if (!b || b.dataset.s === st.scale) return; st.scale = b.dataset.s; if (st.scale === 'max') st.cmp = null; st.sel = null; saveView(); refresh(); });
  $('types').addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (!b) return; st.charts[st.v] = b.dataset.t; st.sel = null; saveView(); if (chybiTyden()) refresh(); else { renderControls(); draw(); } });
  $('modes').addEventListener('click', e => { const b = e.target.closest('[data-m]'); if (!b) return; st.modes[st.v] = b.dataset.m; saveView(); renderControls(); draw(); });
  $('navs').addEventListener('click', e => {
    const pk = e.target.closest('[data-pick]'); if (pk) { openPicker(pk.dataset.pick); return; }
    const b = e.target.closest('[data-nav]'); if (!b || b.disabled) return; navigate(b.dataset.nav, Number(b.dataset.d));
  });
  $('pkCancel').onclick = () => { closeSheet('picker'); };
  $('picker').addEventListener('click', e => { if (e.target === $('picker')) closeSheet('picker'); });
  $('btnCmp').onclick = () => { st.cmp = st.cmp ? null : yearAgo(st.anchor > today() ? today() : st.anchor); if (st.cmp && st.anchor > today()) st.anchor = today(); st.sel = null; refresh(); };
  $('fcbar').addEventListener('click', async e => {
    const b = e.target.closest('[data-fc]'); if (!b) return;
    const k = b.dataset.fc;
    fcOn = fcOn.includes(k) ? fcOn.filter(x => x !== k) : fcOn.concat(k); LS.set('meteo.fcon', fcOn);
    if (fcOn.includes(k) && model && !(model.fc || {})[k]) {
      draw();
      try { const e2 = await fcGet(k); if (model) { model.fc = { ...(model.fc || {}), [k]: e2 }; } } catch { }
    }
    draw();
  });
  $('fcModels').addEventListener('change', e => {
    const c = e.target.closest('input[data-m]'); if (!c) return;
    const k = c.dataset.m;
    fcModels = MODELS.map(m => m.k).filter(x => x === k ? c.checked : fcModels.includes(x)); LS.set('meteo.fcmodels', fcModels);
    if (c.checked && !fcOn.includes(k)) { fcOn = fcOn.concat(k); LS.set('meteo.fcon', fcOn); }
    refresh();
  });
  // graf: podržení prstu = svislá čára s hodnotami, kterou lze posouvat; rychlé přejetí do strany = jiné období; klepnutí = skrýt čáru
  const vazGraf = (ch, gk) => {
  let press = null, lastTouch = 0;
  const selectAt = x => {
    if (!current || !current[gk]) return;
    const r = ch.getBoundingClientRect(), g = current[gk];
    if (g.fine) {
      let mi = Math.max(0, Math.min(g.maxMi || 1439, (x - r.left - g.L) / g.slot * 60));
      const fo = current.fineO, p = nearestPt(fo && fo.a, mi) || nearestPt(fo && fo.b, mi);
      mi = p ? p[0] : Math.round(mi / 5) * 5;
      if (mi !== st.sel) { st.sel = mi; drawGraphOnly(); }
      return;
    }
    const i = Math.max(0, Math.min(g.n - 1, Math.floor((x - r.left - g.L) / g.slot)));
    if (i !== st.sel) { st.sel = i; drawGraphOnly(); }
  };
  const begin = (x, y) => {
    press = { x, y, lx: x, t: Date.now(), scrub: false, moved: false };
    if (zoomed()) return; // při přiblížené stránce se svislá čára nezobrazuje, prst jen posouvá obraz
    press.timer = setTimeout(() => { if (!press || press.moved) return; press.scrub = true; ch.classList.add('scrub'); try { navigator.vibrate && navigator.vibrate(8); } catch { } selectAt(press.lx); }, 280);
  };
  const move = (x, y, ev) => {
    if (!press) return; press.lx = x;
    if (press.scrub) { if (ev && ev.cancelable) ev.preventDefault(); selectAt(x); return; }
    if (Math.abs(x - press.x) > 10 || Math.abs(y - press.y) > 10) { press.moved = true; clearTimeout(press.timer); }
  };
  const end = (x, y) => {
    if (!press) return; clearTimeout(press.timer); ch.classList.remove('scrub');
    const p = press; press = null;
    if (p.scrub) return; // čára zůstane na posledním místě
    const dx = x - p.x, dy = y - p.y, dt = Date.now() - p.t;
    if (!zoomed() && Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy) && dt < 800) { navigate('both', dx > 0 ? -1 : 1); return; }
    if (!p.moved && st.sel != null) { st.sel = null; drawGraphOnly(); }
  };
  ch.addEventListener('touchstart', e => { lastTouch = Date.now(); if (e.target.closest('button')) return; const t = e.touches[0]; if (e.touches.length === 1) begin(t.clientX, t.clientY); else { clearTimeout(press && press.timer); press = null; } }, { passive: true });
  ch.addEventListener('touchmove', e => { const t = e.touches[0]; move(t.clientX, t.clientY, e); }, { passive: false });
  ch.addEventListener('touchend', e => { lastTouch = Date.now(); const t = e.changedTouches[0]; end(t.clientX, t.clientY); });
  ch.addEventListener('touchcancel', () => { if (press) clearTimeout(press.timer); press = null; ch.classList.remove('scrub'); });
  ch.addEventListener('contextmenu', e => e.preventDefault());
  // přiblížená stránka: graf se dá posouvat všemi směry a přejetí do strany nemění období
  const updZoom = () => { ch.style.touchAction = zoomed() ? 'pan-x pan-y pinch-zoom' : ''; };
  if (window.visualViewport) window.visualViewport.addEventListener('resize', updZoom);
  ch.addEventListener('touchend', updZoom);
  // myš (počítač)
  ch.addEventListener('mousedown', e => { if (e.button === 0 && Date.now() - lastTouch > 1000 && !e.target.closest('button')) begin(e.clientX, e.clientY); });
  window.addEventListener('mousemove', e => { if (press) move(e.clientX, e.clientY, null); });
  window.addEventListener('mouseup', e => { if (press) end(e.clientX, e.clientY); });
  };
  vazGraf($('chart'), 'geo');
  vazGraf($('chart2'), 'geo2');
  let rt = null; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(draw, 150); });

  // nastavení
  const open = () => {
    $('fEcoApp').value = cfg.ecoApp || ''; $('fEcoKey').value = cfg.ecoKey || ''; $('fEcoMac').value = cfg.ecoMac || ''; $('fEcoAlt').value = cfg.ecoAlt ?? 500;
    $('fPcUrl').value = cfg.pcUrl || ''; $('fPcKey').value = cfg.pcKey || '';
    $('fStation').value = cfg.station; $('fWuKey').value = cfg.wuKey; $('fRepo').value = cfg.ghRepo || 'meteo-data'; $('fGhToken').value = cfg.ghToken;
    const q = LS.get('meteo.quota', { d: '', n: 0 });
    $('quota').textContent = `Dotazů na Weather Underground dnes: ${q.d === ymd(today()) ? q.n : 0} (bezpečný limit 1400).\nVerze aplikace: ${APP_VERSION}`;
    const stt = fcStat(), lbl = { ok: '', nodata: ' · pro vaši polohu nemá data', err: ' · poslední načtení selhalo' };
    $('fcModels').innerHTML = MODELS.map(m => `<label class="chk"><input type="checkbox" data-m="${m.k}"${fcModels.includes(m.k) ? ' checked' : ''}><span class="sw" style="background:${m.c}"></span><span>${esc(m.full)}<small>${lbl[stt[m.k]] || ''}</small></span></label>`).join('');
    $('setMsg').textContent = ''; $('setMsg').className = 'msg'; openSheet('settings');
  };
  $('btnSettings').onclick = open;
  $('btnClose').onclick = () => { closeSheet('settings'); };
  $('btnBack').onclick = () => { closeSheet('settings'); };
  $('settings').addEventListener('click', e => { if (e.target === $('settings')) closeSheet('settings'); });
  // kopírování klíče do schránky (z pole typu heslo prohlížeče kopírovat nedovolí)
  $('settings').addEventListener('click', async e => {
    const b = e.target.closest('[data-copy]'); if (!b) return;
    e.preventDefault();
    const v = $(b.dataset.copy).value; if (!v) return;
    let ok = false;
    try { await navigator.clipboard.writeText(v); ok = true; } catch { }
    if (!ok) {
      try { const t = document.createElement('textarea'); t.value = v; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0'; document.body.appendChild(t); t.select(); ok = document.execCommand('copy'); t.remove(); } catch { }
    }
    const old = b.textContent; b.textContent = ok ? 'Zkopírováno' : 'Nepodařilo se'; setTimeout(() => { b.textContent = old; }, 1500);
  });
  $('btnShow').onclick = () => { for (const id of ['fWuKey', 'fGhToken', 'fEcoApp', 'fEcoKey', 'fPcKey']) $(id).type = $(id).type === 'password' ? 'text' : 'password'; };
  $('btnSave').onclick = async () => {
    const msg = $('setMsg'); msg.className = 'msg'; msg.textContent = 'Ověřuji…';
    const stationChanged = cfg.station !== $('fStation').value.trim().toUpperCase();
    cfg = { ...cfg, station: $('fStation').value.trim().toUpperCase(), wuKey: $('fWuKey').value.trim(), ghRepo: $('fRepo').value.trim() || 'meteo-data', ghToken: $('fGhToken').value.trim(),
      ecoApp: $('fEcoApp').value.trim(), ecoKey: $('fEcoKey').value.trim(), ecoMac: $('fEcoMac').value.trim().toUpperCase(), ecoAlt: Number(String($('fEcoAlt').value).replace(',', '.')) || 0,
      pcUrl: $('fPcUrl').value.trim().replace(/\/+$/, ''), pcKey: $('fPcKey').value.trim() };
    pcCache = { d: '', sloupce: null, radky: [] };
    if (!cfg.ghToken) cfg.ghOwner = '';
    LS.set('meteo.cfg', cfg);
    const lines = []; let ok = true;
    try {
      const o = (await wuGet('observations/current'))[0];
      if (!o) throw new Error('Stanice nevrátila žádná aktuální data. Zkontrolujte ID stanice.');
      cur = o; setCoords(o); lines.push(`✓ Weather Underground: stanice ${cfg.station}${o.neighborhood ? ' (' + o.neighborhood + ')' : ''} funguje.`);
    } catch (err) { ok = false; lines.push('✗ ' + err.message); }
    if (cfg.ghToken) {
      try { const n = await gh.verify(); lines.push(`✓ GitHub: data se budou ukládat do soukromého repozitáře ${n}.`); }
      catch (err) { ok = false; cfg.ghOwner = ''; lines.push('✗ GitHub: ' + err.message); }
    } else lines.push('GitHub není nastavený, data se ukládají jen v tomto telefonu.');
    if (ecoReady()) {
      try {
        const x = await ecoGet('real_time', { call_back: 'outdoor,pressure' });
        const pa = ecoVal(x.pressure && x.pressure.absolute); if (pa == null) throw new Error('nevrátil absolutní tlak (zkontrolujte MAC adresu)');
        const v = mslp(pa, ecoVal(x.outdoor && x.outdoor.temperature), ecoVal(x.outdoor && x.outdoor.humidity));
        lines.push(`✓ Ecowitt: absolutní tlak ${fmt(pa, 1)} hPa, přepočteno na hladinu moře ${fmt(v, 1)} hPa (výška ${fmt(cfg.ecoAlt, 0)} m).`);
        if (cur) { cur.metric = cur.metric || {}; cur.metric.pressure = v; }
      } catch (err) { ok = false; lines.push('✗ Ecowitt: ' + err.message); }
    }
    if (pcReady()) {
      try {
        const p = await pcDnes(), ie = p.sloupce.indexOf('epoch'), posl = p.radky.length ? p.radky[p.radky.length - 1][ie] : 0;
        if (!posl) throw new Error('zatím nemá dnešní měření');
        const hm = new Date(posl).toTimeString().slice(0, 8);
        lines.push(`✓ Meteoserver: dnes ${p.radky.length} záznamů, poslední v ${hm}.`);
      } catch (err) { ok = false; lines.push('✗ Meteoserver: ' + err.message); }
    } else if (cfg.pcUrl || cfg.pcKey) { ok = false; lines.push('✗ Meteoserver: vyplňte adresu i klíč pro čtení.'); }
    LS.set('meteo.cfg', cfg);
    if (stationChanged) { await idb.clear(); LS.del('meteo.hmode.hourly'); LS.del('meteo.hmode.daily'); }
    msg.textContent = lines.join('\n'); msg.className = 'msg ' + (ok ? 'ok' : 'bad');
    renderCurrent();
    if (ok) setTimeout(() => { closeSheet('settings'); }, 1200);
    refresh();
  };
  $('btnClear').onclick = async () => {
    if (!confirm('Smazat data uložená v tomto telefonu? Data na Weather Underground a na GitHubu zůstanou.')) return;
    await idb.clear(); LS.del('meteo.up'); $('setMsg').className = 'msg ok'; $('setMsg').textContent = 'Data v telefonu smazána.'; refresh();
  };
}

// ---------- start a automatická obnova ----------
let lastTick = 0;
function tick() {
  if (!cfg.station || !cfg.wuKey) return;
  lastTick = Date.now(); loadCurrent();
  const t = today(), inP = a => { if (!a) return false; const p = periodOf(st.scale, a); return t >= p.s && t < p.e; };
  if (inP(st.anchor) || inP(st.cmp)) refresh();
}
function start() {
  bindUI(); renderControls(); renderStatus();
  setInterval(() => { if (document.visibilityState === 'visible') tick(); }, 5 * 60e3);
  // s meteoserverem se dlaždice obnovují každých 30 s (jen při otevřené aplikaci)
  setInterval(() => { if (document.visibilityState === 'visible' && pcReady() && Date.now() - lastTick > 20e3) loadCurrent(); }, 30e3);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - lastTick > 4 * 60e3) tick(); });
  if (!cfg.station || !cfg.wuKey) {
    $('chart').innerHTML = '<div class="empty">Začněte zadáním ID stanice a klíče v nastavení (ozubené kolečko vpravo nahoře).</div>';
    $('btnSettings').click(); return;
  }
  renderStatus();
  LS.del('meteo.diag'); lastTick = Date.now();
  Promise.race([nactiOpravy(), new Promise(r => setTimeout(r, 4000))]).finally(() => { loadCurrent(); refresh(); setTimeout(() => ecoBackfill().catch(() => { }), 8000); });
}
if (typeof window !== 'undefined' && !window.__METEO_TEST__) start();
