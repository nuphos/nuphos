---
name: piloterr
description: "Look up companies, people, search results and web pages with a Piloterr key from the Nuphos Vault."
---

# piloterr

## Session isolation

Keep CLI credentials and settings inside the current session's `HOME` (`NUPHOS_SESSION_HOME`) and respect the supplied CLI config environment variables. Do not copy another session's or the runtime owner's credentials. Without `NUPHOS_SESSION_HOME`, CLI defaults may use shared runtime configuration; be aware of the affected scope.

Changing runtime-global settings is possible, but strongly discouraged unless the user understands the impact on other sessions and explicitly requests it. Explain the shared scope first; do not unset session isolation variables, write to the runtime owner's home, use a shared OS credential store, or modify shared shell startup files as routine setup. This is configuration isolation, not an OS security boundary.

Use this skill when the user wants public data about a **company, a person, a product or a web page**,
for example to brief someone before a sales call, enrich a lead, check what a prospect's site runs on,
read a page that needs JavaScript, or run a web search with a chosen country and language. It calls
the **Piloterr** API with an API key the user keeps in their Nuphos Vault.

> **Every call spends the user's Piloterr credits** (1 to 3 per call, listed below; `/v2/usage` is
> free). Errors are free, except `404`, which costs the same as a result. Make the calls the request needs, not one per row of a large list, unless the user asked for
> that list and knows how many calls it takes. All calls are `GET` and change nothing on any site.

## Setup

The Piloterr API key is a **Nuphos Vault** item, not a connector: Nuphos never stores it. The user
adds it once under Settings → Vault (an item whose value is the API key from piloterr.com, for
example named `piloterr`) and shares it with a registered computer. A cloud sandbox with no registered computer cannot read Vault; that is a deliberate access boundary, so do not look for a workaround. Then:

```bash
# 1. vault_list {device} lists the items shared with that computer (never values). `device` is the
#    same selected computer ID local_exec takes.
# 2. vault_get {device, owner, item} writes the value to a file only that computer's OS user can
#    read and returns its path ON THAT COMPUTER. It never returns the value.
# 3. Run everything below on that computer through local_exec with the same `device` (or in your
#    own shell only when you are running on it).
KEY_FILE=<path from vault_get>

# Never put the key on a command line: curl reads the header from a file descriptor.
pt() {
  # usage: pt <path> [--data-urlencode 'name=value' ...]   (GET only)
  local path="$1"; shift
  curl -sS --fail-with-body -G "https://api.piloterr.com${path}" \
    -H @<(printf 'x-api-key: %s\n' "$(tr -d '\r\n' < "$KEY_FILE")") \
    -H 'Accept: application/json' "$@"
}

pt /v2/usage    # free: plan, credits used and left, renewal date, rate limit
```

If `vault_list` shows no Piloterr item, or `vault_get` says the computer is not enrolled or the item
is not shared with it, tell the user exactly that and stop: do not ask them to paste the key.
Never print the key or the file's contents.

## Endpoints

Pass the input in `query` with `--data-urlencode`: a name, domain, URL, ID or keyword, as listed.
Responses are JSON; select the fields you need with `jq` instead of pasting whole responses.

**Companies and people**

| Path | Input in `query` | Returns | Credits |
| --- | --- | --- | --- |
| `/v2/linkedin/company/info` | company page slug, URL or ID (or `domain=`) | industry, headcount, HQ, locations, description | 1 |
| `/v2/linkedin/profile/info` | username or public profile URL | headline, location, experience, education | 1 |
| `/v2/crunchbase/company/info` | company URL or name (or `domain=`) | founding date, headcount, funding, investors | 2 |
| `/v2/crunchbase/people/info` | person URL or name | career, investments, board seats | 2 |
| `/v2/trustpilot/company/info` | company domain or Trustpilot URL | trust score, reviews count, contact details | 1 |
| `/v2/glassdoor/company/info` | Glassdoor URL or employer ID | rating, size, revenue, industry | 2 |
| `/v2/g2/product/info` | G2 product URL | rating, pricing, alternatives, reviews | 2 |
| `/v2/similarweb/domain` | domain | monthly visits, bounce rate, country ranks | 2 |
| `/v2/github/user/info` | username | bio, company, location, repositories | 1 |

