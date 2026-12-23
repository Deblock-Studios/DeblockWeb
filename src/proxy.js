import { BOOTSTRAP } from './bootstrap.js';
import { adblockOnFor, getAdblock, isBlockedTarget, injectAdBlockCss } from './adblock.js';
import { readProxyConfig, proxyViaSocket } from './upstream.js';
import { USER_AGENT, pickUserAgent, PROXY_PREFIX, STRIPPED_HEADERS } from './ua.js';

// En-têtes du navigateur qui ne doivent JAMAIS partir vers le site visité :
// adresse IP réelle, domaine/chemin du proxy, cookies bruts, indices réseau.
const DROP_REQUEST_HEADERS = [
  'host', 'connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'accept-encoding', 'referer', 'origin', 'cookie',
  'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'x-forwarded-server',
  'forwarded', 'via', 'x-real-ip', 'true-client-ip', 'cdn-loop', 'x-client-data', 'dnt',
  'upgrade-insecure-requests', 'priority', 'purpose', 'sec-purpose', 'sec-gpc', 'x-purpose', 'x-opera',
  'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-user', 'sec-fetch-dest', 'sec-fetch-storage-access',
  'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform', 'sec-ch-ua-platform-version', 'sec-ch-ua-arch',
  'sec-ch-ua-model', 'sec-ch-ua-full-version', 'sec-ch-ua-full-version-list', 'sec-ch-ua-bitness',
];
const DROP_REQUEST_PREFIXES = ['cf-', 'x-forwarded-', 'x-real-', 'sec-fetch-', 'sec-ch-', 'proxy-', 'x-vercel-', 'x-amzn-', 'x-goog-', 'x-azure-'];

const HTML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(value) {
  return String(value).replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]*);/gi, (match, code) => {
    if (code.charAt(0) === '#') {
      const hex = code.charAt(1) === 'x' || code.charAt(1) === 'X';
      const num = parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
      return num ? String.fromCodePoint(num) : match;
    }
    const key = code.toLowerCase();
    return Object.prototype.hasOwnProperty.call(HTML_ENTITIES, key) ? HTML_ENTITIES[key] : match;
  });
}

// Transforme une URL absolue de la cible en URL de notre proxy.
function proxyUrl(absolute) {
  const u = new URL(absolute);
  return PROXY_PREFIX + u.protocol.replace(':', '') + '/' + u.host + u.pathname + u.search + u.hash;
}

// Reconstruit l'URL cible depuis un chemin de proxy.
function targetFromProxyPath(pathname, search) {
  const rest = pathname.slice(PROXY_PREFIX.length);
  const first = rest.indexOf('/');
  if (first < 0) return null;
  const scheme = rest.slice(0, first).toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') return null;
  const hostAndPath = rest.slice(first + 1);
  const second = hostAndPath.indexOf('/');
  const host = second < 0 ? hostAndPath : hostAndPath.slice(0, second);
  if (!host) return null;
  const path = second < 0 ? '/' : hostAndPath.slice(second);
  return scheme + '://' + host + path + (search || '');
}

// Récupère une requête qui a été envoyée à notre domaine au lieu du proxy.
// Le Referer peut être réduit à l'origine : on garde donc un cookie « site courant ».
function rescueTarget(request, url, env, ctx, selfOrigin) {
  let origin = null;

  const referer = request.headers.get('Referer');
  if (referer) {
    try {
      const ref = new URL(referer);
      if (ref.pathname.startsWith(PROXY_PREFIX)) {
        const resolved = targetFromProxyPath(ref.pathname, '');
        if (resolved) origin = new URL(resolved).origin;
      }
    } catch (e) {}
  }

  if (!origin) {
    const cookies = request.headers.get('Cookie') || '';
    const match = cookies.match(/(?:^|;\s*)dweb_origin=([^;]+)/);
    if (match) {
      try {
        const candidate = decodeURIComponent(match[1]);
        const parsed = new URL(candidate);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') origin = parsed.origin;
      } catch (e) {}
    }
  }

  if (!origin) return null;
  const target = origin + url.pathname + url.search;

  // GET/HEAD : on redirige vers la vraie URL proxy (les imports relatifs des
  // modules se résolvent alors correctement). Les autres méthodes sont relayées
  // directement pour ne pas perdre le corps de la requête.
  if (request.method === 'GET' || request.method === 'HEAD') {
    return new Response(null, {
      status: 302,
      headers: { Location: proxyUrl(target), 'Cache-Control': 'no-store' },
    });
  }
  return proxyRequest(target, request, env, ctx, selfOrigin);
}

