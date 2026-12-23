export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
// User-Agent mobile générique : les sites servent alors leur version mobile,
// bien plus lisible dans un iframe sur téléphone (aucune donnée personnelle).
export const USER_AGENT_MOBILE =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

export function pickUserAgent(request) {
  const ua = (request && request.headers && request.headers.get('User-Agent')) || '';
  return /Mobi|Android|iPhone|iPod|Windows Phone/i.test(ua) ? USER_AGENT_MOBILE : USER_AGENT;
}

export const PROXY_PREFIX = '/_p/';

// En-têtes qui empêchent le contenu de s'afficher correctement : on les retire.
export const STRIPPED_HEADERS = [
  'Content-Security-Policy',
  'Content-Security-Policy-Report-Only',
  'X-Frame-Options',
  'Frame-Options',
  'Permissions-Policy',
  'Feature-Policy',
  'X-Content-Type-Options',
  'Strict-Transport-Security',
  'Cross-Origin-Opener-Policy',
  'Cross-Origin-Embedder-Policy',
  'Cross-Origin-Resource-Policy',
];

// En-têtes qui concernent la connexion TCP elle-même, pas le message HTTP :
// ils sont retirés avant d'écrire la requête dans un tunnel.
export const HOP_BY_HOP = [
  'Host',
  'Connection',
  'Keep-Alive',
  'Proxy-Connection',
  'Proxy-Authorization',
  'TE',
  'Trailer',
  'Transfer-Encoding',
  'Upgrade',
];
