// Nest Egg tax tables updater. GitHub Actions runs this on a schedule (see .github/workflows/update.yml).
//
// It reads three public pages, rebuilds tax-tables.json, and keeps the result only if every check passes:
//   CRA "Current year tax rates and income brackets"  → federal + 12 provinces/territories brackets
//   CRA "MP, DB, RRSP, DPSP, ALDA, TFSA limits…"      → RRSP dollar limits, TFSA limits
//   Revenu Québec "Income tax rates"                   → Quebec brackets
//   TaxTips.ca "Quebec tax rates" (taxrates/qc.htm)     → Quebec brackets and basic personal amount, used when
//     Revenu Québec's site turns automated readers away (it shows them a bot check, which we never try to get past)
// Figures those pages don't carry (basic personal amounts, Ontario surtax thresholds, phase-outs) are carried
// forward from the previous year and indexed by how much that province's own first bracket moved.
//
// If anything looks wrong, it changes nothing, writes problem.md and exits with code 1, so the workflow opens
// an issue. Running copies of Nest Egg keep using the figures they have. No dependencies; Node 22+.
//
// Local testing: PAGES_DIR=fixtures node update.mjs  (reads rates.html, limits.html, qc.html from that folder)

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const URLS = {
  rates: 'https://www.canada.ca/en/revenue-agency/services/tax/individuals/tax-rates-brackets/current-year.html',
  limits: 'https://www.canada.ca/en/revenue-agency/services/tax/registered-plans-administrators/pspa/mp-rrsp-dpsp-tfsa-limits-ympe.html',
  qc: 'https://www.revenuquebec.ca/en/citizens/income-tax-return/completing-your-income-tax-return/income-tax-rates/',
  qcTaxTips: 'https://www.taxtips.ca/taxrates/qc.htm',
};
const PROV = ['NL', 'PE', 'NS', 'NB', 'QC', 'ON', 'MB', 'SK', 'AB', 'BC', 'YT', 'NT', 'NU'];
const NAME_TO_CODE = {
  Federal: 'federal', Alberta: 'AB', 'British Columbia': 'BC', Manitoba: 'MB', 'New Brunswick': 'NB',
  'Newfoundland and Labrador': 'NL', 'Northwest Territories': 'NT', 'Nova Scotia': 'NS', Nunavut: 'NU',
  Ontario: 'ON', 'Prince Edward Island': 'PE', Saskatchewan: 'SK', Yukon: 'YT',
};
const FILE = process.env.TABLES_FILE ?? 'tax-tables.json';
const now = process.env.NOW ?? new Date().toISOString().replace(/\.\d+Z$/, 'Z');

class Problem extends Error {}
const problem = (msg) => { throw new Problem(msg); };

// ---------------------------------------------------------------- reading pages

