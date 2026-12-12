# Client IP

Every per-IP rate limit in the backend — sign-in, device sign-in, email codes,
password attempts, feedback, crash reports — keys on the address
`CLIENT_IP_SOURCE` says a request came from. The wrong value is not a small
mistake in either direction:

- **Too few hops** (including `socket` behind a proxy) and every request looks
  like it came from that proxy, so all users share one bucket: 20 sign-ins an
  hour for the whole installation, one password-attempt budget, one email-code
  budget.
- **Too many hops** and the address read is not the one a proxy wrote, so a
  caller can pick its own by prepending to `X-Forwarded-For`.

Before this setting existed, the backend preferred `CF-Connecting-IP` and then
the right-most `X-Forwarded-For` entry, which any caller could forge. Setting it
is now mandatory for a backend that is not reached directly.

## Values

| Value                  | What the backend reads                               |
| ---------------------- | ---------------------------------------------------- |
| `socket` (the default) | The TCP peer. Every forwarding header is ignored.    |
| `cloudflare`           | `CF-Connecting-IP`, which only Cloudflare sets.      |
| `forwarded:<N>`        | The Nth address from the right of `X-Forwarded-For`. |

`forwarded:<N>` counts from the **right** because each proxy appends the address
of the connection it accepted, so the entry the proxy closest to the backend
wrote is rightmost and anything a caller prepended sits to its left. N is the
number of proxies between the client and the backend.

An unrecognised value stops the backend at startup. It does not fall back, so a
typo cannot quietly leave you on the previous behaviour.

## Which value for which setup

| Setup                                                             | Value                                                           |
| ----------------------------------------------------------------- | --------------------------------------------------------------- |
| Reached directly, nothing in front                                | `socket` (the default)                                          |
| Compose with a reverse proxy you run yourself                     | `forwarded:1`, plus one per additional proxy                    |
| Helm chart, ingress-nginx with its default settings               | `forwarded:1` (the chart default)                               |
| Helm chart, another cloud load balancer in front of ingress-nginx | count both hops: commonly `forwarded:2`                         |
| A Google Cloud HTTP(S) load balancer in front                     | `forwarded:2` — it appends the client and its own entry         |
| Cloudflare in front of the backend                                | `cloudflare`                                                    |
| Railway                                                           | `forwarded:1` — the value `deploy/railway` sets; see its README |

The counts for ingress-nginx and for a Google Cloud HTTP(S) load balancer come
from those products' documented behaviour (ingress-nginx with default settings
replaces the header with the address that reached it; the Google LB appends its
own entry after the client's). **Railway's edge is not documented here to that
level of certainty** — `forwarded:1` is what the template ships, and an operator
should confirm it against the header their backend actually receives, as below.

## Keep the backend out of everything's reach

No value here makes a forwarding header trustworthy by itself; each only says
which hop to read. Under `forwarded:<N>` — including the chart default,
`forwarded:1` — any workload that can reach the backend directly, bypassing the
ingress or proxy, can send `X-Forwarded-For` itself and choose its own address,
and with it a fresh bucket per request. Under `cloudflare` the shape is the same:
`CF-Connecting-IP` is Cloudflare's only because nothing else can reach the
origin.

So the value and the network have to agree. Admit only the ingress controller (or
your proxy) to the backend's port — a `NetworkPolicy` in Kubernetes, a security
group or firewall rule elsewhere — and otherwise treat the backend as private.
Without that, `forwarded:<N>` is a documented bypass rather than a limit.

## Counting the hops for your setup

Do not guess; look. Log one request's `X-Forwarded-For` at the backend — or have
a rate-limited endpoint answer it and read the bucket key — and count entries
from the right: the first N are the proxies you run, and the one after them is
the client. Set N to that count.

Check both directions after changing it:

- Two different clients must land in **different** buckets (otherwise N is too
  low, and everyone is sharing one).
- A request with a made-up left-hand entry in `X-Forwarded-For` must land in the
  **same** bucket as the same client without it (otherwise N is too high, and a
  caller is choosing its own address).

## Upgrading

If you upgraded and left `CLIENT_IP_SOURCE` unset with a proxy in front, the
symptom is not an error: rate limits simply apply to everyone at once, so
sign-ins start failing with "too many attempts" for the whole installation. Set
the value from the table above and restart the backend. See
[deploy/helm/README.md](../deploy/helm/README.md),
[deploy/compose/README.md](../deploy/compose/README.md) and
[deploy/railway/README.md](../deploy/railway/README.md) for where each of those
sets it.
