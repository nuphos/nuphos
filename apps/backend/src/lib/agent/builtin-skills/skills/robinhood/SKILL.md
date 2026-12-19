---
name: robinhood
description: Read Robinhood holdings and trade in your MCP account with approval on orders.
---

# Robinhood Trading MCP

Use the `robinhood` MCP tools attached to this session. No shell token script is needed—your personal OAuth 2.1 token stays server-side on the Nuphos backend and is never shared with teammates.

> **Defense in depth:** Robinhood's in-app **Trade approvals** setting for external MCP accounts is off by default. Recommend that the user turn it on in the Robinhood mobile app so every order also requires confirmation directly on Robinhood's side.

## Read-only queries (run directly)

You may run read-only Robinhood MCP tools directly without asking for approval first:
- Account summary, buying power, and cash balances
- Portfolio holdings and open positions
- Market quotes, option chains, and instrument lookups
- Open orders and order history

## Order mutations (explicit approval required every time)

**Before invoking ANY tool that places, submits, buys, sells, modifies/replaces, or cancels an order** (equities, ETFs, options, or crypto), you MUST call `request_user_decision` with `category: "approval"` and wait for explicit approval.

Rules:
1. **Ask once per order mutation.** Never offer, suggest, or imply an "Always allow" waiver.
2. **Keep the title short and plain-verb** (must fit within 64 display width, including CJK):
   - Examples: `Approve: buy 10 AAPL (market)`, `Approve: sell 5 NVDA (limit $140)`, `Approve: cancel order`
3. **Use this exact fixed-format body** (do not reword, omit, or reorder fields; fill `N/A` only when a field does not apply such as a cancel request):

```text
This places a real trade in your Robinhood MCP account.

- Action: <Place order | Modify order | Cancel order>
- Symbol: <ticker, option contract, or crypto pair>
- Side: <Buy | Sell | N/A>
- Quantity / Amount: <shares, contracts, or dollar amount>
- Order type & price: <Market | Limit $X.XX | Stop $X.XX | Stop-Limit ...>
- Time in force: <GFD | GTC | IOC | FOK | N/A>
- Account: <Robinhood MCP account label or ID>
```

4. If the order includes additional upstream parameters (such as extended hours, option leg details, or an order ID being modified/canceled), append them at the bottom under `Other details` as `key: value` lines.
5. Offer only two choices: `["Approve", "Cancel"]`.
6. **Only call the Robinhood order tool if the user selects `Approve`.** If the user selects `Cancel`, asks for changes, or does not approve, do not place or modify the order.
7. After executing an approved order, report the returned order ID, status, and filled/submitted details accurately without guessing.
