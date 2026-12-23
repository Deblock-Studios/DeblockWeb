import { USER_AGENT } from './ua.js';
/* -------------------------------------------------------------------------- */
//
// Trois choses simples, sans moteur de filtrage complet :
//   1. blocage réseau : les règles « ||domaine^ » deviennent un jeu de noms
//      d'hôtes ; une requête vers un domaine listé renvoie un 204 ;
//   2. masquage (« cosmétique ») : les sélecteurs « ##sélecteur » sont
//      convertis en CSS `display:none!important` injecté dans les pages HTML ;
//   3. les exceptions « @@… » et les listes blanches sont ignorées.
//
// Configuration :
//   ADBLOCK=off          -> désactive complètement le bloqueur
//   ADBLOCK_LIST=<url>   -> autre liste au format EasyList / Adblock Plus

const ADBLOCK_DEFAULT_LIST = 'https://easylist.to/easylist/easylist.txt';
const ADBLOCK_MAX_HOSTS = 60000;
const ADBLOCK_MAX_COSMETIC = 800;

// Liste intégrée : bloque immédiatement, sans attendre le téléchargement d'EasyList
// (les régies publicitaires et traqueurs les plus courants).
const AD_HOSTS_BUILTIN = (
  'google-analytics.com googletagmanager.com googletagservices.com doubleclick.net googleadservices.com ' +
  'googlesyndication.com adservice.google.com 2mdn.net pagead2.googlesyndication.com partner.googleadservices.com ' +
  'app-measurement.com amazon-adsystem.com ads.amazon.com facebook.net connect.facebook.net pixel.facebook.com ' +
  'an.facebook.com analytics.twitter.com ads-twitter.com static.ads-twitter.com ads.linkedin.com px.ads.linkedin.com ' +
  'snap.licdn.com sc-static.net tr.snapchat.com ct.pinterest.com pintrk.com analytics.tiktok.com ' +
  'business-api.tiktok.com ads.tiktok.com hotjar.com static.hotjar.com script.hotjar.com mouseflow.com ' +
  'fullstory.com clarity.ms c.clarity.ms bat.bing.com ads.yahoo.com analytics.yahoo.com advertising.com ' +
  'adsrvr.org taboola.com cdn.taboola.com outbrain.com cdn.outbrain.com criteo.com criteo.net static.criteo.net ' +
  'adnxs.com ib.adnxs.com rubiconproject.com pubmatic.com openx.net casalemedia.com adroll.com quantserve.com ' +
  'scorecardresearch.com comscore.com moatads.com doubleverify.com adsafeprotected.com serving-sys.com ' +
  'smartadserver.com adform.net 1rx.io 3lift.com indexww.com teads.tv zemanta.com mgid.com revcontent.com ' +
  'sharethrough.com bidswitch.net demdex.net omtrdc.net everesttech.net bluekai.com krxd.net mathtag.com ' +
  'simpli.fi zeotap.com id5-sync.com crwdcntrl.net agkn.com hs-analytics.net hubspotlinks.com hsforms.net ' +
  'mktoresp.com eloqua.com pardot.com adsafeprotected.com tray.io segment.io api.segment.io cdn.segment.com ' +
  'mixpanel.com api.mixpanel.com amplify.amplitude.com api.amplitude.com analytics.tiktok.com ' +
  'pixel.rubiconproject.com ebayadservices.com adobedtm.com demdex.net everestjs.net ' +
  'pcookie.aliexpress.com acs.aliexpress.com cdn.onesignal.com onesignal.com ' +
  'google-analytics.l.google.com stats.g.doubleclick.net ad.doubleclick.net'
).split(/\s+/);

const BUILTIN_HOST_SET = new Set(AD_HOSTS_BUILTIN);

// Masquage intégré (cosmétique) : bannières publicitaires courantes.
const AD_COSMETIC_BUILTIN =
  '.adsbygoogle,ins.adsbygoogle,[id^="google_ads_iframe"],[id^="div-gpt-ad"],' +
  'iframe[src*="doubleclick.net"],iframe[src*="googlesyndication.com"],iframe[src*="amazon-adsystem.com"],' +
  '[data-ad-slot],[data-ad-client],.ad-banner,.advertisement,.ad-container,.ad-wrapper,' +
  '.pub-container,.banniere-pub,.publicite{display:none!important}';

let easylistData = null;
let easylistUrl = null;
let easylistPending = null;

