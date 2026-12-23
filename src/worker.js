import { proxyRequest, rescueTarget, errorPage, targetFromProxyPath, handleFavicon } from './proxy.js';
import { adblockOnFor, getAdblock, isBlockedTarget } from './adblock.js';
import homeHtml from './ui/home.html';
import homeCss from './ui/style.css';
import clientJs from './ui/client.js';
import clientJs2 from './ui/client2.js';
import clientJs3 from './ui/client3.js';
import clientJs4 from './ui/client4.js';
import { PROXY_PREFIX, pickUserAgent } from './ua.js';
/**
 * DeblockWeb — Cloudflare Worker
 *
 * Un proxy web avec une interface qui ressemble à un vrai navigateur.
 *
 * Principe : la cible est servie sous un chemin miroir
 *     /_p/https/example.com/dossier/page.html?x=1
 * Ainsi les URLs relatives ("img/x.png", "./chunk.js", "../a") se résolvent
 * nativement avec le navigateur, sans réécrire le JavaScript.
 *
 * - Réécrit le HTML (liens, images, formulaires, srcset, styles, entités HTML...)
 * - Réécrit le CSS (url(), @import)
 * - NE réécrit PAS le JS (évite toute corruption) : un petit script injecté
 *   patche fetch / XHR / window.open / setters de propriétés pour que le JS
 *   d'origine continue de fonctionner à travers le proxy.
 */

export default {
  async fetch(request, env, ctx) {
    return handleRequest(request, env || {}, ctx);
  },
};

// Chemins neutres qui ouvrent la même page d'accueil (utile si un filtre bloque
// le chemin « / » ou cherche des mots-clés dans l'URL).
const HOME_PATHS = ['/', '', '/index.html', '/notes', '/notes/', '/cours', '/docs', '/documents', '/espace', '/accueil'];

const HOME_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Permissions-Policy': 'geolocation=(), camera=(), microphone=(), payment=(), usb=()',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; frame-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'",
};

async function handleRequest(request, env, ctx) {
  const url = new URL(request.url);
  const selfOrigin = url.origin;

  if (HOME_PATHS.indexOf(url.pathname) !== -1) {
    return new Response(HOME_PAGE, { headers: HOME_HEADERS });
  }
  if (url.pathname === '/favicon.ico' || url.pathname === '/favicon.svg') {
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  }
  if (url.pathname === '/__dw/fav') {
    return handleFavicon(url, request, env, ctx);
  }
  if (url.pathname === '/robots.txt') {
    return new Response('User-agent: *\nDisallow: /\n', {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  if (url.pathname.startsWith(PROXY_PREFIX)) {
    // Ouverture directe d'une URL proxy dans l'onglet du navigateur : on sert
    // l'interface, qui ouvrira la cible dans un onglet et affichera l'URL réelle.
    const dest = request.headers.get('Sec-Fetch-Dest') || '';
    if (request.method === 'GET' && dest === 'document') {
      return new Response(HOME_PAGE, { headers: HOME_HEADERS });
    }
    const target = targetFromProxyPath(url.pathname, url.search);
    if (!target) return errorPage('Adresse proxy invalide.', 400, {
      title: 'Adresse proxy invalide',
      detail: url.pathname,
    });
    return proxyRequest(target, request, env, ctx, selfOrigin);
  }

  // Filet de sécurité : une URL qui a « fuité » vers notre propre domaine (navigation
  // complète, `location.href = '/results'`, ressource créée par JS...) est rattachée
  // au site courant (Referer puis cookie), puis relancée dans le proxy.
  const rescued = rescueTarget(request, url, env, ctx, selfOrigin);
  if (rescued) return rescued;

  return errorPage('Page introuvable.', 404, { title: 'Page introuvable', url: url.href });
}

/* -------------------------------------------------------------------------- */
/*                          Encodage / décodage d'URL                         */
/* -------------------------------------------------------------------------- */

// Page d'accueil de l'interface : HTML + feuille de style + script client.
const HOME_PAGE = homeHtml
  .replace('/*__DW_CSS__*/', () => homeCss)
  .replace('<!--__DW_CLIENT__-->', () => '<script>\n' + clientJs + clientJs2 + clientJs3 + clientJs4 + '\n</script>');

