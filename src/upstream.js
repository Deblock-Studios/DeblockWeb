import { USER_AGENT, HOP_BY_HOP } from './ua.js';

// Proxy sortant optionnel (HTTP CONNECT / SOCKS4 / SOCKS5) via cloudflare:sockets.
// fetch() de Cloudflare ne sait pas passer par un proxy : on ouvre une vraie
// connexion TCP sortante avec connect(), on établit un tunnel, puis on parle
// HTTP/1.1 directement dans ce tunnel. Pour HTTPS, le tunnel est monté en TLS
// via startTls().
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

const CRLF = new Uint8Array([13, 10]);
const CRLFCRLF = new Uint8Array([13, 10, 13, 10]);
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

function readProxyConfig(env) {
  let raw = '';
  let fallbackRaw = '';
  try {
    if (env && env.PROXY_URL) raw = env.PROXY_URL;
    else if (typeof PROXY_URL !== 'undefined') raw = PROXY_URL;
    if (env && env.PROXY_FALLBACK) fallbackRaw = env.PROXY_FALLBACK;
    else if (typeof PROXY_FALLBACK !== 'undefined') fallbackRaw = PROXY_FALLBACK;
  } catch (e) {}

  raw = String(raw || '').trim();
  if (!raw) return null;
  if (!/^[a-z0-9+.-]+:\/\//i.test(raw)) raw = 'http://' + raw;

  try {
    const u = new URL(raw);
    const scheme = u.protocol.replace(':', '').toLowerCase();
    let kind;
    if (scheme === 'socks5' || scheme === 'socks5h') kind = 'socks5';
    else if (scheme === 'socks4' || scheme === 'socks4a' || scheme === 'socks') kind = 'socks4';
    else if (scheme === 'http' || scheme === 'https') kind = 'http';
    else return null;

    // Attention : new URL() retire le port par défaut du schéma (80 pour http,
    // 443 pour https). On ne peut donc pas distinguer « port omis » de
    // « port = 80 » : on applique le port standard du schéma, jamais 8080.
    const defaultPort = scheme === 'http' ? 80 : scheme === 'https' ? 443 : 1080;
    return {
      kind,
      host: u.hostname,
      port: u.port ? Number(u.port) : defaultPort,
      username: u.username ? decodeURIComponent(u.username) : '',
      password: u.password ? decodeURIComponent(u.password) : '',
      fallback: /^(1|on|true|yes)$/i.test(String(fallbackRaw || '')),
    };
  } catch (e) {
    return null;
  }
}

// cloudflare:sockets n'existe que dans le runtime Workers. On l'importe
// paresseusement (et on permet un remplacement via globalThis pour les tests).
let __dwConnect = null;
async function getConnect() {
  if (__dwConnect) return __dwConnect;
  if (typeof globalThis.__DW_CONNECT__ === 'function') {
    __dwConnect = globalThis.__DW_CONNECT__;
    return __dwConnect;
  }
  const mod = await import('cloudflare:sockets');
  __dwConnect = mod.connect;
  return __dwConnect;
}

/* --------------------------- Petits utilitaires --------------------------- */

function concatBytes(a, b) {
  if (!a || !a.length) return b ? b.slice() : new Uint8Array(0);
  if (!b || !b.length) return a.slice();
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function indexOfBytes(haystack, needle) {
  if (!needle.length) return 0;
  const limit = haystack.length - needle.length;
  outer: for (let i = 0; i <= limit; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function basicAuth(user, pass) {
  return btoa(String(user || '') + ':' + String(pass || ''));
}

// Lecture tamponnée d'un flux brut avec séparateurs ("\r\n\r\n") et tailles fixes.
function makeReader(socket) {
  const reader = socket.readable.getReader();
  let buf = new Uint8Array(0);
  let ended = false;

  async function pull() {
    if (ended) return false;
    const res = await reader.read();
    if (res.done) {
      ended = true;
      return false;
    }
    if (res.value && res.value.length) buf = concatBytes(buf, res.value);
    return true;
  }

  return {
    async readUntil(delim) {
      for (;;) {
        const idx = indexOfBytes(buf, delim);
        if (idx >= 0) {
          const head = buf.slice(0, idx);
          buf = buf.slice(idx + delim.length);
          return head;
        }
        if (!(await pull())) break;
      }
      if (buf.length) {
        const head = buf;
        buf = new Uint8Array(0);
        return head;
      }
      return null;
    },
    async readLine() {
      const bytes = await this.readUntil(CRLF);
      return bytes == null ? null : TEXT_DECODER.decode(bytes);
    },
    async readExactly(n) {
      while (buf.length < n && !ended) await pull();
      const out = buf.slice(0, Math.min(n, buf.length));
      buf = buf.slice(out.length);
      return out;
    },
    async readAll() {
      while (!ended) await pull();
      const out = buf;
      buf = new Uint8Array(0);
      return out;
    },
    leftover() {
      return buf;
    },
  };
}

function makeChannel(socket) {
  const writer = socket.writable.getWriter();
  return {
    socket,
    reader: makeReader(socket),
    write(bytes) {
      return writer.write(bytes);
    },
    close() {
      try {
        writer.close();
      } catch (e) {}
      try {
        socket.close();
      } catch (e) {}
    },
  };
}

function parseHttpHead(text) {
  const lines = text.split('\r\n');
  const statusLine = lines.shift() || '';
  const m = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})\s*(.*)$/);
  const headers = [];
  for (const line of lines) {
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    headers.push([line.slice(0, idx).trim(), line.slice(idx + 1).trim()]);
  }
  return {
    status: m ? Number(m[1]) : 0,
    statusText: m ? m[2] : '',
    headers,
  };
}

async function streamToBytes(stream) {
  if (!stream) return new Uint8Array(0);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function decompressBytes(bytes, encoding) {
  const enc = String(encoding || '').toLowerCase();
  const mode = enc.indexOf('br') !== -1 ? 'brotli' : enc.indexOf('deflate') !== -1 ? 'deflate' : 'gzip';
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(mode));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (e) {
    return bytes;
  }
}

async function readChunked(reader) {
  const parts = [];
  for (;;) {
    const line = await reader.readLine();
    if (line == null) break;
    const size = parseInt(line.split(';')[0].trim(), 16);
    if (!size || Number.isNaN(size)) {
      await reader.readLine(); // CRLF de fin
      break;
    }
    parts.push(await reader.readExactly(size));
    await reader.readLine(); // CRLF après le morceau
  }
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/* ------------------------------ Handshakes -------------------------------- */

async function httpConnectHandshake(ch, host, port, config) {
  let head =
    'CONNECT ' + host + ':' + port + ' HTTP/1.1\r\n' +
    'Host: ' + host + ':' + port + '\r\n' +
    'User-Agent: ' + USER_AGENT + '\r\n';
  if (config.username || config.password) {
    head += 'Proxy-Authorization: Basic ' + basicAuth(config.username, config.password) + '\r\n';
  }
  head += '\r\n';

  await ch.write(TEXT_ENCODER.encode(head));
  const headBytes = await ch.reader.readUntil(CRLFCRLF);
  if (!headBytes) throw new Error('réponse vide du proxy HTTP');
  const parsed = parseHttpHead(TEXT_DECODER.decode(headBytes));
  if (parsed.status !== 200) {
    throw new Error('le proxy HTTP a refusé le tunnel (HTTP ' + parsed.status + ')');
  }
}

async function socks5Handshake(ch, host, port, config) {
  const methods = config.username ? [0x00, 0x02] : [0x00];
  await ch.write(new Uint8Array([5, methods.length].concat(methods)));

  let reply = await ch.reader.readExactly(2);
  if (reply.length < 2 || reply[0] !== 5) throw new Error('réponse SOCKS5 invalide');
  if (reply[1] === 0xff) throw new Error('aucune méthode SOCKS5 acceptée par le proxy');

  if (reply[1] === 0x02) {
    if (!config.username) throw new Error('le proxy SOCKS5 exige une authentification');
    const ub = TEXT_ENCODER.encode(config.username);
    const pb = TEXT_ENCODER.encode(config.password || '');
    await ch.write(
      concatBytes(
        new Uint8Array([1, ub.length]),
        concatBytes(ub, concatBytes(new Uint8Array([pb.length]), pb))
      )
    );
    reply = await ch.reader.readExactly(2);
    if (reply.length < 2 || reply[1] !== 0) throw new Error('authentification SOCKS5 refusée');
  } else if (reply[1] !== 0x00) {
    throw new Error('méthode SOCKS5 non prise en charge (' + reply[1] + ')');
  }

  // Requête CONNECT avec le nom d'hôte (résolution DNS côté proxy).
  const hb = TEXT_ENCODER.encode(host);
  const req = new Uint8Array(5 + hb.length + 2);
  req[0] = 5;
  req[1] = 1;
  req[2] = 0;
  req[3] = 3;
  req[4] = hb.length;
  req.set(hb, 5);
  req[5 + hb.length] = (port >> 8) & 0xff;
  req[6 + hb.length] = port & 0xff;
  await ch.write(req);

  const head = await ch.reader.readExactly(4);
  if (head.length < 4 || head[1] !== 0) {
    throw new Error('connexion SOCKS5 refusée (code ' + (head[1] == null ? '?' : head[1]) + ')');
  }
  let skip;
  if (head[3] === 1) skip = 4;
  else if (head[3] === 4) skip = 16;
  else if (head[3] === 3) {
    const len = await ch.reader.readExactly(1);
    skip = len[0] || 0;
  } else {
    throw new Error('type d adresse SOCKS5 inconnu');
  }
  await ch.reader.readExactly(skip + 2);
}

async function socks4Handshake(ch, host, port, config) {
  const userId = TEXT_ENCODER.encode(config.username || '');
  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const ip = isIp ? host.split('.').map(Number) : [0, 0, 0, 1]; // 0.0.0.x => SOCKS4a

  let req = concatBytes(
    new Uint8Array([4, 1, (port >> 8) & 0xff, port & 0xff, ip[0], ip[1], ip[2], ip[3]]),
    concatBytes(userId, new Uint8Array([0]))
  );
  if (!isIp) req = concatBytes(req, concatBytes(TEXT_ENCODER.encode(host), new Uint8Array([0])));

  await ch.write(req);
  const reply = await ch.reader.readExactly(8);
  if (reply.length < 8 || reply[1] !== 0x5a) {
    throw new Error('connexion SOCKS4 refusée (code ' + (reply[1] == null ? '?' : reply[1]) + ')');
  }
}

/* --------------------------- Ouverture du canal --------------------------- */

async function openOutboundChannel(config, targetUrl) {
  const connect = await getConnect();
  const useTls = targetUrl.protocol === 'https:';
  const targetHost = targetUrl.hostname;
  const targetPort = Number(targetUrl.port || (useTls ? 443 : 80));

  // Un proxy HTTP n'a pas besoin de tunnel pour une cible http:// : on utilise
  // la « forme absolue » (GET http://host/path HTTP/1.1), comme un vrai proxy.
  const absoluteForm = config.kind === 'http' && !useTls;

  const socket = connect(
    { hostname: config.host, port: config.port },
    { secureTransport: useTls ? 'starttls' : 'off' }
  );
  if (socket.opened) await socket.opened;

  const base = makeChannel(socket);
  try {
    if (config.kind === 'http') {
      if (!absoluteForm) await httpConnectHandshake(base, targetHost, targetPort, config);
    } else if (config.kind === 'socks5') {
      await socks5Handshake(base, targetHost, targetPort, config);
    } else {
      await socks4Handshake(base, targetHost, targetPort, config);
    }
  } catch (e) {
    base.close();
    throw e;
  }

  if (useTls) {
    const secure = socket.startTls();
    return { channel: makeChannel(secure), absoluteForm };
  }
  return { channel: base, absoluteForm };
}

/* --------------------- Requête HTTP/1.1 sur le tunnel --------------------- */

async function proxyViaSocket(config, targetUrl, options) {
  const method = options.method || 'GET';
  const { channel: ch, absoluteForm } = await openOutboundChannel(config, targetUrl);

  try {
    let bodyBytes = null;
    if (options.body && method !== 'GET' && method !== 'HEAD') {
      bodyBytes = await streamToBytes(options.body);
    }

    const headers = new Headers(options.headers);
    for (const h of HOP_BY_HOP) headers.delete(h);
    headers.set('Host', targetUrl.host);
    if (!headers.get('User-Agent')) headers.set('User-Agent', USER_AGENT);
    if (!headers.get('Accept-Language')) headers.set('Accept-Language', 'fr-FR,fr;q=0.9,en;q=0.8');
    headers.set('Accept-Encoding', 'gzip');
    headers.set('Connection', 'close');
    headers.delete('Content-Length');
    if (config.kind === 'http' && absoluteForm && (config.username || config.password)) {
      headers.set('Proxy-Authorization', 'Basic ' + basicAuth(config.username, config.password));
    }
    if (bodyBytes) headers.set('Content-Length', String(bodyBytes.length));

    const requestTarget = absoluteForm ? targetUrl.href : targetUrl.pathname + targetUrl.search;
    let head = method + ' ' + requestTarget + ' HTTP/1.1\r\n';
    headers.forEach((value, name) => {
      head += name + ': ' + value + '\r\n';
    });
    head += '\r\n';

    await ch.write(TEXT_ENCODER.encode(head));
    if (bodyBytes && bodyBytes.length) await ch.write(bodyBytes);

    // En-têtes de réponse (on saute les réponses intermédiaires 1xx).
    let parsed;
    for (;;) {
      const headBytes = await ch.reader.readUntil(CRLFCRLF);
      if (!headBytes) throw new Error('le site distant n a rien renvoyé');
      parsed = parseHttpHead(TEXT_DECODER.decode(headBytes));
      if (parsed.status >= 100 && parsed.status < 200) continue;
      break;
    }

    const responseHeaders = new Headers();
    for (const [name, value] of parsed.headers) responseHeaders.append(name, value);

    const status = parsed.status;
    const noBody = method === 'HEAD' || status === 204 || status === 304;
    const transferEncoding = (responseHeaders.get('Transfer-Encoding') || '').toLowerCase();
    const lengthHeader = responseHeaders.get('Content-Length');

    let rawBody;
    if (noBody) rawBody = new Uint8Array(0);
    else if (transferEncoding.indexOf('chunked') !== -1) rawBody = await readChunked(ch.reader);
    else if (lengthHeader != null) rawBody = await ch.reader.readExactly(Number(lengthHeader) || 0);
    else rawBody = await ch.reader.readAll();

    ch.close();

    // Le corps est déjà dé-framé : on retire les en-têtes de transport.
    for (const h of ['Connection', 'Keep-Alive', 'Transfer-Encoding', 'Proxy-Authenticate', 'Proxy-Connection', 'Upgrade']) {
      responseHeaders.delete(h);
    }

    const contentType = (responseHeaders.get('Content-Type') || '').toLowerCase();
    const encoding = (responseHeaders.get('Content-Encoding') || '').toLowerCase();
    const isText =
      contentType.indexOf('text/html') !== -1 ||
      contentType.indexOf('application/xhtml') !== -1 ||
      contentType.indexOf('text/css') !== -1;

    let bodyOut = rawBody;
    if (isText && encoding) {
      // Le HTML/CSS doit être relu en clair pour être réécrit.
      bodyOut = await decompressBytes(rawBody, encoding);
      responseHeaders.delete('Content-Encoding');
    }
    if (!noBody) responseHeaders.set('Content-Length', String(bodyOut.length));

    return new Response(bodyOut.length ? bodyOut : null, {
      status,
      statusText: parsed.statusText,
      headers: responseHeaders,
    });
  } catch (e) {
    ch.close();
    throw e;
  }
}

export { readProxyConfig, proxyViaSocket };
