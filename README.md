# Nest Egg tax tables

Canadian income tax figures used by the Nest Egg app's RRSP & TFSA page. The app downloads
`tax-tables.json` from here about once a week and uses it only if it is newer than the copy built
into the app **and** passes every check (all 13 provinces and territories, sensible rates, brackets in
order). Nothing about the person using the app is sent; this repo holds public figures only.

## What's inside

- Federal and provincial/territorial income tax brackets, basic personal amounts and credit rates
- Ontario surtax and health premium, and the federal Quebec abatement
- RRSP dollar limits (1991 onward) and TFSA annual limits (2009 onward)

Sources are listed in the file's `sources` field: mainly the CRA's yearly rate table and its
RRSP/TFSA limits page, plus TaxTips.ca for basic personal amounts, Quebec and Ontario details.

## How it stays current (automatic)

A scheduled GitHub Action (`.github/workflows/update.yml`) runs `update.mjs` every Monday from November
to March, when new tax years and limits come out, and on the 1st of each month the rest of the year.
It reads three official pages:

- CRA, *Current year tax rates and income brackets* (federal and the 12 other provinces and territories)
- CRA, *MP, DB, RRSP, DPSP, ALDA, TFSA limits and YMPE* (RRSP and TFSA dollar limits)
- Revenu Québec, *Income tax rates* (Quebec). Its site shows automated readers a bot check, which the
  updater never tries to get past; when that happens it reads Quebec's brackets and basic personal amount
  from TaxTips.ca (*Quebec tax rates*) instead.

Figures those pages don't list (basic personal amounts, Ontario surtax thresholds, phase-outs) are
carried forward from the year before and indexed by how much that province's own brackets moved. If
Quebec hasn't published yet, its figures are an estimate (noted in the file's `estimated` field) until
Revenu Québec does.

Nothing is published unless every check passes: all 13 provinces and territories present, rates between
3% and 40%, no rate jumping more than 3.5 points, thresholds moving no more than they plausibly can, past
RRSP/TFSA limits never changed. If something looks wrong, the run changes nothing and opens an issue
here; the apps keep using the figures they have. The issue closes itself after the next good run.

`status.json` records the last run (and its commit keeps GitHub from pausing the schedule).
`node selftest.mjs` checks the updater offline; it also runs on every change to the updater.

Run it by hand: **Actions → Update tax tables → Run workflow**.

Format: `schema` 1. Brackets are `[top of bracket in dollars, rate]`, with `null` as the top of the last
bracket. Amounts are in dollars; rates are fractions (0.205 = 20.5%).

These figures are for estimates only and are not tax advice.

## Signature

Every published `tax-tables.json` comes with `tax-tables.json.sig`, an Ed25519 signature over the file's exact bytes,
made by `sign.mjs` with the repository secret `TABLES_SIGNING_KEY`. Alder Wealth has the public key built in and ignores
a file whose signature doesn't check out. Public key (base64, raw 32 bytes): `DXx0Z8uYTJeLWrVJivLvzObqclsYaPhlvBmkFH9y5JI=`
