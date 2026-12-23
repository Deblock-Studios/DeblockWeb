  // URL réelle du document chargé dans l'iframe : la balise meta injectée par
  // le Worker fait foi (elle reste juste même après un redirect ou un
  // replaceState fait par le bootstrap).
  function frameTarget(tab) {
    try {
      var doc = tab.frame.contentDocument;
      if (doc) {
        var m = doc.querySelector('meta[name="deblockweb-target"]');
        if (m && m.getAttribute('content')) return m.getAttribute('content');
        var loc = tab.frame.contentWindow.location;
        var fromPath = fromProxyPath(loc.pathname, loc.search);
        if (fromPath) return fromPath + (loc.hash || '');
      }
    } catch (e) {}
    return null;
  }

  function onFrameLoad(tab) {
    if (tab.id === activeId) {
      setBusy(false);
      if (readerBtn) { readerBtn.classList.remove('on'); readerBtn.setAttribute('aria-pressed', 'false'); }
    }
    var changed = false;
    // Titre réel de la page (le contenu proxifié est de même origine).
    try {
      var pageTitle = tab.frame.contentDocument ? tab.frame.contentDocument.title : '';
      if ((pageTitle || '') !== tab.title) { tab.title = pageTitle || ''; changed = true; }
    } catch (e) {}
    var target = frameTarget(tab);
    if (target) {
      var own = !!tab.pendingUrl;
      tab.pendingUrl = '';
      var prevUrl = tab.historyStack[tab.histIndex];
      if (own || prevUrl === undefined) {
        // Navigation demandée par l'interface (ou 1er chargement) : l'entrée
        // courante est simplement confirmée (l'URL finale après redirect).
        if (tab.historyStack.length) tab.historyStack[tab.histIndex] = target;
        else { tab.historyStack = [target]; tab.histIndex = 0; }
      } else if (target !== prevUrl) {
        // Navigation réelle depuis la page (clic sur un lien, redirection JS) :
        // une seule nouvelle entrée d'historique, avec l'URL d'origine.
        tab.historyStack = tab.historyStack.slice(0, tab.histIndex + 1);
        tab.historyStack.push(target);
        tab.histIndex = tab.historyStack.length - 1;
      }
      tab.url = target;
      if (tab.id === activeId && document.activeElement !== input) input.value = target;
      if (tab.id === activeId) updateButtons();
      var h = hostOf(target);
      if (h !== tab.favHost || (!tab.favOk && FAVICONS_READY)) { tab.favHost = h; tab.favOk = FAVICONS_READY && !!h; changed = true; }
    }
    if (changed) renderTabs();
    if (tab.id === activeId && dtActive()) dtRender();
  }

  // Navigation interne d'une SPA (history.pushState / replaceState).
  function applyChildNav(win, url, push) {
    if (!url) return;
    // Filet : une URL de notre propre domaine n'est jamais affichée ; on
    // récupère la cible réelle si c'est un chemin proxy.
    try {
      if (url.indexOf(location.origin + '/_p/') === 0) {
        var tgt = fromProxyPath(url.slice(location.origin.length).split('#')[0], '');
        url = tgt || null;
      } else if (url.indexOf(location.origin + '/') === 0) {
        url = null;
      }
    } catch (e) {}
    if (!url || !/^https?:/i.test(url)) return;
    var t = null;
    for (var i = 0; i < tabs.length; i++) {
      if (tabs[i].frame && tabs[i].frame.contentWindow === win) { t = tabs[i]; break; }
    }
    if (!t) return;
    var prevUrl = t.historyStack[t.histIndex];
    t.url = url;
    if (push) {
      if (prevUrl !== url) {
        t.historyStack = t.historyStack.slice(0, t.histIndex + 1);
        t.historyStack.push(url);
        t.histIndex = t.historyStack.length - 1;
      }
    } else if (t.historyStack.length) {
      t.historyStack[t.histIndex] = url;
    }
    if (t.id === activeId) {
      if (document.activeElement !== input) input.value = url;
      updateButtons();
    }
    var h = hostOf(url);
    if (h !== t.favHost) { t.favHost = h; t.favOk = FAVICONS_READY && !!h; }
    renderTabs();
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
    updateBlockStats();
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
      t.pendingUrl = t.url;
      t.frame.src = toProxyPath(t.url);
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

  // Un favicon qui ne charge pas laisse la lettre de repli.
  function wireFavicon(img) {
    var box = img.parentNode;
    function ok() { box.classList.remove('no-img'); }
    function fail() { box.classList.add('no-img'); }
    img.addEventListener('load', function () { if (img.naturalWidth > 0) ok(); else fail(); });
    img.addEventListener('error', fail);
    if (img.complete) { if (img.naturalWidth > 0) ok(); else fail(); }
  }
  var favImgs = shortcutsEl.querySelectorAll('.favicon img');
  for (var fi = 0; fi < favImgs.length; fi++) wireFavicon(favImgs[fi]);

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

