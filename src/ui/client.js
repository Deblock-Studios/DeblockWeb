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

  // Les favicons passent par le proxy (endpoint /__dw/fav du Worker).
  var FAVICONS_READY = false;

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

  function onFrameLoad(tab) {
    if (tab.id === activeId) setBusy(false);
    var changed = false;
    // Titre réel de la page (le contenu proxifié est de même origine).
    try {
      var pageTitle = tab.frame.contentDocument ? tab.frame.contentDocument.title : '';
      if ((pageTitle || '') !== tab.title) { tab.title = pageTitle || ''; changed = true; }
    } catch (e) {}
    try {
      var loc = tab.frame.contentWindow.location;
      var target = fromProxyPath(loc.pathname, loc.search);
      if (target && loc.hash) target += loc.hash;
      if (target) {
        var prevHost = tab.favHost;
        tab.url = target;
        if (tab.historyStack.length) tab.historyStack[tab.histIndex] = target;
        if (tab.id === activeId) { input.value = target; updateButtons(); }
        var h = hostOf(target);
        if (h !== prevHost || (!tab.favOk && FAVICONS_READY)) { tab.favHost = h; tab.favOk = FAVICONS_READY && !!h; changed = true; }
      }
    } catch (e) {}
    if (changed) renderTabs();
  }

  function navigate(url, push) {
    if (!url) return;
    var t = activeTab();
    if (!t) t = createTab();
    navigateTo(t, url, push);
  }

  function openInNewTab(url) {
    if (!url) return;
    createTab(url);
  }

  function goHome() {
    var t = activeTab();
    if (t) {
      t.url = '';
      t.title = '';
      t.favHost = '';
      t.favOk = false;
      t.historyStack = [];
      t.histIndex = -1;
      t.frame.src = 'about:blank';
    }
    renderTabs();
    applyActive();
    input.focus();
  }

  function submitOmnibox() {
    var url = normalizeUrl(input.value);
    if (url) navigate(url, true);
    else input.blur();
  }

  /* ------------------------------------------------------------------ */
  /*                          Événements principaux                      */
  /* ------------------------------------------------------------------ */
  form.addEventListener('submit', function (e) { e.preventDefault(); submitOmnibox(); });
  goBtn.addEventListener('click', submitOmnibox);
  input.addEventListener('focus', function () { input.select(); });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { input.blur(); applyActive(); }
  });

  if (searchForm) {
    searchForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var url = normalizeUrl(searchInput.value);
      if (url) { searchInput.value = ''; navigate(url, true); }
    });
  }

  backBtn.addEventListener('click', function () {
    var t = activeTab();
    if (t && t.histIndex > 0) { t.histIndex--; navigateTo(t, t.historyStack[t.histIndex], false); }
  });
  fwdBtn.addEventListener('click', function () {
    var t = activeTab();
    if (t && t.histIndex < t.historyStack.length - 1) {
      t.histIndex++;
      navigateTo(t, t.historyStack[t.histIndex], false);
    }
  });
  reloadBtn.addEventListener('click', function () {
    var t = activeTab();
    if (t && t.url) {
      setBusy(true);
      try { t.frame.contentWindow.location.reload(); }
      catch (e) { t.frame.src = toProxyPath(t.url); }
    }
  });
  homeBtn.addEventListener('click', goHome);
  plusBtn.addEventListener('click', function () { createTab(); });
  panicBtn.addEventListener('click', function (e) { e.preventDefault(); runPanic(); });

  tabsEl.addEventListener('click', function (e) {
    var tabEl = e.target.closest ? e.target.closest('.tab') : null;
    if (!tabEl) return;
    var id = Number(tabEl.getAttribute('data-id'));
    if (e.target.closest && e.target.closest('.close')) { closeTab(id); return; }
    activateTab(id);
  });
  tabsEl.addEventListener('dblclick', function (e) {
    var tabEl = e.target.closest ? e.target.closest('.tab') : null;
    if (tabEl) createTab();
  });
  tabsEl.addEventListener('contextmenu', function (e) {
    var tabEl = e.target.closest ? e.target.closest('.tab') : null;
    if (!tabEl) return;
    e.preventDefault();
    var id = Number(tabEl.getAttribute('data-id'));
    var t = findTab(id);
    if (!t) return;
    openContextMenu(e.clientX, e.clientY, [
      { label: 'Recharger', action: function () { activateTab(id); reloadBtn.click(); }, disabled: !t.url },
      { label: 'Nouvel onglet', action: function () { createTab(); } },
      { label: 'Dupliquer', action: function () { if (t.url) createTab(t.url); }, disabled: !t.url },
      { sep: true },
      { label: 'Fermer', action: function () { closeTab(id); } },
      { label: 'Fermer les autres onglets', action: function () { closeOtherTabs(id); }, disabled: tabs.length < 2 },
      { label: 'Tout fermer (Panic)', action: runPanic, danger: true }
    ]);
  });

  // Onglet vide de la barre d'onglets : clic droit => nouvel onglet.
  document.getElementById('titlebar').addEventListener('contextmenu', function (e) {
    if (e.target.closest && e.target.closest('.tab')) return;
    e.preventDefault();
    openContextMenu(e.clientX, e.clientY, [
      { label: 'Nouvel onglet', action: function () { createTab(); } }
    ]);
  });

  /* -------------------------- Favoris (nouvel onglet) ----------------------- */
  function shortcutUrl(el) { return el.getAttribute('data-url'); }

  shortcutsEl.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('.shortcut') : null;
    if (!el) return;
    var url = shortcutUrl(el);
    if (e.ctrlKey || e.metaKey) openInNewTab(url);
    else navigate(url, true);
  });
  shortcutsEl.addEventListener('auxclick', function (e) {
    if (e.button !== 1) return;
    var el = e.target.closest ? e.target.closest('.shortcut') : null;
    if (el) { e.preventDefault(); openInNewTab(shortcutUrl(el)); }
  });
  shortcutsEl.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var el = e.target.closest ? e.target.closest('.shortcut') : null;
    if (!el) return;
    e.preventDefault();
    navigate(shortcutUrl(el), true);
  });
  shortcutsEl.addEventListener('contextmenu', function (e) {
    var el = e.target.closest ? e.target.closest('.shortcut') : null;
    if (!el) return;
    e.preventDefault();
    var url = shortcutUrl(el);
    openContextMenu(e.clientX, e.clientY, [
      { label: 'Ouvrir', action: function () { navigate(url, true); } },
      { label: 'Ouvrir dans un nouvel onglet', action: function () { openInNewTab(url); } },
      { label: "Copier l'adresse", action: function () { copyText(url); } }
    ]);
  });

  function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { toast('Adresse copiée'); }, function () { toast('Copie impossible'); });
        return;
      }
    } catch (e) {}
    toast('Copie impossible');
  }

  /* ------------------------- Raccourcis clavier ---------------------------- */
  document.addEventListener('keydown', function (e) {
    var mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && (e.key === 'l' || e.key === 'L')) {
      e.preventDefault(); input.focus(); input.select();
    } else if (mod && !e.altKey && (e.key === 't' || e.key === 'T')) {
      e.preventDefault(); createTab();
    } else if (mod && !e.altKey && (e.key === 'w' || e.key === 'W')) {
      e.preventDefault();
      var t = activeTab();
      if (t) closeTab(t.id);
    } else if (mod && e.shiftKey && (e.key === 'x' || e.key === 'X')) {
      e.preventDefault(); runPanic();
    } else if (mod && !e.altKey && (e.key === 'r' || e.key === 'R')) {
      e.preventDefault(); reloadBtn.click();
    } else if (e.key === 'Escape') {
      closePopovers();
    }
    if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); backBtn.click(); }
    if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); fwdBtn.click(); }
  });

  /* ------------------------------------------------------------------ */
  /*                    Menu principal et menu contextuel                 */
  /* ------------------------------------------------------------------ */
  function closePopovers() {
    if (menuEl) menuEl.hidden = true;
    if (ctxEl) ctxEl.hidden = true;
  }

  function placePopover(el, x, y, anchorRect) {
    el.hidden = false;
    var r = el.getBoundingClientRect();
    var left = x, top = y;
    if (anchorRect) {
      left = Math.min(anchorRect.right - r.width, window.innerWidth - r.width - 8);
      top = anchorRect.bottom + 6;
    }
    left = Math.max(8, Math.min(left, window.innerWidth - r.width - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - r.height - 8));
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }

  function openMenu() {
    closePopovers();
    var r = menuBtn.getBoundingClientRect();
    placePopover(menuEl, 0, 0, r);
  }

  function openContextMenu(x, y, items) {
    closePopovers();
    ctxEl.textContent = '';
    items.forEach(function (item) {
      if (item.sep) {
        var sep = document.createElement('div');
        sep.className = 'menu-sep';
        ctxEl.appendChild(sep);
        return;
      }
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'menu-item' + (item.danger ? ' danger' : '');
      btn.setAttribute('role', 'menuitem');
      btn.textContent = item.label;
      if (item.disabled) { btn.disabled = true; btn.style.opacity = '.45'; btn.style.cursor = 'default'; }
      btn.addEventListener('click', function () {
        closePopovers();
        if (!item.disabled) item.action();
      });
      ctxEl.appendChild(btn);
    });
    placePopover(ctxEl, x, y, null);
  }

  if (menuEl) {
    menuEl.addEventListener('click', function (e) {
      var item = e.target.closest ? e.target.closest('.menu-item') : null;
      if (!item) return;
      var action = item.getAttribute('data-action');
      closePopovers();
      if (action === 'new-tab') createTab();
      else if (action === 'settings') openSettings();
      else if (action === 'panic') runPanic();
      else if (action === 'about') { openSettings(); var f = document.getElementById('privacy-field'); if (f) f.scrollIntoView({ block: 'start' }); }
    });
  }

  document.addEventListener('click', function (e) {
    if (menuEl && !menuEl.hidden && !menuEl.contains(e.target) && e.target !== menuBtn && !menuBtn.contains(e.target)) menuEl.hidden = true;
    if (ctxEl && !ctxEl.hidden && !ctxEl.contains(e.target)) ctxEl.hidden = true;
  });
  window.addEventListener('resize', closePopovers);

  /* ------------------------------------------------------------------ */
  /*                             Paramètres                              */
  /* ------------------------------------------------------------------ */
  var SETTINGS_KEY = 'deblockweb_settings';
  var DEFAULTS = { theme: 'dark', panicMode: 'tabs', panicUrl: 'https://fr.wikipedia.org', adblock: true };
  var THEMES = [
    { id: 'dark', label: 'Sombre', dot: '#202124', ring: '#8ab4f8' },
    { id: 'light', label: 'Clair', dot: '#f1f3f4', ring: '#1a73e8' },
    { id: 'amoled', label: 'Nuit', dot: '#000000', ring: '#8ab4f8' },
    { id: 'ocean', label: 'Océan', dot: '#0f2027', ring: '#4dd0e1' }
  ];
  var settings = { theme: DEFAULTS.theme, panicMode: DEFAULTS.panicMode, panicUrl: DEFAULTS.panicUrl, adblock: DEFAULTS.adblock };

  function loadSettings() {
    try {
      var raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return;
      var data = JSON.parse(raw);
      if (data && typeof data === 'object') {
        if (data.theme) settings.theme = data.theme;
        if (data.panicMode) settings.panicMode = data.panicMode;
        if (typeof data.panicUrl === 'string' && data.panicUrl) settings.panicUrl = data.panicUrl;
        if (typeof data.adblock === 'boolean') settings.adblock = data.adblock;
      }
    } catch (e) {}
  }

  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) {}
  }

  // Le worker lit ce cookie pour savoir s'il doit bloquer pubs et traqueurs.
  function applyAdblockCookie() {
    try {
      document.cookie = 'dweb_ab=' + (settings.adblock !== false ? '1' : '0') + '; Path=/; SameSite=Lax; Max-Age=31536000';
    } catch (e) {}
  }

  function applyTheme() {
    var known = false;
    for (var i = 0; i < THEMES.length; i++) if (THEMES[i].id === settings.theme) known = true;
    document.body.setAttribute('data-theme', known ? settings.theme : 'dark');
  }

  function normalizePanicUrl(value) {
    var v = String(value || '').trim();
    if (!v) return DEFAULTS.panicUrl;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) v = 'https://' + v;
    return v;
  }

  // Action du bouton Panic.
  function runPanic() {
    if (settings.panicMode === 'redirect') {
      var url = normalizePanicUrl(settings.panicUrl);
      try { window.close(); } catch (e) {}
      setTimeout(function () { try { location.replace(url); } catch (e) {} }, 40);
      return;
    }
    closeAllTabs();
  }

  var overlay = document.getElementById('settings-overlay');
  var themeGrid = document.getElementById('theme-grid');
  var panicUrlInput = document.getElementById('panic-url');
  var adblockToggle = document.getElementById('adblock-toggle');
  var modeRadios = document.querySelectorAll('input[name="panic-mode"]');

  function renderThemeCards() {
    themeGrid.textContent = '';
    THEMES.forEach(function (t) {
      var card = document.createElement('div');
      card.className = 'theme-card' + (t.id === settings.theme ? ' selected' : '');
      card.setAttribute('data-theme-id', t.id);
      card.setAttribute('tabindex', '0');
      card.setAttribute('role', 'button');
      card.setAttribute('aria-pressed', t.id === settings.theme ? 'true' : 'false');
      var dot = document.createElement('span');
      dot.className = 'theme-dot';
      dot.style.background = t.dot;
      dot.style.borderColor = t.ring;
      card.appendChild(dot);
      var label = document.createElement('span');
      label.textContent = t.label;
      card.appendChild(label);
      themeGrid.appendChild(card);
    });
  }

  function syncSettingsUi() {
    renderThemeCards();
    for (var i = 0; i < modeRadios.length; i++) modeRadios[i].checked = modeRadios[i].value === settings.panicMode;
    panicUrlInput.value = settings.panicUrl;
    panicUrlInput.disabled = settings.panicMode !== 'redirect';
    if (adblockToggle) adblockToggle.checked = settings.adblock !== false;
  }

  function openSettings() {
    syncSettingsUi();
    overlay.hidden = false;
  }
  function closeSettings() { overlay.hidden = true; }

  themeGrid.addEventListener('click', function (e) {
    var card = e.target.closest ? e.target.closest('[data-theme-id]') : null;
    if (!card) return;
    settings.theme = card.getAttribute('data-theme-id');
    saveSettings();
    applyTheme();
    renderThemeCards();
  });
  themeGrid.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var card = e.target.closest ? e.target.closest('[data-theme-id]') : null;
    if (!card) return;
    e.preventDefault();
    settings.theme = card.getAttribute('data-theme-id');
    saveSettings();
    applyTheme();
    renderThemeCards();
  });

  for (var ri = 0; ri < modeRadios.length; ri++) {
    modeRadios[ri].addEventListener('change', function () {
      settings.panicMode = this.value;
      saveSettings();
      panicUrlInput.disabled = settings.panicMode !== 'redirect';
    });
  }

  if (adblockToggle) {
    adblockToggle.addEventListener('change', function () {
      settings.adblock = !!adblockToggle.checked;
      saveSettings();
      applyAdblockCookie();
    });
  }

  document.getElementById('theme-quick').addEventListener('click', function () {
    settings.theme = settings.theme === 'light' ? 'dark' : 'light';
    saveSettings();
    applyTheme();
    if (!overlay.hidden) renderThemeCards();
  });

  panicUrlInput.addEventListener('input', function () {
    settings.panicUrl = panicUrlInput.value;
    saveSettings();
  });
  panicUrlInput.addEventListener('blur', function () {
    settings.panicUrl = normalizePanicUrl(panicUrlInput.value);
    saveSettings();
    panicUrlInput.value = settings.panicUrl;
  });

  if (menuBtn && menuEl) menuBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    if (menuEl.hidden) openMenu(); else menuEl.hidden = true;
  });

  document.getElementById('settings-close').addEventListener('click', closeSettings);
  document.getElementById('settings-close-2').addEventListener('click', closeSettings);
  document.getElementById('settings-reset').addEventListener('click', function () {
    settings = { theme: DEFAULTS.theme, panicMode: DEFAULTS.panicMode, panicUrl: DEFAULTS.panicUrl, adblock: DEFAULTS.adblock };
    saveSettings();
    applyTheme();
    applyAdblockCookie();
    syncSettingsUi();
  });
  overlay.addEventListener('click', function (e) {
    if (e.target === overlay) closeSettings();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !overlay.hidden) closeSettings();
  });

  /* ------------------------------------------------------------------ */
  /*            Pont avec le bootstrap des pages proxifiées              */
  /* ------------------------------------------------------------------ */
  window.__deblockOpenTab = function (absUrl) {
    try {
      var t = createTab(absUrl);
      return t && t.frame ? t.frame.contentWindow : null;
    } catch (e) { return null; }
  };
  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin) return;
    var d = e.data;
    if (!d || !d.__deblock) return;
    if (d.__deblock === 'openTab' && d.url) window.__deblockOpenTab(d.url);
  });

  /* ------------------------------------------------------------------ */
  /*                              Démarrage                              */
  /* ------------------------------------------------------------------ */
  loadSettings();
  applyTheme();
  applyAdblockCookie();

  // Un premier onglet vide : la page d'accueil (nouvel onglet) est affichée.
  createTab();
  input.focus();
})();
