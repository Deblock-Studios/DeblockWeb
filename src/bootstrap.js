const BOOTSTRAP = `
(function () {
  if (window.__proxyPatched) return;
  window.__proxyPatched = true;

  var PREFIX = '/_p/';

  function metaTarget() {
    try {
      var m = document.querySelector('meta[name="deblockweb-target"]');
      if (m && m.getAttribute('content')) return m.getAttribute('content');
    } catch (e) {}
    return null;
  }

  function currentTarget() {
    var fromMeta = metaTarget();
    if (fromMeta) return fromMeta;
    try {
      var p = location.pathname;
      if (p.indexOf(PREFIX) === 0) {
        var rest = p.slice(PREFIX.length);
        var i = rest.indexOf('/');
        var scheme = rest.slice(0, i);
        rest = rest.slice(i + 1);
        var j = rest.indexOf('/');
        var host = j === -1 ? rest : rest.slice(0, j);
        var path = j === -1 ? '/' : rest.slice(j);
        return scheme + '://' + host + path + location.search;
      }
    } catch (e) {}
    return location.href;
  }

  function toProxy(abs) {
    var u = new URL(abs);
    return PREFIX + u.protocol.slice(0, -1) + '/' + u.host + u.pathname + u.search + u.hash;
  }

  // '/_p/https/host/path?x#h' -> '/path?x#h' (chemin relatif sur notre origine).
  function toOriginalPath(proxied) {
    try {
      var s = String(proxied || '');
      if (s.indexOf(PREFIX) !== 0) return null;
      var rest = s.slice(PREFIX.length);
      var i = rest.indexOf('/');
      var scheme = rest.slice(0, i);
      rest = rest.slice(i + 1);
      var j = rest.indexOf('/');
      var host = j === -1 ? rest : rest.slice(0, j);
      var path = j === -1 ? '/' : rest.slice(j);
      var u = new URL(scheme + '://' + host + path);
      return u.pathname + u.search + u.hash;
    } catch (e) { return null; }
  }

  // Les routeurs des SPA lisent location.pathname : on leur montre le chemin
  // D'ORIGINE du site (ex. « /movie/123 ») et non « /_p/https/site/movie/123 ».
  // Une seule entrée d'historique est modifiée (replaceState) : rien n'est ajouté.
  try {
    if (location.pathname.indexOf(PREFIX) === 0) {
      var tu = new URL(currentTarget());
      var realPath = tu.pathname + tu.search;
      history.replaceState(history.state, '', realPath + (location.hash || ''));
    }
  } catch (e) {}

  function proxify(u) {
    try {
      if (!u || typeof u !== 'string') return u;
      if (u.indexOf(PREFIX) === 0) return u;
      if (/^(data:|blob:|javascript:|mailto:|tel:|about:|#)/i.test(u)) return u;
      var abs = new URL(u, currentTarget()).href;
      if (/^https?:/i.test(abs)) return toProxy(abs);
    } catch (e) {}
    return u;
  }
  window.__proxify = proxify;

  // Devtools intégrés : console, erreurs et requêtes remontées à l'interface
  // (uniquement au parent DeblockWeb, même origine ; rien ne sort du navigateur).
  function dwPost(msg) {
    try {
      if (window.parent && window.parent !== window) {
        msg.__deblock = 'dev';
        window.parent.postMessage(msg, '*');
      }
    } catch (e) {}
  }
  function dwReal(u) {
    try { return new URL(String(u), currentTarget()).href; } catch (e) { return String(u); }
  }
  var _fetch = window.fetch;
  if (_fetch) {
    window.fetch = function (input, init) {
      var netUrl = null, netMethod = 'GET';
      try {
        netUrl = dwReal(typeof input === 'string' ? input : input && input.url ? input.url : location.href);
        netMethod = (init && init.method) || (input && input.method) || 'GET';
      } catch (e) {}
      try {
        if (typeof input === 'string') {
          input = proxify(input);
        } else if (input && input.url) {
          // On PRÉSERVE l'objet Request (méthode, corps, en-têtes...).
          var proxied = proxify(input.url);
          if (proxied !== input.url) {
            var absolute = proxied;
            try { absolute = new URL(proxied, location.href).href; } catch (e) {}
            try { input = new Request(absolute, input); }
            catch (e) { input = absolute; }
          }
        }
      } catch (e) {}
      var pr = _fetch.call(this, input, init);
      try {
        if (netUrl && pr && pr.then) {
          pr.then(function (r) { dwPost({ kind: 'net', method: netMethod, url: netUrl, status: r.status }); }, function () { dwPost({ kind: 'net', method: netMethod, url: netUrl, status: 0 }); });
        }
      } catch (e) {}
      return pr;
    };
  }

  var _xhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      var real = dwReal(url);
      this.__dwNet = { method: method, url: real };
      var self = this;
      this.addEventListener('loadend', function () { dwPost({ kind: 'net', method: self.__dwNet.method, url: self.__dwNet.url, status: self.status || 0 }); });
    } catch (e) {}
    try { arguments[1] = proxify(url); } catch (e) {}
    return _xhrOpen.apply(this, arguments);
  };

  try {
    ['log', 'info', 'warn', 'error', 'debug'].forEach(function (level) {
      var orig = console[level] ? console[level].bind(console) : function () {};
      console[level] = function () {
        var args = [];
        for (var i = 0; i < arguments.length; i++) {
          var a = arguments[i];
          try { args.push(typeof a === 'object' ? JSON.stringify(a).slice(0, 400) : String(a).slice(0, 400)); } catch (e) { args.push(String(a)); }
        }
        dwPost({ kind: 'console', level: level, text: args.join(' ') });
        return orig.apply(console, arguments);
      };
    });
    window.addEventListener('error', function (ev) {
      dwPost({ kind: 'err', text: (ev.message || 'Erreur') + ' (' + String(ev.filename || '').split('/').slice(-1)[0] + ':' + (ev.lineno || 0) + ')' });
    }, true);
    window.addEventListener('unhandledrejection', function (ev) {
      var r = ev.reason;
      dwPost({ kind: 'err', text: 'Promesse rejetée : ' + (r && r.message ? r.message : String(r)).slice(0, 300) });
    });
  } catch (e) {}

  // Ouvre les liens target=_blank / window.open dans un NOUVEL ONGLET
  // DeblockWeb, et non dans un onglet du navigateur.
  function absoluteTarget(raw) {
    try {
      var v = String(raw || '').trim();
      if (!v) return null;
      if (/^(data:|blob:|javascript:|about:|mailto:|tel:|sms:|#)/i.test(v)) return null;
      var abs = new URL(v, currentTarget()).href;
      if (/^https?:/i.test(abs)) return abs;
    } catch (e) {}
    return null;
  }

  function notifyOpen(absUrl) {
    try {
      if (window.parent && window.parent !== window &&
          typeof window.parent.__deblockOpenTab === 'function') {
        return window.parent.__deblockOpenTab(absUrl);
      }
    } catch (e) {}
    try { window.parent.postMessage({ __deblock: 'openTab', url: absUrl }, '*'); } catch (e) {}
    return null;
  }

  var _windowOpen = window.open;
  window.open = function (url, name, features) {
    var abs = absoluteTarget(url);
    if (abs) return notifyOpen(abs);
    return _windowOpen.call(window, url, name, features);
  };

  function interceptNewTab(e, force) {
    var el = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!el) return false;
    var target = (el.getAttribute('target') || '').toLowerCase();
    var named = target && target !== '_self' && target !== '_parent' && target !== '_top';
    if (!named && !force && !(e.ctrlKey || e.metaKey || e.shiftKey)) return false;
    var abs = absoluteTarget(el.getAttribute('href'));
    if (!abs) return false;
    try { e.preventDefault(); } catch (err) {}
    notifyOpen(abs);
    return true;
  }

  document.addEventListener('click', function (e) { interceptNewTab(e, false); }, true);
  document.addEventListener('auxclick', function (e) { if (e.button === 1) interceptNewTab(e, true); }, true);

  // Sans ce patch, une SPA qui fait history.pushState('/page') sortirait du
  // schéma de proxy et casserait la résolution des URLs suivantes.
  // pushState / replaceState : location garde le chemin d'origine du site et
  // l'interface (parent) est prévenue pour tenir à jour l'URL et l'historique.
  try {
    var _wrapHistory = function (fn, isPush) {
      return function (state, title, url) {
        var real = null;
        var rel = url;
        if (url != null && url !== '') {
          var s = String(url);
          // URL absolue sur notre propre origine (« https://nous/_p/https/site/route ») :
          // on ne garde que le chemin proxy.
          try {
            if (s.indexOf(location.origin + PREFIX) === 0) s = s.slice(location.origin.length);
          } catch (e0) {}
          // Un routeur qui lit notre <base href> nous passe déjà un chemin proxy
          // (« /_p/https/site/route ») : on reprend directement le chemin d'origine.
          var direct = toOriginalPath(s);
          if (direct != null) {
            rel = direct;
            try { real = new URL(direct, currentTarget()).href; } catch (e2) { real = null; }
          } else {
            try {
              real = new URL(s, currentTarget()).href;
              var orig = toOriginalPath(toProxy(real));
              if (orig) rel = orig;
            } catch (e) {}
          }
        }
        var out = fn.call(history, state, title, rel);
        try {
          if (real && window.parent && window.parent !== window) {
            window.parent.postMessage({ __deblock: isPush ? 'nav' : 'replace', url: real }, '*');
          }
        } catch (e) {}
        return out;
      };
    };
    history.pushState = _wrapHistory(history.pushState, true);
    history.replaceState = _wrapHistory(history.replaceState, false);
  } catch (e) {}

  // location.assign / location.replace (location.href n'est pas patchable, mais
  // le cookie de site courant sert alors de filet de sécurité côté worker).
  try {
    var _assign = location.assign.bind(location);
    location.assign = function (u) { try { u = proxify(u); } catch (e) {} return _assign(u); };
  } catch (e) {}
  try {
    var _replace = location.replace.bind(location);
    location.replace = function (u) { try { u = proxify(u); } catch (e) {} return _replace(u); };
  } catch (e) {}

  // document.cookie : chaque site ne voit que SES propres cookies (stockés
  // préfixés par hôte dans le navigateur), jamais ceux des autres sites.
  try {
    var dc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    if (dc && dc.get && dc.set) {
      var ckHost = '';
      try { ckHost = new URL(currentTarget()).hostname; } catch (e) {}
      var ckPrefix = 'wp_' + ckHost.replace(/[^a-z0-9]/gi, '_') + '__';
      Object.defineProperty(document, 'cookie', {
        configurable: true,
        get: function () {
          try {
            var all = dc.get.call(document) || '';
            var parts = all.split(/;\\s*/);
            var out = [];
            for (var i = 0; i < parts.length; i++) {
              if (parts[i].indexOf(ckPrefix) === 0) out.push(parts[i].slice(ckPrefix.length));
            }
            return out.join('; ');
          } catch (e) { return ''; }
        },
        set: function (v) {
          try { dc.set.call(document, ckPrefix + String(v) + '; Path=/'); } catch (e) {}
        }
      });
    }
  } catch (e) {}

  var _setAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    try {
      if (/^(src|href|action|poster|data|formaction)$/i.test(name) && typeof value === 'string') {
        value = proxify(value);
      }
    } catch (e) {}
    return _setAttribute.call(this, name, value);
  };

  function patchProp(proto, prop) {
    try {
      var d = Object.getOwnPropertyDescriptor(proto, prop);
      if (!d || !d.set) return;
      Object.defineProperty(proto, prop, {
        configurable: true,
        enumerable: d.enumerable,
        get: d.get,
        set: function (v) {
          try { if (typeof v === 'string') v = proxify(v); } catch (e) {}
          d.set.call(this, v);
        }
      });
    } catch (e) {}
  }
  patchProp(HTMLScriptElement.prototype, 'src');
  patchProp(HTMLImageElement.prototype, 'src');
  patchProp(HTMLLinkElement.prototype, 'href');
  patchProp(HTMLAnchorElement.prototype, 'href');
  patchProp(HTMLIFrameElement.prototype, 'src');
  patchProp(HTMLSourceElement.prototype, 'src');
  patchProp(HTMLVideoElement.prototype, 'src');
  patchProp(HTMLVideoElement.prototype, 'poster');
  patchProp(HTMLAudioElement.prototype, 'src');
  patchProp(HTMLFormElement.prototype, 'action');
  patchProp(HTMLObjectElement.prototype, 'data');
  patchProp(HTMLTrackElement.prototype, 'src');
  patchProp(HTMLInputElement.prototype, 'src');

  // WebSocket : ws:// et wss:// passent par notre domaine (jamais en direct).
  try {
    var _WS = window.WebSocket;
    if (_WS) {
      var DWWS = function (url, protocols) {
        try {
          var abs = new URL(String(url), currentTarget());
          if (abs.protocol === 'ws:' || abs.protocol === 'wss:') {
            var scheme = abs.protocol === 'wss:' ? 'https' : 'http';
            var path = PREFIX + scheme + '/' + abs.host + abs.pathname + abs.search;
            url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + path;
          }
        } catch (e) {}
        return protocols !== undefined ? new _WS(url, protocols) : new _WS(url);
      };
      DWWS.prototype = _WS.prototype;
      DWWS.CONNECTING = 0; DWWS.OPEN = 1; DWWS.CLOSING = 2; DWWS.CLOSED = 3;
      window.WebSocket = DWWS;
    }
  } catch (e) {}

  var _sendBeacon = navigator.sendBeacon && navigator.sendBeacon.bind(navigator);
  if (_sendBeacon) {
    navigator.sendBeacon = function (url, data) {
      try { url = proxify(url); } catch (e) {}
      return _sendBeacon(url, data);
    };
  }

  if (navigator.serviceWorker && navigator.serviceWorker.register) {
    var _swRegister = navigator.serviceWorker.register.bind(navigator.serviceWorker);
    navigator.serviceWorker.register = function (url, options) {
      try { url = proxify(url); } catch (e) {}
      return _swRegister(url, options);
    };
  }
})();
`;

/* -------------------------------------------------------------------------- */
/*                        Interface du navigateur (UI)                        */
/* -------------------------------------------------------------------------- */

export { BOOTSTRAP };
