// `node selftest.mjs`: checks update.mjs without the internet. It renders pretend CRA / Revenu Québec pages
// from tax-tables.json (same markup as the real ones), then makes sure that:
//   • reading them back changes nothing,
//   • a new year is added with sensible indexed figures, and Quebec's estimate is replaced once it publishes,
//   • typos, missing provinces and layout changes are refused instead of published.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build, checkAgainst, checkLimits, parseLimits, parseQuebec, parseRates, validate } from './update.mjs';

const base = JSON.parse(readFileSync('tax-tables.json', 'utf8'));
const latest = Object.keys(base.years).sort().at(-1);
const NAMES = { federal: 'Federal', AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick', NL: 'Newfoundland and Labrador',
  NT: 'Northwest Territories', NS: 'Nova Scotia', NU: 'Nunavut', ON: 'Ontario', PE: 'Prince Edward Island', SK: 'Saskatchewan', YT: 'Yukon' };
const fmt = (n) => '$' + n.toLocaleString('en-US');
const pctS = (r) => `${+(r * 100).toFixed(4)}%`;

function ratesPage(yearTables, year, spoil = (b) => b) {
  const table = (code, brackets) => {
    let from = 0;
    const rows = spoil(structuredClone(brackets), code).map(([top, r]) => {
      const row = `<tr><td>${from === 0 ? '$0' : fmt(from) + '.01'}</td><td>${top === null ? 'unlimited' : fmt(top)}</td><td>${pctS(r)}</td></tr>`;
      from = top ?? 0; return row;
    }).join('');
    return `<details><summary>${NAMES[code]}</summary><table><caption class="wb-inv">${NAMES[code]} rate: ${year}</caption><thead><tr><th>from</th><th>up to</th><th>is taxed at</th></tr></thead><tbody>${rows}</tbody></table></details>`;
  };
  const provs = Object.keys(NAMES).filter((c) => c !== 'federal');
  return `<!-- <h2>${year + 1} tax rates</h2> --><h2>Federal rate for ${year}</h2>${table('federal', yearTables.federal.brackets)}` +
    provs.map((p) => table(p, yearTables.provinces[p].brackets)).join('') + '<p>Quebec: Refer to Revenu Québec</p>';
}
const limitsPage = (t) => `<table><tr><th>Year</th><th>MP limit</th><th>RRSP&nbsp;dollar limit</th></tr>${Object.entries(t.rrspLimits).reverse().map(([y, v]) => `<tr><td>${y}</td><td>-</td><td>${fmt(v)}</td></tr>`).join('')}</table>` +
  `<table><tr><th>Year</th><th>TFSA dollar limit</th><th>ALDA dollar limit</th></tr>${Object.entries(t.tfsaLimits).reverse().map(([y, v]) => `<tr><td>${y}</td><td>${fmt(v)}</td><td>n/a</td></tr>`).join('')}</table>`;
const qcPage = (year, brackets) => `<h1>Income tax rates for ${year}</h1><table><tr><th>Taxable income</th><th>Rate</th></tr>${brackets.map(([top, r], i) =>
  `<tr><td>${i === 0 ? `${fmt(top)} or less` : top === null ? `More than ${fmt(brackets[i - 1][0])}` : `More than ${fmt(brackets[i - 1][0])} but not more than ${fmt(top)}`}</td><td>${pctS(r)}</td></tr>`).join('')}</table>`;

const run = (rates, limits, qc, current = base) => {
  const r = parseRates(rates), l = parseLimits(limits), q = qc ? parseQuebec(qc) : null;
  const { tables, prevYear } = build(current, r, l, q);
  checkAgainst(current.years[prevYear], tables.years[String(r.year)], String(r.year));
  checkLimits(current, tables);
  tables.published = '2099-01-01T00:00:00Z';
  validate(tables);
  return tables;
};
const Y = Number(latest);
const cur = base.years[latest];
const strip = (t) => JSON.stringify({ ...t, published: '', estimated: undefined });

// 1. Today's pages → nothing changes.
assert.equal(strip(run(ratesPage(cur, Y), limitsPage(base), qcPage(Y, cur.provinces.QC.brackets))), strip(base), 'round trip');

// 2. Next year, everything indexed 2.5%; Quebec not out yet, then out.
const up = (b) => b.map(([t, r]) => [t === null ? null : Math.round(t * 1.025), r]);
const nextYear = { federal: { brackets: up(cur.federal.brackets) }, provinces: Object.fromEntries(Object.entries(cur.provinces).map(([p, j]) => [p, { brackets: up(j.brackets) }])) };
const lim = structuredClone(base); lim.rrspLimits[String(Y + 3)] = lim.rrspLimits[String(Y + 2)] ?? 40000; lim.tfsaLimits[String(Y + 1)] ??= 7500;
const a = run(ratesPage(nextYear, Y + 1), limitsPage(lim), qcPage(Y, cur.provinces.QC.brackets));
assert.ok(a.years[String(Y + 1)], 'new year added');
assert.ok(a.estimated?.[0]?.includes('Quebec'), 'Quebec marked as an estimate');
assert.ok(Math.abs(a.years[String(Y + 1)].federal.bpa / cur.federal.bpa - 1.025) < 0.002, 'BPA indexed');
const b = run(ratesPage(nextYear, Y + 1), limitsPage(lim), qcPage(Y + 1, up(cur.provinces.QC.brackets)), a);
assert.deepEqual(b.years[String(Y + 1)].provinces.QC.brackets, up(cur.provinces.QC.brackets), 'Quebec replaced once published');
assert.equal(b.estimated, undefined, 'estimate note cleared');

// 3. Things that must be refused.
const refuse = (why, fn) => assert.throws(fn, Error, why);
refuse('rate typo', () => run(ratesPage(cur, Y, (br, code) => (code === 'ON' ? br.map(([t, r], i) => [t, i === 1 ? r / 10 : r]) : br)), limitsPage(base), null));
refuse('threshold typo', () => run(ratesPage(cur, Y, (br, code) => (code === 'BC' ? br.map(([t, r], i) => [i === 0 ? t * 10 : t, r]) : br)), limitsPage(base), null));
refuse('missing province', () => run(ratesPage(cur, Y).replace(/<details><summary>Manitoba[\s\S]*?<\/details>/, ''), limitsPage(base), null));
refuse('layout changed', () => run('<html><body><p>We have moved</p></body></html>', limitsPage(base), null));
refuse('mixed years', () => run(ratesPage(cur, Y).replace('Alberta rate: ' + Y, 'Alberta rate: ' + (Y + 1)), limitsPage(base), null));
refuse('limits changed history', () => { const l2 = structuredClone(base); l2.rrspLimits['2010'] = 99999; return run(ratesPage(cur, Y), limitsPage(l2), null); });

console.log('selftest: all good');