**Websites**

| Path | Input in `query` | Returns | Credits |
| --- | --- | --- | --- |
| `/v2/website/technology` | URL | CMS, frameworks, analytics, CDN, hosting | 1 |
| `/v2/website/email_phone_extractor` | URL (optional `country_code`) | emails, phone numbers, social profiles found on the site | 1 |
| `/v2/website/antibot` | URL | which anti-bot protection the site uses | 1 |
| `/v2/website/crawler` | URL | page HTML, plain HTTP, no JavaScript | 1 |
| `/v2/website/rendering` | URL (optional `wait_in_seconds`, `wait_for`, `block_ads`) | page HTML after JavaScript runs | 2 |
| `/v2/website/webunlocker` | URL | page HTML through anti-bot protections (approved domains) | 3 |

To read a page, start with `crawler`. If the text is empty or only shows a loading screen, use
`rendering`; if you get a block page or captcha, use `webunlocker`. Not sure: `antibot` first.

**Search**

| Path | Input in `query` | Credits |
| --- | --- | --- |
| `/v2/google/search`, `/v2/google/news`, `/v2/google/images`, `/v2/google/videos`, `/v2/google/shopping` | keywords (`gl` country, `hl` language, `page`, `num`) | 1 |
| `/v2/google/maps` | business name or keyword | 3 |
| `/v2/google/jobs` | keywords | 1 |
| `/v2/bing/search`, `/v2/brave/search`, `/v2/duckduckgo/search`, `/v2/yahoo/search` | keywords (`page`, country and language) | 1 |

**Social, jobs and products**

| Path | Input in `query` | Credits |
| --- | --- | --- |
| `/v2/linkedin/post/info`, `/v2/linkedin/job/info` | post or job URL | 1 |
| `/v2/linkedin/job/search` | use `keyword=` (plus filters such as `geo_id`, `job_type`, `page`) | 1 |
| `/v2/instagram/user/info`, `/v2/instagram/post/info`, `/v2/pinterest/user/info` | username or URL | 1 |
| `/v2/x/profile/info`, `/v2/x/post/info` | username or post URL | 2 |
| `/v2/indeed/job/search`, `/v2/indeed/job/info` | keywords, search URL or job URL | 2 |
| `/v2/amazon/search`, `/v2/amazon/product`, `/v2/amazon/product/offer` | keywords or ASIN (`domain=fr`, `de`, `co.uk`… for another marketplace) | 1 |
| `/v2/ebay/search`, `/v2/ebay/product` | keywords, item ID or URL | 3 |
| `/v2/walmart/*`, `/v2/target/*`, `/v2/bestbuy/*`, `/v2/aliexpress/*` (`search`, `product`) | search URL or product URL | 2 |
| `/v2/yelp/search`, `/v2/yelp/business`, `/v2/yelp/reviews` | search URL, business URL or ID | 2 |
| `/v2/zillow/search`, `/v2/zillow/property` | search or property URL | 3 |

```bash
pt /v2/linkedin/company/info --data-urlencode 'domain=stripe.com' | jq 'keys'   # then pick fields
pt /v2/website/technology --data-urlencode 'query=https://example.com'
pt /v2/google/search --data-urlencode 'query=nuphos' --data-urlencode 'gl=fr' --data-urlencode 'hl=fr'
```

The full list of endpoints and parameters is at https://www.piloterr.com/library.

## Errors

Errors come back as JSON with an `error` message; tell the user what it says.

- `401` with "Invalid API Key", or a key that is inactive or expired: ask the user to check the Vault item.
- `401` with "Rate limit exceeded: …": the plan's per-second limit. Wait a few seconds and retry once.
- `401` with "Rate limit exceeded for the API key: quota …": a daily, weekly or monthly cap set on the key. Do not retry; tell the user.
- `402`: no credits left or an unpaid invoice. Show `/v2/usage` and stop.
- `403`: the endpoint is not on the user's plan, or the account is deactivated. Do not retry.
- `400`: the input is wrong. Fix it rather than retrying.
- `404`: nothing found for that input. Treat it as an empty result; it was charged, so do not retry the same input.
- `500` or `503`: retry once after a pause. For a page fetch, try the next engine instead.
