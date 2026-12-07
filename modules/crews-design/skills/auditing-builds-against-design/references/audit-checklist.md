# Audit checklist

Run sections A and B on every audit, before any visual check. Write each finding as: surface, state (signed out/in, web/phone), the exact live text or number, the URL.

## A. Consistency: one fact, one value, everywhere
Build a small table per fact: rows = screens, columns = the value shown. Any difference is a finding.
- Same item, different numbers: list card vs detail page vs order ticket vs header vs widget. (Seen: card 19%, ticket "Yes 30.0% / No 92.0%", which adds to 122%.)
- Same number, different meaning: does "74%" mean Yes on one card and No on the next? Is the colour tied to the side or to the value?
- Counts: tab badge vs filter chip vs "See all N" vs section count.
- Formats: time ("Sat 5:30 PM" vs "Starts in 10h"), money, decimals ("132.0×" vs "132×"), rounding (47.9% vs 48%).
- Labels: every big number says what it is ("chance of Yes", "Portfolio", "Cash").
- Layout system: the same container width and header alignment on every page.
- First paint: do numbers change a second after load (stale cache vs live store)?

## B. Trust and truth
- Copy that promises a feature the build cannot do yet ("pay by card" while card is "Coming soon").
- Demo, seed or placeholder data shown as real (traders with P&L and followers while the leaderboard is empty).
- Finished or closed items still on sale (game over, still "LIVE" at 100% / 0%, "pays 0.99×").
- Fake defaults: items with no data showing a made-up value (50% / 50% on markets with no trades).
- User-only items shown before sign-in ("Your positions", "You earn 25% now", "0 Points").
- Contradicting rules or numbers in copy ("up to 50%" vs "10%" vs "25%").
- Actions offered that make no sense in this state (share a "+$0.00" profit card; market cards for a user with $0 who must add cash first).
- Two paths that do the same thing with different names ("Deposit crypto" and "From your wallet").

## C. States
For each surface: empty, new user, funded but inactive, active, loading, error, closed/expired, settled, and the public view of a private page. Check the build has each, and that each state has exactly one clear next action.

## D. Lists, tabs and filters
- Every tab has content; empty tabs are hidden.
- Duplicates (same title and same end date) are merged.
- Near-duplicates are grouped (ladders: one card per asset and time, rows = levels).
- Items about to expire or with almost no activity are hidden, flagged or sorted last.
- Section order makes sense (live items first).
- Raw codes have display names ("CL" → "Crude oil (CL)").
- Phone pages stay short: a few items per section, then "All N ›".

## E. Detail pages and actions
- The main action is reachable without scrolling on phone (sticky bar).
- Charts open on a useful range (not 5 seconds of LIVE data).
- Outlier rows (order book) do not dominate.
- Headers: nothing overlaps (logos over text).

## F. Design match
Layout, copy, colours, type, spacing against the design boards. Report only what a user would notice. These are mostly P2.

## G. Technical
Console errors (CSP blocks, CORS, 401s), broken images or logos, horizontal scroll on phone, text cut off ("$80,0…").

## H. Better than design (KEEP)
List what the build does better than the design: real logos, real data, filter chips with counts, smart empty states, helpful tips. Recommend copying it back into the design file.

## Domain pack: trading, prediction and money apps
- The headline probability is always "chance of Yes", green ≥ 50%, red < 50%. Never the leading side.
- The buy button shows the same price as the card (midpoint). The fill price appears only after an amount, as "your average price".
- Live events show score and clock. Finished events lock: FINAL, result, "settling", no buy buttons.
- Markets with no trades: "New · no trades yet", buttons "set a price". Thin markets (under the owner's threshold) get a chip and sort last.
- Markets closing in minutes are not listed; buttons lock shortly before close.
- "Moving now" style rows: skip items close to expiry and thin items (they drift to 0/100 and are not news); label the number; titles are Yes questions.
- Deposit and withdraw copy matches what is switched on. Never show invented trader stats, volumes or followers.

## Priority
- P0: money or trust (wrong prices, sure-loss trades, fake data, false promises, fake defaults).
- P1: wrong or confusing (semantics, duplicates, missing states, counts, formats, phone reachability).
- P2: polish (alignment, logos, truncation, console noise without user impact).
