(function () {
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
  var viewport = document.querySelector('.viewport');

  // Un onglet = { id, url, title, historyStack, histIndex, frame }.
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

  function setBusy(busy) {
    if (spinner) spinner.classList.toggle('on', !!busy);
    if (busy) {
      loading.style.opacity = '1';
      loading.style.width = '72%';
    } else {
      loading.style.width = '100%';
      setTimeout(function () { loading.style.opacity = '0'; loading.style.width = '0'; }, 250);
    }
  }

  function activeTab() {
    for (var i = 0; i < tabs.length; i++) if (tabs[i].id === activeId) return tabs[i];
    return null;
  }

  function findTab(id) {
    for (var i = 0; i < tabs.length; i++) if (tabs[i].id === id) return tabs[i];
    return null;
  }

  function hostLabel(url) {
    try { return new URL(url).host; } catch (e) { return url || ''; }
  }

  // On affiche le TITRE de la page ; à défaut (page sans titre, encore en
  // chargement) on montre l'hôte, et « Nouvel onglet » pour un onglet vide.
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

  function renderTabs() {
    tabsEl.textContent = '';
    tabs.forEach(function (t) {
      var el = document.createElement('div');
      el.className = 'tab' + (t.id === activeId ? ' active' : '') + (t.fresh ? ' dw-enter' : '');
      el.setAttribute('data-id', String(t.id));
      if (t.url) el.title = t.url;

      var fav = document.createElement('span');
      fav.className = 'fav';
      el.appendChild(fav);

      var title = document.createElement('span');
      title.className = 'title';
      title.textContent = tabLabel(t);
      el.appendChild(title);

      var close = document.createElement('button');
      close.className = 'close';
      close.type = 'button';
      close.title = "Fermer l'onglet";
      close.textContent = '×';
      el.appendChild(close);

      tabsEl.appendChild(el);
    });
  }

  // Affiche l'iframe de l'onglet actif, ou la page d'accueil si l'onglet est vide.
  function applyActive() {
    var t = activeTab();
    tabs.forEach(function (x) {
      if (x.frame) x.frame.classList.toggle('visible', !!t && x.id === t.id && !!x.url);
    });
    if (t && t.url) newtab.classList.add('hidden');
    else newtab.classList.remove('hidden');
    input.value = t && t.url ? t.url : '';
    updateButtons();
  }

  function activateTab(id) {
    if (!findTab(id)) return;
    activeId = id;
    renderTabs();
    applyActive();
    if (!(activeTab() && activeTab().url)) input.focus();
  }

  function navigateTo(tab, url, push) {
    setBusy(true);
    if (url !== tab.url) tab.title = '';
    tab.url = url;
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
    var tab = { id: seq, url: '', title: '', historyStack: [], histIndex: -1, frame: null, fresh: true };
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
    // L'animation d'entrée ne doit pas rejouer aux rendus suivants.
    setTimeout(function () { tab.fresh = false; }, 240);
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

  // Fermeture d'un onglet avec un court fondu de sortie.
  function closeTab(id) {
    if (!findTab(id)) return;
    var el = tabsEl.querySelector('.tab[data-id="' + id + '"]');
    if (el && !el.classList.contains('dw-leave')) {
      el.classList.add('dw-leave');
      setTimeout(function () { removeTab(id); }, 160);
      return;
    }
    removeTab(id);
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
        tab.url = target;
        if (tab.historyStack.length) tab.historyStack[tab.histIndex] = target;
        if (tab.id === activeId) { input.value = target; updateButtons(); }
        changed = true;
      }
    } catch (e) {}
    if (changed) renderTabs();
  }

  function navigate(url, push) {
    if (!url) return;
    var t = activeTab();
    if (!t) t = createTab(); // aucun onglet ouvert : on en crée un
    navigateTo(t, url, push);
  }

  function goHome() {
    var t = activeTab();
    if (t) {
      t.url = '';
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
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    submitOmnibox();
  });
  goBtn.addEventListener('click', submitOmnibox);

  backBtn.addEventListener('click', function () {
    var t = activeTab();
    if (t && t.histIndex > 0) { t.histIndex--; navigate(t.historyStack[t.histIndex], false); }
  });
  fwdBtn.addEventListener('click', function () {
    var t = activeTab();
    if (t && t.histIndex < t.historyStack.length - 1) {
      t.histIndex++;
      navigate(t.historyStack[t.histIndex], false);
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

  // Nouvel onglet.
  plusBtn.addEventListener('click', function () { createTab(); });

  // Panic : comportement réglable (fermer les onglets, ou quitter + rediriger).
  panicBtn.addEventListener('click', function (e) {
    e.preventDefault();
    runPanic();
  });

  // Clic dans la barre d'onglets : fermer (croix) ou activer.
  tabsEl.addEventListener('click', function (e) {
    var el = e.target;
    var tabEl = el.closest ? el.closest('.tab') : null;
    if (!tabEl) return;
    var id = Number(tabEl.getAttribute('data-id'));
    if (el.closest && el.closest('.close')) { closeTab(id); return; }
    activateTab(id);
  });

  newtab.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-url]') : null;
    if (el) navigate(el.getAttribute('data-url'), true);
  });

  document.addEventListener('keydown', function (e) {
    var mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === 'l' || e.key === 'L')) {
      e.preventDefault(); input.focus(); input.select();
    } else if (mod && (e.key === 't' || e.key === 'T')) {
      e.preventDefault(); createTab();
    } else if (mod && (e.key === 'w' || e.key === 'W')) {
      e.preventDefault();
      var t = activeTab();
      if (t) closeTab(t.id);
    } else if (mod && e.shiftKey && (e.key === 'x' || e.key === 'X')) {
      e.preventDefault();
      runPanic();
    }
    if (e.altKey && e.key === 'ArrowLeft') backBtn.click();
    if (e.altKey && e.key === 'ArrowRight') fwdBtn.click();
  });

  /* ---------------------------------------------------------------- */
  /*          Paramètres (thème + comportement du bouton Panic)        */
  /* ---------------------------------------------------------------- */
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

  // Le worker lit ce cookie pour savoir s'il doit bloquer pubs et traqueurs.
  function applyAdblockCookie() {
    try {
      document.cookie = 'dweb_ab=' + (settings.adblock !== false ? '1' : '0') + '; Path=/; SameSite=Lax; Max-Age=31536000';
    } catch (e) {}
  }

  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) {}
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
      // window.close() n'est autorisé que pour une fenêtre ouverte par script :
      // on tente de fermer DeblockWeb, puis on redirige l'onglet courant.
      try { window.close(); } catch (e) {}
      setTimeout(function () { try { location.replace(url); } catch (e) {} }, 40);
      return;
    }
    closeAllTabs();
  }

  var overlay = document.getElementById('settings-overlay');
  var themeGrid = document.getElementById('theme-grid');
  var panicUrlInput = document.getElementById('panic-url');
  var settingsBtn = document.getElementById('settings');

  function renderThemeCards() {
    themeGrid.textContent = '';
    THEMES.forEach(function (t) {
      var card = document.createElement('div');
      card.className = 'theme-card' + (t.id === settings.theme ? ' selected' : '');
      card.setAttribute('data-theme-id', t.id);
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

  var modeRadios = document.querySelectorAll('input[name="panic-mode"]');
  var adblockToggle = document.getElementById('adblock-toggle');

  function syncSettingsUi() {
    renderThemeCards();
    for (var i = 0; i < modeRadios.length; i++) modeRadios[i].checked = modeRadios[i].value === settings.panicMode;
    panicUrlInput.value = settings.panicUrl;
    panicUrlInput.disabled = settings.panicMode !== 'redirect';
    if (adblockToggle) adblockToggle.checked = settings.adblock !== false;
  }

  function openSettings() { syncSettingsUi(); overlay.classList.add('open'); }
  function closeSettings() { overlay.classList.remove('open'); }

  themeGrid.addEventListener('click', function (e) {
    var card = e.target.closest ? e.target.closest('[data-theme-id]') : null;
    if (!card) return;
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
    if (overlay.classList.contains('open')) renderThemeCards();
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

  settingsBtn.addEventListener('click', openSettings);
  document.getElementById('settings-close').addEventListener('click', closeSettings);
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
    if (e.key === 'Escape' && overlay.classList.contains('open')) closeSettings();
  });

  // Point d'entrée pour le bootstrap des pages proxifiées : leurs liens
  // target=_blank et leurs appels à window.open doivent créer un onglet
  // DeblockWeb plutôt qu'un onglet du navigateur.
  window.__deblockOpenTab = function (absUrl) {
    try {
      var t = createTab(absUrl);
      return t && t.frame ? t.frame.contentWindow : null;
    } catch (e) { return null; }
  };
  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin) return;
    var d = e.data;
    if (!d || d.__deblock !== 'openTab' || !d.url) return;
    window.__deblockOpenTab(d.url);
  });

  loadSettings();
  applyTheme();
  applyAdblockCookie();

  // Un premier onglet vide : la page d'accueil est affichée.
  createTab();
  input.focus();
})();