function resolveUrl(raw, baseUrl) {
  if (raw == null) return null;
  const value = String(raw).trim();
  if (!value) return null;
  if (/^(#|mailto:|tel:|sms:|geo:|javascript:|data:|blob:|about:|file:)/i.test(value)) return null;
  try {
    const abs = new URL(value, baseUrl).href;
    if (!/^https?:/i.test(abs)) return null;
    return abs;
  } catch (e) {
    return null;
  }
}

// Dans un attribut HTML, un "&" doit être écrit "&amp;".
function escapeAttr(url) {
  return String(url).replace(/&/g, '&amp;');
}

/* -------------------------------------------------------------------------- */
/*                Proxy sortant (HTTP CONNECT / SOCKS4 / SOCKS5)               */
/* -------------------------------------------------------------------------- */
//
// fetch() de Cloudflare ne sait pas passer par un proxy. On ouvre donc une
// vraie connexion TCP sortante avec connect() de cloudflare:sockets, on
// établit un tunnel (HTTP CONNECT, SOCKS5 RFC 1928/1929, SOCKS4/4a), puis on
// parle HTTP/1.1 directement dans ce tunnel. Pour HTTPS, le tunnel est monté
// en TLS via startTls().
//
// Configuration par variables d'environnement du Worker (aucune n'est requise) :
//   PROXY_URL=socks5://user:pass@host:port
//   PROXY_URL=socks4://host:port
//   PROXY_URL=http://user:pass@host:port
//   PROXY_FALLBACK=on   -> repli sur fetch direct si le proxy échoue
//                          (désactivé par défaut : un repli silencieux
//                           révélerait l'IP du Worker)
//
// Sans PROXY_URL, le worker se comporte exactement comme avant (fetch direct).

// Adresses internes / locales : jamais accessibles via le proxy.
function isForbiddenHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.home.arpa')) return true;
  if (h === 'metadata.google.internal' || h === 'metadata') return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    const p = h.split('.').map(Number);
    if (p.some((n) => n > 255)) return true;
    if (p[0] === 0 || p[0] === 10 || p[0] === 127 || p[0] >= 224) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
    return false;
  }
  if (h.indexOf(':') !== -1) {
    if (h === '::1' || h === '::') return true;
    if (/^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h) || /^::ffff:/.test(h)) return true;
  }
  return false;
}

// Construit les en-têtes envoyés au site visité : rien de personnel, rien du proxy.
function buildOutgoingHeaders(request, targetUrl, selfOrigin, hostname) {
  const headers = new Headers();
  for (const pair of request.headers) {
    const name = pair[0].toLowerCase();
    if (DROP_REQUEST_HEADERS.indexOf(name) !== -1) continue;
    let drop = false;
    for (const pref of DROP_REQUEST_PREFIXES) if (name.indexOf(pref) === 0) { drop = true; break; }
    if (drop) continue;
    headers.set(pair[0], pair[1]);
  }
  headers.set('User-Agent', pickUserAgent(request));
  headers.set('Accept-Language', 'fr-FR,fr;q=0.9,en;q=0.8');
  headers.set('Accept-Encoding', 'gzip, br');

  // Referer : traduit vers l'URL réelle du site (jamais notre domaine).
  const ref = request.headers.get('Referer');
  if (ref) {
    try {
      const refUrl = new URL(ref);
      if (refUrl.origin === selfOrigin && refUrl.pathname.indexOf(PROXY_PREFIX) === 0) {
        const resolved = targetFromProxyPath(refUrl.pathname, refUrl.search);
        if (resolved) headers.set('Referer', resolved);
      } else if (refUrl.origin === targetUrl.origin) {
        headers.set('Referer', refUrl.href);
      }
    } catch (e) {}
  }
  // Origin : même principe (indispensable aux formulaires et API).
  const origin = request.headers.get('Origin');
  if (origin && origin === selfOrigin) headers.set('Origin', targetUrl.origin);

  const requestCookies = prepareRequestCookies(request, hostname);
  if (requestCookies) headers.set('Cookie', requestCookies);
  else headers.delete('Cookie');
  return headers;
}


/* -------------------------------------------------------------------------- */
/*                    Favicons des favoris (via le proxy)                     */
/* -------------------------------------------------------------------------- */
// Le navigateur ne contacte jamais les sites des favoris : le Worker récupère
// le favicon (icône déclarée dans la page, sinon /favicon.ico), le met en cache
// dans le cache Cloudflare puis le sert depuis notre domaine.
const FAV_TYPES = /^image\/(png|jpeg|jpg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml|avif|bmp)(;|$)/i;
const FAV_MAX_BYTES = 512 * 1024;

let favCachePromise = null;
/* Compteur local des blocages : cookie « dweb_blk » = liste compacte
 * « heure:nombre » (une entrée par heure, 24 h glissantes au plus). Le cookie
 * reste dans le navigateur ; l'interface additionne les entrées récentes. */
const BLOCK_COOKIE = 'dweb_blk';
function withBlockedCounter(request, response) {
  try {
    const hour = Math.floor(Date.now() / 3600000);
    const raw = request.headers.get('Cookie') || '';
    const m = raw.match(/(?:^|;\s*)dweb_blk=([^;]+)/);
    const buckets = new Map();
    if (m) {
      for (const part of decodeURIComponent(m[1]).split(',')) {
        const bits = part.split(':');
        const h = Number(bits[0]);
        const c = Number(bits[1]);
        if (Number.isFinite(h) && Number.isFinite(c) && h >= hour - 24 && h <= hour) buckets.set(h, Math.min(c, 100000));
      }
    }
    buckets.set(hour, (buckets.get(hour) || 0) + 1);
    const value = Array.from(buckets.entries()).sort((a, b) => a[0] - b[0]).map((e) => e[0] + ':' + e[1]).join(',');
    response.headers.append('Set-Cookie', BLOCK_COOKIE + '=' + encodeURIComponent(value) + '; Path=/; Max-Age=86400; SameSite=Lax');
  } catch (e) {}
  return response;
}

