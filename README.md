# DeblockWeb

DeblockWeb is a **web proxy browser** hosted on Cloudflare Workers. It opens in a browser tab and provides its own interface (tabs, address bar, toolbar, home page, settings) for visiting sites through a proxy.

- Public instance: https://web.deblock-studios.workers.dev
- Author: [Deblock Studios](https://deblock-studios.vercel.app)
- Code: a Cloudflare Worker with no runtime dependencies.

## What the project does

- **Browser interface**: tabs, back / forward / reload / home buttons, integrated address bar, home page (new tab) with bookmarks and favicons, settings panel, 4 themes (dark, light, AMOLED night, ocean).
- **Anonymization**: IP address, raw cookies, referrer and browser headers are never sent to visited sites. Each site only sees its own cookies.
- **Ad and tracker blocker** (optional, enabled by default): built-in list + EasyList, cosmetic hiding, 451 page for navigations to a blocked domain.
- **Discretion**: neutral tab title ("Workspace"), neutral paths (`/`, `/notes`, `/cours`, `/docs`, `/espace`...), empty favicon, `robots.txt` with `Disallow: /`, Panic button (Ctrl+Shift+X).
- **Clear error pages**: actual HTTP code, requested URL, technical detail.


## Proxy architecture

### Principle: mirror path

Each visited site is served under a mirror path:

```
https://web.deblock-studios.workers.dev/_p/https/example.com/folder/page.html?x=1
                                     ^^^^ ^^^^^ ^^^^^^^^^^^
                                     /_p/ protocol  host + original path
```

Since the original path is kept as is, relative URLs (`img/x.png`, `./chunk.js`, `../a`) resolve **natively** in the browser, without having to rewrite JavaScript.

### Request processing

1. `handleRequest` (in `src/worker.js`):
   - neutral home paths → interface page (`HOME_PAGE`);
   - `/favicon.ico`, `/robots.txt` → neutral responses;
   - `/_p/...` → `proxyRequest` to the target;
   - otherwise → `rescueTarget` safety net (a URL that "leaked" to our domain is attached to the current site via the `dweb_origin` cookie and then re-launched in the proxy), otherwise 404.
2. `proxyRequest`:
   - URL validation, blocking of internal / local addresses (anti-SSRF);
   - adblock: a listed domain is never contacted (204 for a subresource, 451 page for a navigation);
   - `buildOutgoingHeaders`: removes all personal or proxy-specific headers (`cookie`, `referer`, `origin`, `cf-*`, `x-forwarded-*`, `sec-fetch-*`, `sec-ch-*`...), then rebuilds `Referer` / `Origin` to the target's real URL and `Cookie` with only the site's cookies;
   - `fetch(..., { redirect: 'manual' })` (or optional outbound tunnel via `PROXY_URL`: HTTP CONNECT, SOCKS5, SOCKS4);
   - 3xx redirects: `Location` rewritten to proxy URL, redirect cookies preserved;
   - HTML: `rewriteHtml` rewrites URL attributes (`href`, `src`, `action`, `srcset`, forms, `style`, `<style>` tags, `<meta refresh>`...), removes CSP / `integrity` / `ping`, injects the target (`<meta name="deblockweb-target">`), the anti-ad CSS and the `BOOTSTRAP` script;
   - CSS: `rewriteCssUrls` rewrites `url()` and `@import`;
   - everything else (JS, images, fonts, JSON, streams) is relayed as is.
3. `BOOTSTRAP`, injected into each HTML page, patches client-side: `fetch`, `XMLHttpRequest`, `window.open`, `target=_blank` (opens a new DeblockWeb tab), `history.pushState` / `replaceState`, `location.assign` / `replace`, `Element.setAttribute`, the `src` / `href` / `action` setters..., `navigator.sendBeacon`, `serviceWorker.register` and `document.cookie` (per-site cookie isolation).

### Cookies

- Cookies set by a site are renamed `wp_<host>__<name>` (host without special characters) and `Path=/`.
- `Domain` attributes are removed, `SameSite=None` without `Secure` becomes `Lax`.
- On sending, only the target site's cookies are extracted and sent back under their original names.
- `document.cookie` is filtered client-side by the same prefix.
- `dweb_origin` (HttpOnly) remembers the current site for `rescueTarget`; `dweb_ab` (1/0) holds the adblock setting.

### Ad blocker

- Built-in list (major ad networks and trackers) + EasyList loaded in background then cached in the isolate.
- Only network rules `||domain^` / `||domain` without options or path are kept (no risk of breaking a site).
- Cosmetic rules `##selector` converted to `display:none!important` (filtered selectors).
- Setting: `ADBLOCK=off` (environment variable) or `dweb_ab=0` cookie (checkbox in settings).

### Configuration

| Variable / secret | Role |
| --- | --- |
| `ADBLOCK` | `off` to disable the blocker on the Worker side |
| `ADBLOCK_LIST` | URL of another list in EasyList format |
| `PROXY_URL` | Optional outbound proxy (`http://...`, `socks5://...`, `socks4://...`) |
| `PROXY_FALLBACK` | `1` to allow a direct fallback if the outbound proxy fails |

## Deploy

Prerequisites: Node.js 18+ and a Cloudflare account.

```bash
npx wrangler deploy
```

`wrangler.toml` defines the Worker name (`web`), the entry point (`src/worker.js`), the compatibility date and the rule that imports the interface files as text.

For local development:

```bash
npx wrangler dev --local --port 3000
```

No database, no storage, no third-party resources required.

## Known limitations

- **Cloudflare sees your IP address**: the Worker runs on Cloudflare, which remains the host and may log connections. An outbound proxy (`PROXY_URL`) moves the exit but not the entry.
- **Sites hostile to data centers**: captchas, 403 / 419 / 429 (Google, Reddit, Hacker News, Leboncoin, Stack Overflow, Ecosia...) or anti-bot 202 responses (Amazon, Booking). Blocking comes from the site, not the proxy.
- **`Cf-Worker` header**: Cloudflare adds `Cf-Worker: deblock-studios.workers.dev` to outgoing requests; the Worker cannot remove it.
- **No WebSockets** (live chat, online games), **no DRM** (Netflix, Spotify...), **payments** often refused.
- **Browser fingerprint**: time, language (`fr-FR`), screen size and browser characteristics may still allow recognition. The User-Agent is set by the Worker (generic desktop or mobile), not randomized.
- **JavaScript not rewritten**: `BOOTSTRAP` covers common cases, but some very specific scripts (Web Workers, Service Workers, dynamic `import()`, non-patchable `Location`) may fail.
- **No custom neutral domain**: the address `web.deblock-studios.workers.dev` remains visible in the browser bar and in history.
- **Downloads**: relayed when the browser allows, with no guarantee for large files.

## Repository structure

```
README.md            this file
wrangler.toml        Worker configuration (name, entry point, rules)
docs/VEILLE.md       monitoring of comparable projects
src/
├── worker.js        entry point: routing (home, favicon, /_p/, fallback)
├── ua.js            User-Agent, /_p/ prefix, header lists
├── proxy.js         proxy request, headers, cookies, rewriting, errors
├── upstream.js      optional outbound proxy (HTTP CONNECT, SOCKS4, SOCKS5)
├── adblock.js       ad and tracker blocker
├── bootstrap.js     script injected into each proxied page
└── ui/
    ├── home.html    interface structure (home page)
    ├── style.css    themes and layout
    └── client.js    interface logic (tabs, address bar...)
```

The files `home.html`, `style.css` and `client.js` are imported as text by Wrangler (`Text` rule in `wrangler.toml`) then assembled into the `HOME_PAGE` constant.
