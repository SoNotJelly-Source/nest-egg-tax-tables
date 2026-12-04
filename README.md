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

## Updating

1. In the app's repo, edit `shared/tax-tables.ts`: add the new year under `years`, update the limits,
   and set `published` to today's date.
2. Run `npm test` there.
3. Run `npm run tax-tables -- <path to this repo>` and commit and push here.

Format: `schema` 1. Brackets are `[top of bracket in dollars, rate]`, with `null` as the top of the last
bracket. Amounts are in dollars; rates are fractions (0.205 = 20.5%).

These figures are for estimates only and are not tax advice.