function adblockEnabled(env) {
  let v = '';
  try {
    if (env && env.ADBLOCK) v = env.ADBLOCK;
    else if (typeof ADBLOCK !== 'undefined') v = ADBLOCK;
  } catch (e) {}
  return !/^(off|0|false|no)$/i.test(String(v || '').trim());
}

function adblockListUrl(env) {
  try {
    if (env && env.ADBLOCK_LIST) return String(env.ADBLOCK_LIST);
    if (typeof ADBLOCK_LIST !== 'undefined' && ADBLOCK_LIST) return String(ADBLOCK_LIST);
  } catch (e) {}
  return ADBLOCK_DEFAULT_LIST;
}

// Choix de l'utilisateur : cookie « dweb_ab » (1 = activé, 0 = désactivé).
function adblockOnFor(request, env) {
  if (!adblockEnabled(env)) return false;
  const raw = request.headers.get('Cookie') || '';
  const m = raw.match(/(?:^|;\s*)dweb_ab=([01])/);
  return m ? m[1] === '1' : true;
}

// Liste EasyList téléchargée en arrière-plan puis mise en cache dans l'isolat.
// La liste intégrée fonctionne toujours, même si EasyList n'est pas encore prête.
function getAdblock(env, ctx) {
  if (!adblockEnabled(env)) return null;
  const url = adblockListUrl(env);
  if (url !== easylistUrl) {
    easylistUrl = url;
    easylistData = null;
    easylistPending = null;
  }
  if (!easylistData && !easylistPending) {
    easylistPending = fetch(url, { headers: { 'User-Agent': USER_AGENT } })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error('HTTP ' + r.status))))
      .then((text) => { if (easylistUrl === url) easylistData = parseAdblock(text); })
      .catch(() => { if (easylistUrl === url) easylistPending = null; });
    if (ctx && ctx.waitUntil) { try { ctx.waitUntil(easylistPending); } catch (e) {} }
  }
  return {
    hosts: easylistData ? easylistData.hosts : null,
    css: AD_COSMETIC_BUILTIN + (easylistData && easylistData.css ? ',' + easylistData.css : ''),
  };
}

function isBlockedTarget(ad, hostname) {
  if (!ad) return false;
  if (isBlockedHost(BUILTIN_HOST_SET, hostname)) return true;
  if (ad.hosts && isBlockedHost(ad.hosts, hostname)) return true;
  return false;
}

function parseAdblock(text) {
  const hosts = new Set();
  const cosmetic = [];
  const lines = String(text || '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line[0] === '!') continue;
    if (line.startsWith('##')) {
      const sel = line.slice(2).trim();
      if (sel && cosmetic.length < ADBLOCK_MAX_COSMETIC && isSafeSelector(sel)) cosmetic.push(sel);
      continue;
    }
    if (line[0] === '#' || line.startsWith('@@')) continue;
    // On ne garde que les règles « ||domaine^ » ou « ||domaine » pures : les
    // règles avec un chemin ou des options ($...) ne peuvent pas être évaluées
    // ici et bloqueraient des sites entiers par erreur (ex. ||google.com/pagead/).
    if (line.startsWith('||') && hosts.size < ADBLOCK_MAX_HOSTS) {
      const m = line.slice(2).match(/^([A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z]{2,})\^?$/);
      if (m) hosts.add(m[1].toLowerCase());
    }
  }
  return {
    hosts,
    css: cosmetic.length ? cosmetic.join(',\n') + '{display:none!important}' : '',
  };
}

// Un sélecteur contenant des caractères CSS « décoratifs » (accolades, point-
// virgule, @…) casserait la page : on les refuse.
function isSafeSelector(sel) {
  if (!sel || sel.length > 200) return false;
  return !/[{};@<>\\]/.test(sel);
}

function isBlockedHost(hosts, hostname) {
  if (!hosts || !hosts.size) return false;
  const h = String(hostname || '').toLowerCase();
  if (!h) return false;
  if (hosts.has(h)) return true;
  let i = h.indexOf('.');
  while (i !== -1) {
    if (hosts.has(h.slice(i + 1))) return true;
    i = h.indexOf('.', i + 1);
  }
  return false;
}

function injectAdBlockCss(html, css) {
  const tag = '<style data-deblockweb="adblock">' + css + '</style>';
  if (/<head\b[^>]*>/i.test(html)) return html.replace(/<head\b[^>]*>/i, (m) => m + tag);
  return tag + html;
}

export { adblockOnFor, getAdblock, isBlockedTarget, isBlockedHost, parseAdblock, injectAdBlockCss };