function favCache() {
  try {
    if (typeof caches !== 'undefined' && caches.default) return caches.default;
  } catch (e) {}
  return null;
}

async function fetchFaviconImage(url) {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5' },
      redirect: 'follow',
    });
    if (!res.ok) return null;
    const type = res.headers.get('Content-Type') || '';
    if (!FAV_TYPES.test(type)) return null;
    const buf = await res.arrayBuffer();
    if (!buf || !buf.byteLength || buf.byteLength > FAV_MAX_BYTES) return null;
    return { bytes: buf, type: type.split(';')[0].trim().toLowerCase() };
  } catch (e) {
    return null;
  }
}

async function handleFavicon(url, request, env, ctx) {
  const host = String(url.searchParams.get('h') || '').trim().toLowerCase();
  const nocache = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (!host || host.length > 253 || !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host) || isForbiddenHost(host)) {
    return new Response(null, { status: 404, headers: nocache });
  }
  const cache = favCache();
  const cacheKey = new Request('https://deblockweb.internal/__dw/fav?h=' + encodeURIComponent(host), { method: 'GET' });
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) return hit;
    } catch (e) {}
  }

  let found = null;
  // 1. Icônes déclarées dans la page d'accueil du site.
  try {
    const page = await fetch('https://' + host + '/', {
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
      redirect: 'follow',
    });
    if (page.ok) {
      const type = page.headers.get('Content-Type') || '';
      if (type.indexOf('html') !== -1) {
        const html = (await page.text()).slice(0, 200000);
        const cands = [];
        const linkRe = /<link\b[^>]*>/gi;
        let m;
        while ((m = linkRe.exec(html))) {
          const tag = m[0];
          const rel = (tag.match(/\brel\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
          if (!/\bicon\b/i.test(rel)) continue;
          const href = (tag.match(/\bhref\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
          if (!href || /^data:/i.test(href)) continue;
          const abs = resolveUrl(decodeEntities(href), 'https://' + host + '/');
          if (!abs) continue;
          // Les icônes « touch » et PNG sont plus nettes que les .ico : on les essaie d'abord.
          const score = /apple-touch-icon/i.test(rel) ? 3 : /\.svg(\?|$)/i.test(abs) ? 2 : /\.png(\?|$)/i.test(abs) ? 2 : 1;
          cands.push({ abs, score });
        }
        cands.sort((a, b) => b.score - a.score);
        for (let i = 0; i < cands.length && i < 4 && !found; i++) {
          found = await fetchFaviconImage(cands[i].abs);
        }
      }
    }
  } catch (e) {}

  // 2. Repli : /favicon.ico à la racine.
  if (!found) found = await fetchFaviconImage('https://' + host + '/favicon.ico');

  if (!found) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' } });
  }

  const headers = new Headers({
    'Content-Type': found.type,
    'Cache-Control': 'public, max-age=86400, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  const response = new Response(found.bytes, { status: 200, headers });
  if (cache) {
    try {
      const p = cache.put(cacheKey, response.clone());
      if (ctx && ctx.waitUntil) ctx.waitUntil(p); else p.catch(function () {});
    } catch (e) {}
  }
  return response;
}

async function proxyRequest(target, request, env, ctx, selfOrigin) {
  let targetUrl;
  try {
    targetUrl = new URL(target);
    if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
      return errorPage('Protocole non pris en charge : ' + targetUrl.protocol, 400, {
        title: 'Protocole non pris en charge',
        url: target,
        detail: 'Seuls http:// et https:// sont acceptés.',
      });
    }
    if (isForbiddenHost(targetUrl.hostname)) {
      return errorPage('Cette adresse locale ou privée ne peut pas être visitée via DeblockWeb.', 403, {
        title: 'Adresse non autorisée',
        url: target,
        detail: 'Adresse interne : ' + targetUrl.hostname,
      });
    }
  } catch (e) {
    return errorPage('URL invalide.', 400, { title: 'Adresse invalide', url: target, detail: e.message });
  }

  // Bloqueur de pubs : on ne part jamais vers un domaine listé.
  const abOn = adblockOnFor(request, env);
  const ad = abOn ? getAdblock(env, ctx) : null;
  if (ad && isBlockedTarget(ad, targetUrl.hostname)) {
    const dest = request.headers.get('sec-fetch-dest') || '';
    const mode = request.headers.get('sec-fetch-mode') || '';
    const accept = request.headers.get('accept') || '';
    if (dest === 'document' || mode === 'navigate' || accept.indexOf('text/html') !== -1) {
      return withBlockedCounter(request, errorPage(
        'Ce domaine est bloqué par le filtre anti-publicité et anti-traqueur. Vous pouvez désactiver ce filtre dans les paramètres (roue dentée en haut à droite).',
        451,
        { title: 'Publicité ou traqueur bloqué', url: targetUrl.href }
      ));
    }
    return withBlockedCounter(request, new Response(null, {
      status: 204,
      headers: { 'Cache-Control': 'no-store', 'X-DeblockWeb-Blocked': 'publicite' },
    }));
  }

  const headers = buildOutgoingHeaders(request, targetUrl, selfOrigin || new URL(request.url).origin, targetUrl.hostname);

  // WebSockets : la connexion (Upgrade: websocket) est relayée telle quelle vers
  // la cible ; le navigateur ne voit que wss://<notre domaine>/_p/https/....
  if ((request.headers.get('Upgrade') || '').toLowerCase() === 'websocket') {
    try {
      const wsHeaders = new Headers(headers);
      wsHeaders.delete('accept-encoding');
      wsHeaders.set('Upgrade', 'websocket');
      wsHeaders.set('Connection', 'Upgrade');
      return await fetch(targetUrl.href, { headers: wsHeaders });
    } catch (e) {
      return errorPage('WebSocket indisponible.', 502, { title: 'WebSocket indisponible', url: targetUrl.href, detail: e.message });
    }
  }

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  const proxyConfig = readProxyConfig(env);

  let response;
  if (proxyConfig) {
    // Tout le trafic passe par le proxy sortant.
    try {
      response = await proxyViaSocket(proxyConfig, targetUrl, {
        method: request.method,
        headers,
        body: hasBody ? request.body : null,
      });
    } catch (proxyError) {
      // Le repli direct n'est fait que s'il est explicitement activé : il
      // révélerait l'IP du Worker et n'a de sens qu'en dépannage.
      if (proxyConfig.fallback && !hasBody) {
        try {
          response = await fetch(targetUrl.href, { method: request.method, headers, redirect: 'manual' });
        } catch (e) {
          return errorPage('Le proxy sortant est injoignable.', 502, {
            title: 'Proxy sortant injoignable',
            url: targetUrl.href,
            detail: proxyError.message,
          });
        }
      } else {
        return errorPage('Le proxy sortant est injoignable.', 502, {
          title: 'Proxy sortant injoignable',
          url: targetUrl.href,
          detail: proxyError.message,
        });
      }
    }
  } else {
    const init = { method: request.method, headers, redirect: 'manual' };
    if (hasBody) init.body = request.body;
    try {
      response = await fetch(targetUrl.href, init);
    } catch (e) {
      return errorPage('Impossible de joindre le site.', 502, {
        title: 'Impossible de joindre le site',
        url: targetUrl.href,
        detail: e.message,
      });
    }
  }

  const location = response.headers.get('Location');
  if (location && response.status >= 300 && response.status < 400) {
    let absolute = '';
    try { absolute = new URL(location, targetUrl).href; } catch (e) {}
    // Les cookies posés pendant une redirection doivent être conservés.
    const redirectHeaders = new Headers(response.headers);
    storeResponseCookies(redirectHeaders, targetUrl.hostname);
    redirectHeaders.set('Cache-Control', 'no-store');
    if (/^https?:/i.test(absolute)) redirectHeaders.set('Location', proxyUrl(absolute));
    else if (location) redirectHeaders.set('Location', location);
    return new Response(null, { status: response.status, headers: redirectHeaders });
  }

  const contentType = response.headers.get('Content-Type') || '';
  const outHeaders = new Headers(response.headers);
  for (const h of STRIPPED_HEADERS) outHeaders.delete(h);
  outHeaders.set('Access-Control-Allow-Origin', '*');
  outHeaders.set('Cache-Control', 'no-store');
  storeResponseCookies(outHeaders, targetUrl.hostname);
  // Mémorise le site courant : filet de sécurité pour les navigations qui
  // échappent au proxy (location.href, ressources créées hors patch, etc.).
  outHeaders.append(
    'Set-Cookie',
    'dweb_origin=' + encodeURIComponent(targetUrl.origin) + '; Path=/; HttpOnly; SameSite=Lax'
  );

  try {
    if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
      const isError = response.status >= 400;
      const bannerHtmlText = isError ? errorBannerHtml(response.status, response.statusText, targetUrl.href) : '';
      if (response.body && request.method !== 'HEAD') {
        outHeaders.delete('Content-Length');
        outHeaders.delete('Content-Encoding');
        outHeaders.delete('ETag');
        // Le corps est relayé au fur et à mesure (pas d'attente de la page entière).
        const stream = streamHtml(response.body, targetUrl.href, ad, bannerHtmlText);
        return new Response(stream, { status: response.status, headers: outHeaders });
      }
      const body = await response.text();
      outHeaders.delete('Content-Length');
      outHeaders.delete('Content-Encoding');
      let html = rewriteHtml(body, targetUrl.href);
      if (ad && ad.css) html = injectAdBlockCss(html, ad.css);
      // La cible elle-même a répondu par une erreur : on l'affiche clairement.
      if (isError) {
        html = injectErrorBanner(html, response.status, response.statusText, targetUrl.href);
      }
      return new Response(html, {
        status: response.status,
        headers: outHeaders,
      });
    }

    if (contentType.includes('text/css')) {
      if (response.body && request.method !== 'HEAD') {
        outHeaders.delete('Content-Length');
        outHeaders.delete('Content-Encoding');
        outHeaders.delete('ETag');
        return new Response(streamCss(response.body, targetUrl.href), { status: response.status, headers: outHeaders });
      }
      const body = await response.text();
      outHeaders.delete('Content-Length');
      outHeaders.delete('Content-Encoding');
      return new Response(rewriteCssUrls(body, targetUrl.href), {
        status: response.status,
        headers: outHeaders,
      });
    }
  } catch (e) {
    return errorPage('Erreur pendant la lecture de la réponse.', 502, {
      title: 'Erreur de lecture',
      url: targetUrl.href,
      detail: e.message,
    });
  }

  // JS, images, polices, JSON, flux... : relayés tels quels (aucune réécriture).
  return new Response(response.body, { status: response.status, headers: outHeaders });
}

/* -------------------------------------------------------------------------- */
/*                            Réécriture du contenu                           */
/* -------------------------------------------------------------------------- */

function rewriteHtml(htmlText, baseUrl) {
  let base = baseUrl;

  // <base href> : on l'utilise comme base puis on le retire.
  const baseMatch = htmlText.match(/<base\b[^>]*href\s*=\s*["']([^"']*)["'][^>]*>/i);
  if (baseMatch) {
    const abs = resolveUrl(decodeEntities(baseMatch[1]), baseUrl);
    if (abs) base = abs;
  }
  let out = htmlText.replace(/<base\b[^>]*>/gi, '');

  // Une CSP dans le HTML bloquerait notre script injecté : on la retire.
  out = out.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, '');
  // Le « ping » sert à tracer les clics : inutile et jamais réécrit.
  out = out.replace(/\sping\s*=\s*(["'])[^"']*\1/gi, '');

  // <meta http-equiv="refresh" content="0; url=...">
  out = out.replace(/<meta\b[^>]*http-equiv\s*=\s*["']refresh["'][^>]*>/gi, (tag) =>
    tag.replace(/content\s*=\s*(["'])([^"']*)\1/i, (m, q, content) => {
      const updated = content.replace(/url\s*=\s*([^;]+)/i, (mm, raw) => {
        const abs = resolveUrl(decodeEntities(raw.trim().replace(/^['"]|['"]$/g, '')), base);
        return abs ? 'url=' + escapeAttr(proxyUrl(abs)) : mm;
      });
      return `content=${q}${updated}${q}`;
    })
  );

  // Attributs contenant une URL. On décode les entités HTML (&amp; -> &).
  out = out.replace(
    /\b(href|src|action|poster|data-src|data-href|data-url|data-original|data-lazy-src|data-bg|data-bg-src|data-background|data-background-image|data-poster|data-image|data-video|data-thumb|formaction|background|cite|longdesc|manifest|xlink:href)\s*=\s*(["'])([^"']*)\2/gi,
    (match, attr, quote, value) => {
      const abs = resolveUrl(decodeEntities(value), base);
      if (!abs) return match;
      return `${attr}=${quote}${escapeAttr(proxyUrl(abs))}${quote}`;
    }
  );

  // srcset (plusieurs URLs + descripteurs).
  out = out.replace(/\b(srcset|data-srcset)\s*=\s*(["'])([^"']*)\2/gi, (match, attr, quote, value) => {
    const rewritten = value
      .split(',')
      .map((part) => {
        const piece = part.trim();
        if (!piece) return part;
        const bits = piece.split(/\s+/);
        const abs = resolveUrl(decodeEntities(bits[0]), base);
        if (!abs) return part;
        bits[0] = proxyUrl(abs);
        return bits.join(' ');
      })
      .join(', ');
    return `${attr}=${quote}${escapeAttr(rewritten)}${quote}`;
  });

  // Attributs style="..." avec url(...)
  out = out.replace(/\bstyle\s*=\s*(["'])([^"']*)\1/gi, (match, quote, value) => {
    return `style=${quote}${escapeAttr(rewriteCssUrls(decodeEntities(value), base))}${quote}`;
  });

  // Blocs <style>...</style>
  out = out.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (full, css) => {
    const openTag = full.slice(0, full.indexOf('>') + 1);
    return openTag + rewriteCssUrls(css, base) + '</style>';
  });

  // L'intégrité SRI ne peut plus être vérifiée pour les ressources réécrites.
  out = out.replace(/\s+integrity\s*=\s*(["'])[^"']*\1/gi, '');

  // Injecte :
  //  - un <base> vers l'URL proxy du document (les URLs relatives restent sur le
  //    proxy même si le bootstrap remet location sur le chemin d'origine du site) ;
  //  - la cible (fiable, même si la page change de location) puis le bootstrap.
  const injection =
    '<base href="' + escapeAttr(proxyUrl(base)) + '">' +
    '<meta name="deblockweb-target" content="' + escapeHtml(baseUrl) + '">' +
    '<script>' + BOOTSTRAP + '</script>';
  if (/<head\b[^>]*>/i.test(out)) {
    out = out.replace(/<head\b[^>]*>/i, (m) => m + injection);
  } else if (/<body\b[^>]*>/i.test(out)) {
    out = out.replace(/<body\b[^>]*>/i, (m) => m + injection);
  } else {
    out = injection + out;
  }

  return out;
}

function rewriteCssUrls(css, baseUrl) {
  let out = css.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (match, quote, value) => {
    const abs = resolveUrl(value.trim(), baseUrl);
    if (!abs) return match;
    return `url(${quote}${proxyUrl(abs)}${quote})`;
  });

  out = out.replace(/@import\s+(['"])([^'"]+)\1/gi, (match, quote, value) => {
    const abs = resolveUrl(value.trim(), baseUrl);
    if (!abs) return match;
    return `@import ${quote}${proxyUrl(abs)}${quote}`;
  });

  return out;
}

/* -------------------------------------------------------------------------- */
/*                                   Helpers                                  */
/* -------------------------------------------------------------------------- */

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ------------------------------- Cookies ---------------------------------- */

function cookieKey(hostname) {
  return 'wp_' + String(hostname).replace(/[^a-z0-9]/gi, '_') + '__';
}

// Seuls les cookies stockés pour CE site (préfixés wp_<hôte>_) sont transmis.
// Les cookies internes (dweb_*) et tout cookie brut sont ignorés : un site ne
// peut donc jamais recevoir les cookies d'un autre site.
function prepareRequestCookies(request, hostname) {
  const raw = request.headers.get('Cookie');
  if (!raw) return null;
  const hostKey = cookieKey(hostname);
  const out = [];

  for (const part of raw.split(/;\s*/)) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1);
    if (name.indexOf(hostKey) === 0) out.push(name.slice(hostKey.length) + '=' + value);
  }

  return out.length ? out.join('; ') : null;
}

function storeResponseCookies(headers, hostname) {
  let list = [];
  if (typeof headers.getSetCookie === 'function') {
    list = headers.getSetCookie() || [];
  } else if (typeof headers.getAll === 'function') {
    list = headers.getAll('Set-Cookie') || [];
  } else {
    const single = headers.get('Set-Cookie');
    if (single) list = [single];
  }
  headers.delete('Set-Cookie');

  const hostKey = cookieKey(hostname);
  const rewritten = [];
  for (let cookie of list) {
    cookie = String(cookie)
      .replace(/;\s*Domain=[^;]*/gi, '')
      .replace(/;\s*Path=[^;]*/gi, '');
    // SameSite=None sans Secure est refusé par les navigateurs : on le ramène à Lax.
    if (/;\s*SameSite\s*=\s*None/i.test(cookie) && !/;\s*Secure/i.test(cookie)) {
      cookie = cookie.replace(/;\s*SameSite\s*=\s*None/gi, '; SameSite=Lax');
    }
    cookie += '; Path=/';

    const eq = cookie.indexOf('=');
    if (eq > 0) {
      const name = cookie.slice(0, eq).trim();
      cookie = hostKey + name + cookie.slice(eq);
    }
    rewritten.push(cookie);
  }
  for (const c of rewritten) headers.append('Set-Cookie', c);
}

// Page d'erreur détaillée : code HTTP, URL visée, message et détail technique.
// `message` peut contenir du texte brut : il est échappé ici.
function errorPage(message, status, context) {
  const code = status || 500;
  const ctx = context || {};
  const url = ctx.url || '';
  const detail = ctx.detail || '';
  const title = ctx.title || 'Une erreur est survenue';

  const rows = [];
  rows.push('<div class="row"><span class="k">Code HTTP</span><span class="v">' + code + '</span></div>');
  if (url) rows.push('<div class="row"><span class="k">URL demandée</span><span class="v">' + escapeHtml(url) + '</span></div>');
  if (detail) rows.push('<div class="row"><span class="k">Détail technique</span><span class="v">' + escapeHtml(detail) + '</span></div>');

  return new Response(
    `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Erreur ${code}</title>
<style>
  :root { color-scheme: dark; }
  body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;
       font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;
       background:#202124;color:#e8eaed}
  .box{max-width:640px;width:100%;text-align:center}
  .code{font-size:58px;font-weight:800;letter-spacing:-2px;line-height:1;color:#f28b82}
  h1{font-size:20px;margin:14px 0 10px}
  p.msg{color:#9aa0a6;line-height:1.55;margin:0 0 18px}
  .meta{text-align:left;background:#2a2b2f;border:1px solid #3c4043;border-radius:10px;
        padding:14px 16px;margin:0 0 20px;font-size:13px}
  .meta .row{margin-bottom:10px}
  .meta .row:last-child{margin-bottom:0}
  .meta .k{display:block;color:#9aa0a6;font-size:11px;text-transform:uppercase;letter-spacing:.5px;margin-bottom:3px}
  .meta .v{display:block;color:#e8eaed;word-break:break-all;
           font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
  .actions{display:flex;gap:10px;justify-content:center;flex-wrap:wrap}
  .btn{border:none;border-radius:999px;padding:10px 20px;font-size:13px;font-weight:600;
       cursor:pointer;text-decoration:none;display:inline-block}
  .btn.primary{background:#8ab4f8;color:#202124}
  .btn.primary:hover{background:#aecbfa}
  .btn.ghost{background:transparent;color:#e8eaed;border:1px solid #3c4043}
  .btn.ghost:hover{background:rgba(255,255,255,.08)}
</style></head>
<body><div class="box">
  <div class="code">${code}</div>
  <h1>${escapeHtml(title)}</h1>
  <p class="msg">${escapeHtml(message)}</p>
  <div class="meta">
    ${rows.join('\n    ')}
  </div>
  <div class="actions">
    <a class="btn primary" href="">Réessayer</a>
    <a class="btn ghost" href="/">Retour à l'accueil</a>
  </div>
</div></body></html>`,
    { status: code, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' } }
  );
}

// Bannière native affichée en haut d'une page quand la cible répond elle-même
// par une erreur (4xx/5xx) : code HTTP, statut et URL visés.
function errorBannerHtml(status, statusText, url) {
  const label = 'HTTP ' + status + (statusText ? ' ' + statusText : '');
  return (
    '<div id="dw-error-banner" style="position:fixed;top:0;left:0;right:0;z-index:2147483647;' +
    'display:flex;align-items:center;gap:10px;padding:9px 14px;box-sizing:border-box;' +
    'font:13px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;' +
    'background:#3b1f1f;color:#ffd7d7;border-bottom:1px solid #7a2b2b;box-shadow:0 1px 6px rgba(0,0,0,.45)">' +
    '<strong style="flex:0 0 auto">' + escapeHtml(label) + '</strong>' +
    '<span style="flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#f0b8b8">' +
    escapeHtml(url) + '</span>' +
    '<button type="button" title="Fermer" style="flex:0 0 auto;border:0;background:transparent;color:#ffd7d7;' +
    'font-size:16px;line-height:1;cursor:pointer;padding:2px 6px;border-radius:6px">&#215;</button>' +
    '</div>' +
    '<script>(function(){var b=document.getElementById("dw-error-banner");if(!b)return;' +
    'var x=b.querySelector("button");if(x)x.addEventListener("click",function(){b.parentNode.removeChild(b);});'
    + '})();</' + 'script>'
  );
}

function injectErrorBanner(html, status, statusText, url) {
  const banner = errorBannerHtml(status, statusText, url);
  if (/<body\b[^>]*>/i.test(html)) return html.replace(/<body\b[^>]*>/i, (m) => m + banner);
  return banner + html;
}

/* -------------------------------------------------------------------------- */
/*                     Chargement progressif (streaming HTML)                 */
/* -------------------------------------------------------------------------- */
// Le HTML est réécrit au fil de l'eau : dès que le <head> arrive, on injecte la
// base, la cible et le bootstrap, et on envoie le morceau au navigateur. Seule
// une éventuelle balise incomplète en fin de morceau est gardée pour la suite.

const DW_ENCODER = new TextEncoder();

function dwInjection(baseUrl, baseHref, ad, bannerHtmlText) {
  let html = '';
  if (ad && ad.css) html += '<style data-deblockweb="adblock">' + ad.css + '</style>';
  html += '<base href="' + escapeAttr(baseHref) + '">';
  html += '<meta name="deblockweb-target" content="' + escapeHtml(baseUrl) + '">';
  html += '<script>' + BOOTSTRAP + '</script>';
  if (bannerHtmlText) html += bannerHtmlText;
  return html;
}

// Réécrit un morceau de HTML qui se termine sur une balise complète.
function rewriteHtmlChunk(out, base) {
  out = out.replace(/<base\b[^>]*>/gi, '');
  out = out.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, '');
  out = out.replace(/\sping\s*=\s*(["'])[^"']*\1/gi, '');

  out = out.replace(/<meta\b[^>]*http-equiv\s*=\s*["']refresh["'][^>]*>/gi, (tag) =>
    tag.replace(/content\s*=\s*(["'])([^"']*)\1/i, (m, q, content) => {
      const updated = content.replace(/url\s*=\s*([^;]+)/i, (mm, raw) => {
        const abs = resolveUrl(decodeEntities(raw.trim().replace(/^['"]|['"]$/g, '')), base);
        return abs ? 'url=' + escapeAttr(proxyUrl(abs)) : mm;
      });
      return 'content=' + q + updated + q;
    })
  );

  out = out.replace(
    /\b(href|src|action|poster|data-src|data-href|data-url|data-original|data-lazy-src|data-bg|data-bg-src|data-background|data-background-image|data-poster|data-image|data-video|data-thumb|formaction|background|cite|longdesc|manifest|xlink:href)\s*=\s*(["'])([^"']*)\2/gi,
    (match, attr, quote, value) => {
      const abs = resolveUrl(decodeEntities(value), base);
      if (!abs) return match;
      return attr + '=' + quote + escapeAttr(proxyUrl(abs)) + quote;
    }
  );

  out = out.replace(/\b(srcset|data-srcset)\s*=\s*(["'])([^"']*)\2/gi, (match, attr, quote, value) => {
    const rewritten = value
      .split(',')
      .map((part) => {
        const piece = part.trim();
        if (!piece) return part;
        const bits = piece.split(/\s+/);
        const abs = resolveUrl(decodeEntities(bits[0]), base);
        if (!abs) return part;
        bits[0] = proxyUrl(abs);
        return bits.join(' ');
      })
      .join(', ');
    return attr + '=' + quote + escapeAttr(rewritten) + quote;
  });

  out = out.replace(/\bstyle\s*=\s*(["'])([^"']*)\1/gi, (match, quote, value) => {
    return 'style=' + quote + escapeAttr(rewriteCssUrls(decodeEntities(value), base)) + quote;
  });

  out = out.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (full, css) => {
    const openTag = full.slice(0, full.indexOf('>') + 1);
    return openTag + rewriteCssUrls(css, base) + '</style>';
  });

  out = out.replace(/\s+integrity\s*=\s*(["'])[^"']*\1/gi, '');
  return out;
}

function streamHtml(body, baseUrl, ad, bannerHtmlText) {
  const decoder = new TextDecoder('utf-8');
  const baseHref = proxyUrl(baseUrl);
  let buf = '';
  let injected = false;
  let seen = 0;

  function withInjection(seg) {
    if (injected) return seg;
    let m = seg.match(/<head\b[^>]*>/i);
    if (m) {
      injected = true;
      const at = seg.indexOf(m[0]) + m[0].length;
      return seg.slice(0, at) + dwInjection(baseUrl, baseHref, ad, bannerHtmlText) + seg.slice(at);
    }
    if (seen > 16384 && !/<html\b|<body\b/i.test(seg)) {
      injected = true;
      return dwInjection(baseUrl, baseHref, ad, bannerHtmlText) + seg;
    }
    return seg;
  }

  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      buf += decoder.decode(chunk, { stream: true });
      const cut = buf.lastIndexOf('>') + 1;
      if (cut <= 0) {
        if (buf.length > 262144) {
          const seg = withInjection(rewriteHtmlChunk(buf, baseUrl));
          buf = '';
          seen += seg.length;
          controller.enqueue(DW_ENCODER.encode(seg));
        }
        return;
      }
      let seg = buf.slice(0, cut);
      buf = buf.slice(cut);
      seg = rewriteHtmlChunk(seg, baseUrl);
      seg = withInjection(seg);
      if (!injected) {
        const bm = seg.match(/<body\b[^>]*>/i);
        if (bm) {
          injected = true;
          const at = seg.indexOf(bm[0]) + bm[0].length;
          seg = seg.slice(0, at) + dwInjection(baseUrl, baseHref, ad, bannerHtmlText) + seg.slice(at);
        }
      }
      seen += seg.length;
      controller.enqueue(DW_ENCODER.encode(seg));
    },
    flush(controller) {
      buf += decoder.decode();
      if (!buf) return;
      let seg = rewriteHtmlChunk(buf, baseUrl);
      if (!injected) { injected = true; seg = dwInjection(baseUrl, baseHref, ad, bannerHtmlText) + seg; }
      controller.enqueue(DW_ENCODER.encode(seg));
    },
  }));
}

// Feuille de style : même principe, on coupe sur une frontière sûre (')', '}', ';').
function streamCss(body, baseUrl) {
  const decoder = new TextDecoder('utf-8');
  let buf = '';
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      buf += decoder.decode(chunk, { stream: true });
      let cut = Math.max(buf.lastIndexOf(')'), buf.lastIndexOf('}'), buf.lastIndexOf(';')) + 1;
      if (cut <= 0) {
        if (buf.length > 65536) { controller.enqueue(DW_ENCODER.encode(rewriteCssUrls(buf, baseUrl))); buf = ''; }
        return;
      }
      const seg = buf.slice(0, cut);
      buf = buf.slice(cut);
      controller.enqueue(DW_ENCODER.encode(rewriteCssUrls(seg, baseUrl)));
    },
    flush(controller) {
      buf += decoder.decode();
      if (buf) controller.enqueue(DW_ENCODER.encode(rewriteCssUrls(buf, baseUrl)));
    },
  }));
}

export { handleFavicon, decodeEntities, proxyUrl, targetFromProxyPath, rescueTarget, resolveUrl, escapeAttr, isForbiddenHost, buildOutgoingHeaders, proxyRequest, rewriteHtml, rewriteCssUrls, escapeHtml, cookieKey, prepareRequestCookies, storeResponseCookies, errorPage, injectErrorBanner };
