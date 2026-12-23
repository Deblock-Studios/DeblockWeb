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
      else if (action === 'about') { openSettings(); var f = document.getElementById('about-field'); if (f) f.scrollIntoView({ block: 'start' }); }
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
  var DEFAULTS = { theme: 'dark', panicMode: 'tabs', panicUrl: 'https://fr.wikipedia.org', adblock: true, verticalTabs: 'top' };
  var THEMES = [
    { id: 'dark', label: 'Sombre', dot: '#202124', ring: '#8ab4f8' },
    { id: 'light', label: 'Clair', dot: '#f1f3f4', ring: '#1a73e8' },
    { id: 'amoled', label: 'Nuit', dot: '#000000', ring: '#8ab4f8' },
    { id: 'ocean', label: 'Océan', dot: '#0f2027', ring: '#4dd0e1' }
  ];
  var settings = { theme: DEFAULTS.theme, panicMode: DEFAULTS.panicMode, panicUrl: DEFAULTS.panicUrl, adblock: DEFAULTS.adblock, verticalTabs: DEFAULTS.verticalTabs };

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
        if (data.verticalTabs === 'left' || data.verticalTabs === 'right' || data.verticalTabs === 'top') settings.verticalTabs = data.verticalTabs;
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

  function applyTabsPos() {
    document.body.setAttribute('data-tabs-pos', settings.verticalTabs || 'top');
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
  var tabsPosRadios = document.querySelectorAll('input[name="tabs-pos"]');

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
    for (var j = 0; j < tabsPosRadios.length; j++) tabsPosRadios[j].checked = tabsPosRadios[j].value === (settings.verticalTabs || 'top');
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

  for (var ti = 0; ti < tabsPosRadios.length; ti++) {
    tabsPosRadios[ti].addEventListener('change', function () {
      settings.verticalTabs = this.value;
      saveSettings();
      applyTabsPos();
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
    settings = { theme: DEFAULTS.theme, panicMode: DEFAULTS.panicMode, panicUrl: DEFAULTS.panicUrl, adblock: DEFAULTS.adblock, verticalTabs: DEFAULTS.verticalTabs };
    saveSettings();
    applyTheme();
    applyTabsPos();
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
    else if (d.__deblock === 'nav' || d.__deblock === 'replace') applyChildNav(e.source, d.url, d.__deblock === 'nav');
    else if (d.__deblock === 'dev') {
      var dtTab = null;
      for (var di = 0; di < tabs.length; di++) if (tabs[di].frame && tabs[di].frame.contentWindow === e.source) { dtTab = tabs[di]; break; }
      if (!dtTab) return;
      if (d.kind === 'net') dtPushNet(dtTab, { method: d.method || 'GET', url: d.url || '', status: Number(d.status) || 0 });
      else if (d.kind === 'console') dtPush(dtTab, { kind: 'log', level: d.level, text: d.text || '' });
      else if (d.kind === 'err') dtPush(dtTab, { kind: 'log', level: 'err', text: d.text || '' });
    }
  });

  /* ------------------------------------------------------------------ */
  /*                              Démarrage                              */
  /* ------------------------------------------------------------------ */
  loadSettings();
  applyTheme();
  applyTabsPos();
  applyAdblockCookie();

  // Ouverture directe d'une URL proxy (/_p/https/site/...) dans la barre du
  // navigateur : on ouvre la cible dans un onglet et l'adresse affichée est
  // l'URL réelle du site.
  var bootTarget = null;
  try {
    bootTarget = fromProxyPath(location.pathname, location.search);
    if (bootTarget && location.hash) bootTarget += location.hash;
  } catch (e) {}
  if (bootTarget) { try { history.replaceState(null, '', '/'); } catch (e) {} }

  setInterval(updateBlockStats, 1200);
  updateBlockStats();

  // Un premier onglet vide : la page d'accueil (nouvel onglet) est affichée.
  createTab();
  if (bootTarget) navigate(bootTarget, true);
  input.focus();
})();
