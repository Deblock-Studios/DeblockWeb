  /* ------------------------------------------------------------------ */
  /*                     Mode lecture (texte seul, réversible)           */
  /* ------------------------------------------------------------------ */
  // L'article est extrait de la page (titre, paragraphes, listes, citations,
  // images, tableaux) puis affiché dans un Shadow DOM : les styles du site, les
  // menus, publicités et barres latérales ne s'appliquent pas. Un second clic
  // (ou la touche Échap dans la page) retire le calque : la page reste intacte.
  var READER_KILL = 'script, style, noscript, iframe, object, embed, canvas, svg, nav, aside, footer, header, form, button, input, select, textarea, [role="navigation"], [role="banner"], [role="complementary"], [aria-hidden="true"], [class*="ad-"], [class*="-ad"], [id*="ad-"], [class*="ads"], [class*="cookie"], [class*="banner"], [class*="social"], [class*="share"], [class*="newsletter"], [class*="sidebar"], [class*="menu"]';

  function readerPick(doc) {
    var cands = [];
    var list = doc.querySelectorAll('article, main, [role="main"], #mw-content-text, .post-content, .entry-content, .article-content, #content, .content, .markdown-body');
    for (var i = 0; i < list.length; i++) cands.push(list[i]);
    cands.push(doc.body);
    var best = null, bestScore = 0, bestTitle = '';
    for (var j = 0; j < cands.length; j++) {
      try {
        var el = cands[j];
        if (!el) continue;
        var clone = el.cloneNode(true);
        var dead = clone.querySelectorAll(READER_KILL);
        for (var k = 0; k < dead.length; k++) if (dead[k].parentNode) dead[k].parentNode.removeChild(dead[k]);
        var ps = clone.querySelectorAll('p');
        var score = 0;
        for (var p = 0; p < ps.length; p++) score += (ps[p].textContent || '').trim().length;
        score += clone.querySelectorAll('li').length * 10;
        if (el !== doc.body) score *= 1.25;
        if (score > bestScore) {
          bestScore = score; best = clone;
          var h1 = el.querySelector('h1');
          bestTitle = (h1 && h1.textContent ? h1.textContent.trim() : '') || (doc.title || '').trim();
        }
      } catch (e) {}
    }
    return best ? { node: best, title: bestTitle || (doc.title || '').trim() } : null;
  }

  function readerClean(node) {
    var all = node.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var tag = el.tagName;
      if (tag === 'IMG') {
        var src = el.getAttribute('src') || '';
        var ok = /^\/\/_p\//.test(src) || src.indexOf('/_p/') === 0 || /^https?:/i.test(src);
        if (!ok || (el.getAttribute('width') && parseInt(el.getAttribute('width'), 10) < 40)) { el.parentNode.removeChild(el); continue; }
        el.removeAttribute('style'); el.removeAttribute('srcset'); el.removeAttribute('loading');
        el.setAttribute('loading', 'lazy');
        continue;
      }
      if (/^(H1|H2|H3|H4|P|UL|OL|LI|BLOCKQUOTE|PRE|CODE|FIGURE|FIGCAPTION|IMG|A|STRONG|EM|B|I|TABLE|THEAD|TBODY|TR|TD|TH|HR|BR|SPAN|DIV|SECTION|ARTICLE|SUP|SUB|MARK|ABBR|DL|DT|DD)$/.test(tag)) {
        if (tag !== 'A') { el.removeAttribute('style'); el.removeAttribute('class'); el.removeAttribute('id'); }
        else { el.removeAttribute('style'); el.removeAttribute('class'); el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener'); }
      } else {
        // Balise inconnue : on la remplace par son contenu.
        while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el);
        el.parentNode.removeChild(el);
      }
    }
    return node;
  }

  var READER_CSS =
    ':host{all:initial;display:block;color-scheme:light}' +
    '#wrap{position:fixed;inset:0;z-index:2147483000;overflow:auto;background:#fbfaf7;color:#1f2328;' +
    'font:18px/1.7 Georgia,"Iowan Old Style","Times New Roman",serif;padding:34px 18px 80px}' +
    'article{max-width:680px;margin:0 auto}' +
    'h1{font-size:32px;line-height:1.2;margin:0 0 8px;font-weight:700;letter-spacing:-.4px;color:#111}' +
    '.meta{font:13px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;color:#6b7280;margin-bottom:26px;padding-bottom:14px;border-bottom:1px solid #e5e7eb;word-break:break-all}' +
    'h2{font-size:24px;line-height:1.25;margin:30px 0 10px;color:#111}h3{font-size:20px;margin:24px 0 8px;color:#111}' +
    'p{margin:0 0 18px}a{color:#1d4ed8;text-decoration:none}a:hover{text-decoration:underline}' +
    'ul,ol{margin:0 0 18px;padding-left:26px}li{margin-bottom:6px}' +
    'blockquote{margin:0 0 18px;padding:4px 0 4px 18px;border-left:3px solid #c7cbd1;color:#444}' +
    'pre{background:#f1f1ee;border-radius:8px;padding:12px 14px;overflow:auto;font:14px/1.5 ui-monospace,Menlo,Consolas,monospace}' +
    'code{font:15px ui-monospace,Menlo,Consolas,monospace;background:#f1f1ee;padding:1px 4px;border-radius:4px}pre code{background:none;padding:0}' +
    'img{max-width:100%;height:auto;border-radius:8px;display:block;margin:10px auto}' +
    'figure{margin:0 0 18px}figcaption{font:13px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;color:#6b7280;text-align:center;margin-top:6px}' +
    'table{border-collapse:collapse;width:100%;margin:0 0 18px;font-size:15px}td,th{border:1px solid #d7dae0;padding:6px 8px;text-align:left}' +
    'hr{border:none;border-top:1px solid #e5e7eb;margin:26px 0}' +
    '#bar{position:fixed;top:12px;right:14px;z-index:1;font:13px/1 -apple-system,Segoe UI,Roboto,sans-serif}' +
    '#bar button{border:1px solid #d7dae0;background:#fff;color:#1f2328;border-radius:999px;padding:8px 14px;cursor:pointer;font:inherit;box-shadow:0 2px 8px rgba(0,0,0,.08)}' +
    '#bar button:hover{background:#f1f3f4}' +
    '@media (prefers-color-scheme:dark){#wrap{background:#17181b;color:#e6e6e3}h1,h2,h3{color:#fff}.meta{color:#9ca3af;border-color:#2c2e33}blockquote{color:#b9bdc4;border-color:#4b5563}pre,code{background:#22242a}pre code{background:none}td,th{border-color:#34363c}#bar button{background:#22242a;color:#e6e6e3;border-color:#3a3d44}a{color:#8ab4f8}}';

  function closeReader(doc, btn) {
    try {
      var old = doc.getElementById('dw-reader');
      if (old && old.parentNode) old.parentNode.removeChild(old);
    } catch (e) {}
    if (btn) { btn.classList.remove('on'); btn.setAttribute('aria-pressed', 'false'); }
  }

  function openReader(tab) {
    var doc = tab.frame.contentDocument;
    if (!doc || !doc.body) return;
    var picked = readerPick(doc);
    if (!picked) { toast('Aucun contenu lisible sur cette page'); return; }
    var node = readerClean(picked.node);
    var host = doc.createElement('div');
    host.id = 'dw-reader';
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    var style = doc.createElement('style');
    style.textContent = READER_CSS;
    var wrap = doc.createElement('div');
    wrap.id = 'wrap';
    var bar = doc.createElement('div');
    bar.id = 'bar';
    var btn = doc.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Quitter la lecture';
    bar.appendChild(btn);
    var article = doc.createElement('article');
    var h1 = doc.createElement('h1');
    h1.textContent = picked.title || 'Sans titre';
    var meta = doc.createElement('div');
    meta.className = 'meta';
    meta.textContent = tab.url || '';
    article.appendChild(h1);
    article.appendChild(meta);
    article.appendChild(node);
    wrap.appendChild(bar);
    wrap.appendChild(article);
    root.appendChild(style);
    root.appendChild(wrap);
    btn.addEventListener('click', function () { closeReader(doc, readerBtn); });
    doc.body.appendChild(host);
    readerBtn.classList.add('on');
    readerBtn.setAttribute('aria-pressed', 'true');
    wrap.scrollTop = 0;
  }

  function toggleReader() {
    var t = activeTab();
    if (!t || !t.url) { toast('Ouvrez une page pour activer le mode lecture'); return; }
    try {
      var doc = t.frame.contentDocument;
      if (doc && doc.getElementById('dw-reader')) { closeReader(doc, readerBtn); return; }
      openReader(t);
    } catch (e) { toast('Mode lecture indisponible sur cette page'); }
  }
  if (readerBtn) readerBtn.addEventListener('click', toggleReader);

  /* ------------------------------------------------------------------ */
  /*          Devtools intégrés : éléments, console, réseau, erreurs     */
  /* ------------------------------------------------------------------ */
  // Tout reste dans le navigateur : la console et les requêtes de la page
  // proviennent du bootstrap (postMessage) et le code saisi est exécuté dans
  // l'iframe proxifiée, donc toujours via le proxy (anonymisation intacte).
  var dtView = 'dom';
  var DT_MAX = 250;

  function dtActive() { return dtPanel && !dtPanel.hidden; }

  function dtPush(tab, entry) {
    if (!tab) return;
    if (!tab.logs) tab.logs = [];
    entry.t = Date.now();
    tab.logs.push(entry);
    if (tab.logs.length > DT_MAX) tab.logs.splice(0, tab.logs.length - DT_MAX);
    if (tab.id === activeId && dtActive() && dtView === 'console') dtRenderConsole(tab);
  }

  function dtPushNet(tab, entry) {
    if (!tab) return;
    if (!tab.netLog) tab.netLog = [];
    tab.netLog.push(entry);
    if (tab.netLog.length > DT_MAX) tab.netLog.splice(0, tab.netLog.length - DT_MAX);
    if (tab.id === activeId && dtActive() && dtView === 'net') dtRenderNet(tab);
  }

  function dtLine(cls, text) {
    var div = document.createElement('div');
    div.className = 'dt-line ' + cls;
    div.textContent = text;
    return div;
  }

  function dtRenderConsole(tab) {
    if (!dtLog) return;
    dtLog.textContent = '';
    (tab && tab.logs ? tab.logs : []).forEach(function (e) {
      if (e.kind === 'cmd' || e.kind === 'res') dtLog.appendChild(dtLine(e.kind, e.text));
      else dtLog.appendChild(dtLine(e.level === 'error' ? 'error' : e.level || 'log', (e.level === 'err' ? '[erreur] ' : '') + e.text));
    });
    if (!dtLog.childNodes.length) dtLog.appendChild(dtLine('info', 'Aucun message pour le moment. Les console.log(), erreurs et exceptions de la page apparaîtront ici.'));
    dtLog.scrollTop = dtLog.scrollHeight;
  }

  function dtRenderNet(tab) {
    if (!dtNet) return;
    dtNet.textContent = '';
    var list = tab && tab.netLog ? tab.netLog : [];
    if (!list.length) { dtNet.appendChild(dtLine('info', 'Aucune requête enregistrée depuis le chargement des devtools.')); return; }
    list.forEach(function (e) {
      var row = document.createElement('div');
      row.className = 'dt-net-row' + (e.status === 0 || e.status >= 400 ? ' bad' : '');
      var m = document.createElement('span'); m.textContent = e.method; row.appendChild(m);
      var s = document.createElement('span'); s.className = 'dt-net-status'; s.textContent = e.status === 0 ? 'échec' : String(e.status); row.appendChild(s);
      var u = document.createElement('span'); u.className = 'dt-net-url'; u.textContent = e.url; u.title = e.url; row.appendChild(u);
      dtNet.appendChild(row);
    });
  }

  function dtRenderDom(tab) {
    if (!dtDom) return;
    if (!tab || !tab.url) { dtDom.textContent = 'Ouvrez une page pour inspecter son DOM.'; return; }
    var doc = null;
    try { doc = tab.frame.contentDocument; } catch (e) {}
    if (!doc || !doc.documentElement) { dtDom.textContent = 'DOM indisponible sur cette page.'; return; }
    var lines = [], count = 0;
    function walk(node, depth) {
      if (count >= 350 || depth > 9) return;
      if (node.nodeType === 8) return;
      if (node.nodeType === 3) {
        var txt = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
        if (!txt) return;
        count++;
        lines.push('  '.repeat(depth) + JSON.stringify(txt.slice(0, 110)));
        return;
      }
      if (node.nodeType !== 1) return;
      var tag = node.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'link' || tag === 'meta') {
        if (tag === 'script' || tag === 'style') {
          count++;
          lines.push('  '.repeat(depth) + '<' + tag + (node.src ? ' src="' + node.getAttribute('src') + '"' : '') + '>…</' + tag + '>');
        }
        return;
      }
      count++;
      var attrs = '';
      var id = node.getAttribute('id');
      var cls = node.getAttribute('class');
      if (id) attrs += ' id="' + id + '"';
      if (cls) attrs += ' class="' + cls.slice(0, 60) + '"';
      if (node.getAttribute('href')) attrs += ' href="' + node.getAttribute('href').slice(0, 110) + '"';
      if (node.getAttribute('src')) attrs += ' src="' + node.getAttribute('src').slice(0, 110) + '"';
      lines.push('  '.repeat(depth) + '<' + tag + attrs + '>');
      for (var i = 0; i < node.childNodes.length; i++) walk(node.childNodes[i], depth + 1);
      if (!/^(img|br|hr|input|source|track|wbr|area|base|col|embed|param)$/.test(tag)) lines.push('  '.repeat(depth) + '</' + tag + '>');
    }
    try { walk(doc.documentElement, 0); } catch (e) {}
    dtDom.textContent = lines.join('\n') + (count >= 350 ? '\n… (arbre tronqué)' : '');
    dtDom.scrollTop = 0;
  }

  function dtRender() {
    var t = activeTab();
    if (!dtActive()) return;
    var tabsEls = dtPanel.querySelectorAll('.dt-tab');
    for (var i = 0; i < tabsEls.length; i++) tabsEls[i].classList.toggle('active', tabsEls[i].getAttribute('data-dt') === dtView);
    dtDom.hidden = dtView !== 'dom';
    document.getElementById('dt-console').hidden = dtView !== 'console';
    dtNet.hidden = dtView !== 'net';
    if (dtView === 'dom') dtRenderDom(t);
    else if (dtView === 'console') dtRenderConsole(t);
    else dtRenderNet(t);
  }

  function toggleDevtools(force) {
    if (!dtPanel) return;
    var show = typeof force === 'boolean' ? force : dtPanel.hidden;
    dtPanel.hidden = !show;
    if (dtBtn) { dtBtn.classList.toggle('on', show); dtBtn.setAttribute('aria-pressed', show ? 'true' : 'false'); }
    if (show) dtRender();
  }

  if (dtBtn) dtBtn.addEventListener('click', function () { toggleDevtools(); });
  if (dtPanel) {
    dtPanel.addEventListener('click', function (e) {
      var tabBtn = e.target.closest ? e.target.closest('.dt-tab') : null;
      if (tabBtn) { dtView = tabBtn.getAttribute('data-dt'); dtRender(); }
    });
    document.getElementById('dt-close').addEventListener('click', function () { toggleDevtools(false); });
    document.getElementById('dt-refresh').addEventListener('click', dtRender);
    document.getElementById('dt-clear').addEventListener('click', function () {
      var t = activeTab();
      if (t) { t.logs = []; t.netLog = []; }
      dtRender();
    });
  }
  if (dtForm) {
    dtForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var code = dtInput.value;
      if (!code.trim()) return;
      dtInput.value = '';
      var t = activeTab();
      if (!t || !t.url) { dtPush(t, { kind: 'res', text: 'Aucune page ouverte.' }); return; }
      dtPush(t, { kind: 'cmd', text: '› ' + code });
      var result;
      try {
        var w = t.frame.contentWindow;
        var r = w.eval(code);
        if (r && typeof r === 'object') {
          try { result = JSON.stringify(r).slice(0, 600); } catch (e2) { result = String(r); }
        } else result = String(r);
        if (result === undefined) result = 'undefined';
      } catch (err) {
        result = 'Erreur : ' + (err && err.message ? err.message : String(err));
      }
      dtPush(t, { kind: 'res', text: result.slice(0, 800) });
      dtRenderConsole(t);
      dtInput.focus();
    });
  }