async function page(name) {
  if (process.env.PAGES_DIR) return readFileSync(join(process.env.PAGES_DIR, `${name}.html`), 'utf8');
  const res = await fetch(URLS[name], { headers: { 'user-agent': 'nest-egg-tax-tables updater (github.com/SoNotJelly-Source/nest-egg-tax-tables)' }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) problem(`${URLS[name]} answered ${res.status}`);
  return res.text();
}

const decode = (s) => s.replace(/\uFEFF/g, '').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, '’').replace(/&eacute;/g, 'é').replace(/&[a-z]+;/g, ' ');
const text = (h) => decode(h.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const visible = (h) => h.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
const tables = (h) => [...visible(h).matchAll(/<table[\s\S]*?<\/table>/gi)].map((m) => m[0]);
const rows = (t) => [...t.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((m) => [...m[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => text(c[1])));
const money = (s) => { const m = /\$?\s*([\d,]+(?:\.\d+)?)/.exec(s); return m ? Number(m[1].replace(/,/g, '')) : NaN; };
const pct = (s) => { const m = /([\d.]+)\s*%/.exec(s); return m ? Math.round(Number(m[1]) * 10000) / 1_000_000 : NaN; };

/** CRA rates page → { year, jur: { federal: brackets, AB: brackets, … } } */
export function parseRates(html) {
  const jur = {};
  let year = null;
  for (const t of tables(html)) {
    const cap = /<caption[^>]*>([\s\S]*?)<\/caption>/i.exec(t);
    const m = cap && /^(.+?) rate:\s*(\d{4})$/.exec(text(cap[1]));
    if (!m || !(m[1] in NAME_TO_CODE)) continue;
    const y = Number(m[2]);
    if (year !== null && y !== year) problem(`the rates page mixes ${year} and ${y}`);
    year = y;
    const brackets = [];
    for (const r of rows(t)) {
      if (r.length < 3 || !/\$/.test(r[0])) continue;
      const top = /unlimited|and over|over/i.test(r[1]) ? null : money(r[1]);
      const rate = pct(r[2]);
      if ((top !== null && !Number.isFinite(top)) || !Number.isFinite(rate)) problem(`unreadable row in ${m[1]}: ${r.join(' | ')}`);
      brackets.push([top, rate]);
    }
    jur[NAME_TO_CODE[m[1]]] = brackets;
  }
  if (year === null) problem('no rate tables found on the CRA page');
  for (const code of ['federal', ...PROV.filter((p) => p !== 'QC')]) if (!jur[code]?.length) problem(`the CRA page has no table for ${code}`);
  return { year, jur };
}

/** CRA limits page → { rrsp: {year: n}, tfsa: {year: n} } */
export function parseLimits(html) {
  const rrsp = {}, tfsa = {};
  for (const t of tables(html)) {
    const rs = rows(t);
    const head = rs.find((r) => r[0] === 'Year');
    if (!head) continue;
    const ri = head.findIndex((h) => /^RRSP\s*dollar limit$/i.test(h));
    const ti = head.findIndex((h) => /^TFSA dollar limit$/i.test(h));
    for (const r of rs) {
      if (!/^\d{4}$/.test(r[0])) continue;
      if (ri > 0 && /\$/.test(r[ri] ?? '')) rrsp[r[0]] = money(r[ri]);
      if (ti > 0 && /\$/.test(r[ti] ?? '')) tfsa[r[0]] = money(r[ti]);
    }
  }
  if (Object.keys(rrsp).length < 20 || Object.keys(tfsa).length < 10) problem('the limits page tables could not be read');
  return { rrsp, tfsa };
}

/** Revenu Québec page → { year, brackets } (first table is the current year) */
export function parseQuebec(html) {
  const v = visible(html);
  const ym = /Income tax rates for (\d{4})/.exec(text(v));
  if (!ym) problem('the Revenu Québec page has no "Income tax rates for <year>" heading');
  const t = tables(v)[0] ?? problem('no table on the Revenu Québec page');
  const brackets = [];
  for (const r of rows(t)) {
    if (r.length < 2 || !/%/.test(r[1])) continue;
    const rate = pct(r[1]);
    let top;
    if (/or less/i.test(r[0])) top = money(r[0]);
    else if (/not more than/i.test(r[0])) top = money(r[0].split(/not more than/i)[1]);
    else if (/^more than/i.test(r[0])) top = null;
    else problem(`unreadable Quebec row: ${r.join(' | ')}`);
    brackets.push([top, rate]);
  }
  return { year: Number(ym[1]), brackets };
}

/** TaxTips.ca Quebec page → { year, brackets, bpa } for `year`, or null if the page doesn't have that year yet.
 *  Its tables put two years side by side: "2027 Taxable Income | 2027 Tax Rates | 2026 Taxable Income | …". */
export function parseTaxTipsQuebec(html, year) {
  const all = tables(html);
  const caption = (t) => text(/<caption[^>]*>([\s\S]*?)<\/caption>/i.exec(t)?.[1] ?? '');
  const find = (re) => { const t = all.find((x) => re.test(caption(x))); return t ? rows(t) : null; };
  const columns = (t, label) => {
    const head = t.find((r) => r.some((c) => new RegExp(`^\\d{4} ${label}`, 'i').test(c))) ?? problem(`TaxTips Quebec table without "${label}" headings`);
    return head.map((c) => Number(/^(\d{4})/.exec(c)?.[1] ?? NaN));
  };
  const rt = find(/^Quebec Tax Rates/i) ?? problem('no "Quebec Tax Rates" table on the TaxTips page');
  const ys = columns(rt, 'Taxable Income');
  const col = ys.indexOf(year);
  if (col < 0) return null;
  const brackets = [];
  for (const r of rt) {
    if (r.length < ys.length || !/^(first|over)\b/i.test(r[col] ?? '')) continue;
    const c = r[col], rate = pct(r[col + 1] ?? '');
    let top;
    if (/^first/i.test(c)) top = money(c);
    else if (/up to/i.test(c)) top = money(c.split(/up to/i)[1]);
    else top = null;
    brackets.push([top, rate]);
  }
  if (brackets.length < 2 || brackets.at(-1)[0] !== null) problem('TaxTips Quebec brackets unreadable');
  let bpa;
  const bt = find(/^Quebec Basic Personal Amount/i);
  if (bt) {
    const bys = columns(bt, 'Personal Amount'), bc = bys.indexOf(year);
    const row = bt.find((r) => r.length >= bys.length && /\$/.test(r[bc] ?? ''));
    if (bc >= 0 && row) bpa = money(row[bc]);
  }
  return { year, brackets, ...(Number.isFinite(bpa) ? { bpa } : {}), source: 'TaxTips.ca' };
}

// ---------------------------------------------------------------- building the new tables

const round = (n) => Math.round(n);
const sameBrackets = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Carry a jurisdiction's other figures forward, indexed by how much its first bracket moved. */
function carry(prev, brackets, factor, isFederalLike) {
  const out = { ...structuredClone(prev), brackets };
  if (factor !== 1) {
    out.bpa = round(prev.bpa * factor);
    if (prev.bpaPhase) out.bpaPhase = { ...prev.bpaPhase, min: round(prev.bpaPhase.min * factor) };
    if (prev.surtax) out.surtax = prev.surtax.map((s) => ({ ...s, over: round(s.over * factor) }));
  }
  // The federal (and Yukon) BPA phase-out runs between the 3rd and 4th federal bracket tops.
  if (isFederalLike && out.bpaPhase && brackets.length >= 4) out.bpaPhase = { ...out.bpaPhase, from: brackets[2][0], to: brackets[3][0] };
  // A credit rate that matched the lowest bracket rate follows it.
  if (prev.creditRate === prev.brackets[0][1]) out.creditRate = brackets[0][1];
  return out;
}

const indexFactor = (prev, next) => {
  if (!prev || !next || next[0][0] === null || prev[0][0] === null) return 1;
  const f = next[0][0] / prev[0][0];
  return f >= 0.97 && f <= 1.15 ? f : 1;
};

export function build(current, rates, limits, quebec) {
  const t = structuredClone(current);
  const notes = [];
  const Y = String(rates.year);
  const known = Object.keys(t.years).map(Number).sort((a, b) => a - b);
  const prevYear = t.years[Y] ? Y : String([...known].reverse().find((y) => y < rates.year) ?? known.at(-1));
  const prev = t.years[prevYear];
  const isNewYear = !t.years[Y];
  const fedFactor = isNewYear ? indexFactor(prev.federal.brackets, rates.jur.federal) : 1;

  const year = { federal: null, quebecAbatement: prev.quebecAbatement, provinces: {} };
  year.federal = sameBrackets(prev.federal.brackets, rates.jur.federal) ? prev.federal
    : carry(prev.federal, rates.jur.federal, isNewYear ? fedFactor : 1, true);
  for (const p of PROV) {
    const old = prev.provinces[p];
    if (p === 'QC') {
      if (quebec && String(quebec.year) === Y) {
        const f = isNewYear ? indexFactor(old.brackets, quebec.brackets) : 1;
        let qc = sameBrackets(old.brackets, quebec.brackets) ? old : carry(old, quebec.brackets, f, false);
        if (quebec.bpa && quebec.bpa !== qc.bpa) qc = { ...qc, bpa: quebec.bpa };
        year.provinces.QC = qc;
      } else if (isNewYear) {
        // Revenu Québec hasn't published this year yet: index last year's figures like the federal ones for now.
        year.provinces.QC = carry(old, old.brackets.map(([top, r]) => [top === null ? null : round(top * fedFactor), r]), fedFactor, false);
        notes.push(`Quebec ${Y} is an estimate (last year indexed ${((fedFactor - 1) * 100).toFixed(1)}%) until Revenu Québec publishes it.`);
      } else year.provinces.QC = old;
      continue;
    }
    const nb = rates.jur[p];
    year.provinces[p] = sameBrackets(old.brackets, nb) ? old : carry(old, nb, isNewYear ? indexFactor(old.brackets, nb) : 1, p === 'YT');
  }
  t.years[Y] = year;
  for (const [y, v] of Object.entries(limits.rrsp)) t.rrspLimits[y] = v;
  for (const [y, v] of Object.entries(limits.tfsa)) t.tfsaLimits[y] = v;
  if (notes.length) t.estimated = notes; else delete t.estimated;
  return { tables: t, prevYear, notes };
}

// ---------------------------------------------------------------- checks

export function checkAgainst(prevYearTables, next, label) {
  const j = (a, b, name) => {
    for (const [, r] of b.brackets) if (r < 0.03 || r > 0.4) problem(`${label} ${name}: rate ${r} is outside 3–40%`);
    if (Math.abs(a.brackets.length - b.brackets.length) > 2) problem(`${label} ${name}: bracket count jumped from ${a.brackets.length} to ${b.brackets.length}`);
    if (a.brackets.length === b.brackets.length) {
      a.brackets.forEach(([top, r], i) => {
        const [nt, nr] = b.brackets[i];
        if (Math.abs(nr - r) > 0.035) problem(`${label} ${name}: bracket ${i + 1} rate moved from ${r} to ${nr}`);
        if (top !== null && nt !== null && (nt / top < 0.97 || nt / top > 1.15)) problem(`${label} ${name}: bracket ${i + 1} moved from ${top} to ${nt}`);
      });
    }
    if (b.bpa / a.bpa < 0.9 || b.bpa / a.bpa > 1.25) problem(`${label} ${name}: basic personal amount moved from ${a.bpa} to ${b.bpa}`);
  };
  j(prevYearTables.federal, next.federal, 'federal');
  for (const p of PROV) j(prevYearTables.provinces[p], next.provinces[p], p);
}

export function checkLimits(before, after) {
  for (const key of ['rrspLimits', 'tfsaLimits']) {
    for (const y of Object.keys(before[key])) if (!(y in after[key])) problem(`${key} lost ${y}`);
    for (const [y, v] of Object.entries(after[key])) {
      const old = before[key][y];
      if (old !== undefined && old !== v) problem(`${key} ${y} changed from ${old} to ${v}`);
      if (old !== undefined) continue; // only newly added years are compared with the year before
      const prior = after[key][String(Number(y) - 1)];
      if (prior && key === 'rrspLimits' && (v < prior * 0.95 || v > prior * 1.12)) problem(`RRSP limit ${y} (${v}) is far from ${Number(y) - 1} (${prior})`);
      if (prior && key === 'tfsaLimits' && (v < prior * 0.5 || v > prior * 2.1)) problem(`TFSA limit ${y} (${v}) is far from ${Number(y) - 1} (${prior})`);
    }
  }
}

/** Same rules as Nest Egg's own validateTables (shared/tax-tables.ts). The app checks again on download. */
export function validate(t) {
  const num = (v, what, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : problem(`${what} out of range`));
  if (t.schema !== 1) problem('schema');
  if (typeof t.published !== 'string' || !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}Z)?$/.test(t.published)) problem('published');
  for (const [y, yt] of Object.entries(t.years)) {
    const jur = (j, what) => {
      let last = 0;
      j.brackets.forEach(([top, rate], i) => {
        num(rate, `${what} rate`, 0, 0.5);
        const isLast = i === j.brackets.length - 1;
        if (isLast ? top !== null : num(top, `${what} bracket`, 1, 5e6) <= last) problem(`${what} bracket order`);
        if (!isLast) last = top;
      });
      num(j.bpa, `${what} bpa`, 0, 1e5); num(j.creditRate, `${what} credit`, 0, 0.5);
    };
    jur(yt.federal, `${y} federal`);
    num(yt.quebecAbatement, 'abatement', 0, 0.5);
    for (const p of PROV) jur(yt.provinces[p] ?? problem(`${y} ${p} missing`), `${y} ${p}`);
  }
  for (const key of ['rrspLimits', 'tfsaLimits']) for (const v of Object.values(t[key])) num(v, key, 1000, 200000);
}

// ---------------------------------------------------------------- run

export async function run() {
  const current = JSON.parse(readFileSync(FILE, 'utf8'));
  const status = { lastRun: now, result: 'unchanged', notes: [] };
  try {
    const [r, l] = await Promise.all([page('rates'), page('limits')]);
    const rates = parseRates(r);
    const limits = parseLimits(l);
    const qcTries = [];
    let quebec = null;
    try { quebec = parseQuebec(await page('qc')); } catch (e) { qcTries.push(`Revenu Québec: ${e.message}`); }
    if (quebec?.year !== rates.year) {
      try { quebec = parseTaxTipsQuebec(await page('qcTaxTips'), rates.year) ?? quebec; } catch (e) { qcTries.push(`TaxTips: ${e.message}`); }
    }
    if (quebec?.year !== rates.year && qcTries.length) status.notes.push(`Quebec ${rates.year} not read (${qcTries.join('; ')})`);
    const { tables, prevYear, notes } = build(current, rates, limits, quebec);
    checkAgainst(current.years[prevYear], tables.years[String(rates.year)], String(rates.year));
    checkLimits(current, tables);
    status.notes.push(...notes);
    const strip = (t) => JSON.stringify({ ...t, published: '' });
    if (strip(tables) !== strip(current)) {
      tables.published = now;
      validate(tables);
      writeFileSync(FILE, JSON.stringify(tables, null, 2) + '\n');
      status.result = 'updated';
      status.taxYears = Object.keys(tables.years);
    }
    status.pageYear = rates.year; status.quebecYear = quebec?.year ?? null; status.quebecSource = quebec?.source ?? (quebec ? 'Revenu Québec' : null);
    writeFileSync('status.json', JSON.stringify(status, null, 2) + '\n');
    console.log(`${status.result}: CRA ${rates.year}, Quebec ${quebec ? `${quebec.year} (${status.quebecSource})` : 'not read'}${status.notes.length ? `\n${status.notes.join('\n')}` : ''}`);
    return status;
  } catch (e) {
    status.result = 'problem';
    status.notes.push(String(e.message ?? e));
    writeFileSync('status.json', JSON.stringify(status, null, 2) + '\n');
    writeFileSync('problem.md', `The weekly tax-tables update stopped without changing anything.\n\n**Why:** ${e.message ?? e}\n\nNest Egg keeps using the figures it already has. If a CRA page changed its layout, update.mjs needs a small fix; otherwise this closes itself on the next good run.\n`);
    console.error(`problem: ${e.message ?? e}`);
    if (!(e instanceof Problem)) console.error(e);
    process.exitCode = 1;
    return status;
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('update.mjs')) await run();
