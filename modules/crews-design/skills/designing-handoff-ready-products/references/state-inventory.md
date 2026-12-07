# State inventory

Build this table before drawing. Every cell is a labelled frame or "N/A: reason". A blank cell blocks handoff.

## Axes
1. **Surfaces**: every page, tab, filter, modal, sheet, popover, menu, toast, email/push the flow sends.
2. **User states**: signed out; new (no money, no history); funded, no activity; active; heavy (many items, long names, big numbers); someone else viewing (public profile); restricted (unsupported country, KYC pending, limits).
3. **Devices**: web 1440 (check 1280) and phone 390 × 844. Same states on both.
4. **Overlays**: each modal/sheet and each step inside it.
5. **Edges**: loading, empty, error (network, validation, provider declined), offline, pending, partly done (partly filled order), expired, closed, settled, reversed, insufficient balance, wrong network, minimum not met, first-time vs returning (skip KYC for returning).
6. **Domain edges**: list the ones this product has. Money between people: partial payment, disputed amount, friend never pays, rounding, refunds, admin leaves the group. Trading: unfilled orders, closed or settled markets. Ask: what can be half-done, late, wrong, reversed or shared?

## Rules
- **Label scheme**: one letter per surface family + number, written on every frame (A1 add funds, B2 crypto path, H1 front page, P1–P15 profile web, F1–F17 profile phone, R1 rules, K1 category web, C1 category phone). Fix files and PRs quote these labels.
- **Symmetry**: paired flows offer the same options (deposit ↔ withdraw tokens and chains; follow ↔ unfollow; buy ↔ sell).
- **Prerequisites**: each state has one primary action the user can do now. If they need money first, the action is "Add cash", and nothing else asks them to trade.
- **Every number labelled**: chance of Yes, cash, portfolio, points.
- **Real content**: real names, prices, chain logos, long and short titles. No lorem ipsum; sample data is marked as sample in the handoff.
- **Waiting states**: anything not instant (order fills, deposits, withdrawals, payouts) has a visible waiting state and an end state (example: limit orders that have not filled, "settling").

## Check script (any format)
Count surfaces × states × devices; count frames; list missing cells. Output must show zero missing before step 6.
