(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /*                              Références DOM                         */
  /* ------------------------------------------------------------------ */
  var input = document.getElementById('url-input');
  var form = document.getElementById('nav-form');
  var goBtn = document.getElementById('go');
  var newtab = document.getElementById('newtab');
  var loading = document.getElementById('loading');
  var spinner = document.getElementById('spinner');
  var backBtn = document.getElementById('back');
  var fwdBtn = document.getElementById('forward');
  var reloadBtn = document.getElementById('reload');
  var homeBtn = document.getElementById('home');
  var tabsEl = document.getElementById('tabs');
  var plusBtn = document.getElementById('new-tab');
  var panicBtn = document.getElementById('panic');
  var viewport = document.getElementById('viewport');
  var menuBtn = document.getElementById('settings');
  var menuEl = document.getElementById('menu');
  var ctxEl = document.getElementById('ctxmenu');
  var toastEl = document.getElementById('toast');
  var searchForm = document.getElementById('search-form');
  var searchInput = document.getElementById('search-input');
  var shortcutsEl = document.getElementById('shortcuts');
  var stat24El = document.getElementById('stat-24h');
  var statPageEl = document.getElementById('stat-page');
  var blkChip = document.getElementById('blk-chip');
  var blkChipN = document.getElementById('blk-chip-n');
  var readerBtn = document.getElementById('reader');
  var dtBtn = document.getElementById('devtools-btn');
  var dtPanel = document.getElementById('devtools');
  var dtDom = document.getElementById('dt-dom');
  var dtLog = document.getElementById('dt-log');
  var dtNet = document.getElementById('dt-net');
  var dtInput = document.getElementById('dt-input');
  var dtForm = document.getElementById('dt-form');

  // Les favicons passent par le proxy (endpoint /__dw/fav du Worker).
  var FAVICONS_READY = true;

  var GLOBE_SVG =
    '<svg class="fav-globe" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/></svg>';

  /* ------------------------------------------------------------------ */
  /*                          État des onglets                           */
  /* ------------------------------------------------------------------ */
  // Un onglet = { id, url, title, historyStack, histIndex, frame, favHost, fresh }.
  var tabs = [];
  var activeId = null;
  var seq = 0;

  function toProxyPath(target) {
    var u = new URL(target);
    return '/_p/' + u.protocol.slice(0, -1) + '/' + u.host + u.pathname + u.search + u.hash;
  }

  function fromProxyPath(pathname, search) {
    try {
      if (pathname.indexOf('/_p/') !== 0) return null;
      var rest = pathname.slice(4);
      var i = rest.indexOf('/');
      var scheme = rest.slice(0, i);
      rest = rest.slice(i + 1);
      var j = rest.indexOf('/');
      var host = j === -1 ? rest : rest.slice(0, j);
      var path = j === -1 ? '/' : rest.slice(j);
      return scheme + '://' + host + path + (search || '');
    } catch (e) { return null; }
  }

  function normalizeUrl(value) {
    value = (value || '').trim();
    if (!value) return null;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
      if (/^https?:\/\//i.test(value)) return value;
      return 'https://duckduckgo.com/?q=' + encodeURIComponent(value);
    }
    if (/^localhost(:\d+)?(\/|$)/i.test(value) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(value))
      return 'http://' + value;
    if (value.indexOf(' ') === -1 && /^[^\s]+\.[^\s]{2,}/.test(value)) return 'https://' + value;
    return 'https://duckduckgo.com/?q=' + encodeURIComponent(value);
  }

  /* ------------------- Compteur de pubs/traqueurs bloqués ---------------- */
  // Le Worker tient à jour un cookie local « dweb_blk » (une entrée par heure).
  // Rien n'est envoyé ailleurs : l'interface additionne les 24 dernières heures.
  function readBlocked() {
    var now = Math.floor(Date.now() / 3600000), total = 0;
    try {
      var m = document.cookie.match(/(?:^|;\s*)dweb_blk=([^;]+)/);
      if (m) {
        decodeURIComponent(m[1]).split(',').forEach(function (part) {
          var b = part.split(':'), h = Number(b[0]), n = Number(b[1]);
          if (h >= now - 24 && h <= now && n > 0) total += n;
        });
      }
    } catch (e) {}
    return total;
  }

  function updateBlockStats() {
    var total = readBlocked();
    var t = activeTab();
    var page = 0;
    if (t && t.url) {
      if (typeof t.blockBase !== 'number') t.blockBase = total;
      page = Math.max(0, total - t.blockBase);
    }
    if (stat24El) stat24El.textContent = String(total);
    if (statPageEl) statPageEl.textContent = String(page);
    if (blkChip) {
      blkChip.hidden = !(page > 0);
      if (blkChipN) blkChipN.textContent = String(page);
    }
  }
  setInterval(updateBlockStats, 1200);

  function hostOf(url) {
    try { return new URL(url).hostname; } catch (e) { return ''; }
  }

  function hostLabel(url) {
    try { return new URL(url).host; } catch (e) { return url || ''; }
  }

  function setBusy(busy) {
    if (spinner) spinner.classList.toggle('on', !!busy);
    if (busy) {
      loading.classList.remove('done');
      loading.classList.add('on');
      loading.style.width = '';
    } else {
      loading.classList.remove('on');
      loading.classList.add('done');
      setTimeout(function () { loading.classList.remove('done'); }, 320);
    }
  }

  function toast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { toastEl.hidden = true; }, 2200);
  }

  function activeTab() {
    for (var i = 0; i < tabs.length; i++) if (tabs[i].id === activeId) return tabs[i];
    return null;
  }

  function findTab(id) {
    for (var i = 0; i < tabs.length; i++) if (tabs[i].id === id) return tabs[i];
    return null;
  }

  function tabLabel(t) {
    if (t && t.title) return t.title;
    if (t && t.url) return hostLabel(t.url);
    return 'Nouvel onglet';
  }

  function updateButtons() {
    var t = activeTab();
    backBtn.disabled = !t || t.histIndex <= 0;
    fwdBtn.disabled = !t || t.histIndex >= t.historyStack.length - 1;
  }

  /* ------------------------------------------------------------------ */
  /*                       Rendu des onglets / barre                     */
  /* ------------------------------------------------------------------ */
  function renderTabs() {
    tabsEl.textContent = '';
    tabs.forEach(function (t) {
      var el = document.createElement('div');
      el.className = 'tab' + (t.id === activeId ? ' active' : '') + (t.fresh ? ' dw-enter' : '') + (t.favOk ? ' has-fav' : '');
      el.setAttribute('data-id', String(t.id));
      el.setAttribute('role', 'tab');
      el.setAttribute('aria-selected', t.id === activeId ? 'true' : 'false');
      if (t.url) el.title = t.url;

      var fav = document.createElement('span');
      fav.className = 'fav';
      if (t.favOk && t.favHost) {
        var img = document.createElement('img');
        img.alt = '';
        img.src = '/__dw/fav?h=' + encodeURIComponent(t.favHost);
        img.addEventListener('error', function () {
          t.favOk = false;
          if (img.parentNode) img.parentNode.removeChild(img);
          el.classList.remove('has-fav');
          var letter = document.createElement('span');
          letter.className = 'fav-letter';
          letter.textContent = (t.favHost || '?').charAt(0).toUpperCase();
          fav.appendChild(letter);
        });
        fav.appendChild(img);
      }
      var letter = document.createElement('span');
      letter.className = 'fav-letter';
      letter.textContent = (t.favHost || hostOf(t.url) || '?').replace(/^www\./, '').charAt(0).toUpperCase();
      fav.appendChild(letter);
      var globe = document.createElement('span');
      globe.innerHTML = GLOBE_SVG;
      fav.appendChild(globe.firstChild);
      el.appendChild(fav);

      var title = document.createElement('span');
      title.className = 'title';
      title.textContent = tabLabel(t);
      el.appendChild(title);

      var close = document.createElement('button');
      close.className = 'close';
      close.type = 'button';
      close.title = "Fermer l'onglet";
      close.setAttribute('aria-label', "Fermer l'onglet");
      close.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      el.appendChild(close);

      tabsEl.appendChild(el);
    });
  }

  // Met à jour le favicon d'un onglet sans reconstruire la barre.
  function setTabFavicon(t, host) {
    if (!t) return;
    if (t.favHost === host && t.favOk) return;
    t.favHost = host || '';
    t.favOk = FAVICONS_READY && !!host;
    renderTabs();
  }

  // Affiche l'iframe de l'onglet actif, ou la page d'accueil si l'onglet est vide.
  function applyActive() {
    var t = activeTab();
    tabs.forEach(function (x) {
      if (x.frame) x.frame.classList.toggle('visible', !!t && x.id === t.id && !!x.url);
    });
    if (t && t.url) newtab.classList.add('hidden');
    else newtab.classList.remove('hidden');
    if (document.activeElement !== input) input.value = t && t.url ? t.url : '';
    updateButtons();
  }

  function activateTab(id) {
    if (!findTab(id)) return;
    activeId = id;
    renderTabs();
    applyActive();
    if (dtActive()) dtRender();
    if (!(activeTab() && activeTab().url)) input.focus();
  }

  /* ------------------------------------------------------------------ */
  /*                        Navigation et historique                     */
  /* ------------------------------------------------------------------ */
  function navigateTo(tab, url, push) {
    setBusy(true);
    if (url !== tab.url) { tab.title = ''; }
    tab.url = url;
    tab.pendingUrl = url;
    tab.blockBase = readBlocked();
    setTabFavicon(tab, hostOf(url));
    tab.frame.src = toProxyPath(url);
    if (push !== false) {
      tab.historyStack = tab.historyStack.slice(0, tab.histIndex + 1);
      tab.historyStack.push(url);
      tab.histIndex = tab.historyStack.length - 1;
    }
    renderTabs();
    applyActive();
  }

  function createTab(url) {
    seq++;
    var tab = {
      id: seq, url: '', title: '', historyStack: [], histIndex: -1,
      frame: null, fresh: true, favHost: '', favOk: false, pendingUrl: ''
    };
    var frame = document.createElement('iframe');
    frame.title = 'Contenu';
    frame.setAttribute(
      'sandbox',
      'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-same-origin allow-downloads'
    );
    frame.addEventListener('load', function () { onFrameLoad(tab); });
    tab.frame = frame;
    viewport.appendChild(frame);
    tabs.push(tab);
    activeId = tab.id;
    if (url) navigateTo(tab, url, true);
    else { renderTabs(); applyActive(); }
    setTimeout(function () { tab.fresh = false; }, 220);
    return tab;
  }

  function removeTab(id) {
    var idx = -1;
    for (var i = 0; i < tabs.length; i++) if (tabs[i].id === id) idx = i;
    if (idx < 0) return;
    var tab = tabs[idx];
    if (tab.frame && tab.frame.parentNode) tab.frame.parentNode.removeChild(tab.frame);
    tabs.splice(idx, 1);
    if (activeId === id) {
      var next = tabs[idx] || tabs[idx - 1] || null;
      activeId = next ? next.id : null;
    }
    renderTabs();
    applyActive();
  }

  function closeTab(id) {
    if (!findTab(id)) return;
    var el = tabsEl.querySelector('.tab[data-id="' + id + '"]');
    if (el && !el.classList.contains('dw-leave')) {
      el.classList.add('dw-leave');
      setTimeout(function () { removeTab(id); }, 140);
      return;
    }
    removeTab(id);
  }

  function closeOtherTabs(id) {
    tabs.slice().forEach(function (t) { if (t.id !== id) removeTab(t.id); });
    activateTab(id);
  }

  // Panic : ferme d'un coup TOUS les onglets (et leurs iframes).
  function closeAllTabs() {
    tabs.forEach(function (t) {
      if (t.frame && t.frame.parentNode) t.frame.parentNode.removeChild(t.frame);
    });
    tabs = [];
    activeId = null;
    renderTabs();
    applyActive();
    input.value = '';
    input.focus();
  }

