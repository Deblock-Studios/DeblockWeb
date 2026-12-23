# DeblockWeb

DeblockWeb est un **navigateur web proxy** hébergé sur Cloudflare Workers. Il s'ouvre dans un onglet du navigateur et fournit sa propre interface (onglets, barre d'adresse, barre d'outils, page d'accueil, paramètres) pour visiter des sites à travers un proxy.

- Instance publique : https://web.deblock-studios.workers.dev
- Auteur : [Deblock Studios](https://deblock-studios.vercel.app)
- Code : un seul Worker (`src/worker.js`), sans dépendance à l'exécution.

## Ce que fait le projet

- **Interface de navigateur** : onglets, boutons précédent / suivant / recharger / accueil, barre d'adresse intégrée (affiche toujours l'URL d'origine du site), page d'accueil (nouvel onglet) avec favoris et favicons récupérés via le proxy (`/__dw/fav`), panneau de paramètres, 4 thèmes (sombre, clair, nuit AMOLED, océan).
- **Chargement progressif** : le HTML et le CSS sont relayés au fil de l'eau (ReadableStream / TransformStream) et réécrits par morceaux ; la page s'affiche dès réception du `<head>`.
- **Historique par onglet** : une seule entrée par navigation réelle, avec l'URL d'origine (liens, redirections, SPA via `history.pushState` / `replaceState`).
- **Onglets verticaux facultatifs** (gauche ou droite, désactivés par défaut, repli mobile en onglets horizontaux).
- **Mode lecture facultatif** : titre, paragraphes, listes, citations, images et tableaux dans un Shadow DOM ; réversible d'un clic.
- **Devtools intégrés facultatifs** : éléments / DOM, console (avec exécution de code dans l'iframe), réseau, erreurs.
- **Compteur de pubs / traqueurs bloqués** : 24 h glissantes et page en cours, stocké uniquement dans un cookie local (`dweb_blk`), aucune donnée envoyée ailleurs.
- **WebSockets relayés** (`wss://<notre domaine>/_p/https/...`).
- **Anonymisation** : l'adresse IP, les cookies bruts, le référent et les en-têtes du navigateur ne sont jamais transmis aux sites visités. Chaque site ne voit que ses propres cookies (préfixés `wp_<hôte>__`).
- **Bloqueur de publicités et de traqueurs** (facultatif, activé par défaut) : liste intégrée + EasyList, masquage cosmétique, page 451 pour les navigations vers un domaine bloqué.
- **Discrétion** : titre d'onglet neutre (« Espace de travail »), chemins neutres (`/`, `/notes`, `/cours`, `/docs`, `/espace`...), favicon vide, `robots.txt` en `Disallow: /`, bouton Panic (Ctrl+Maj+X).
- **Pages d'erreur claires** : code HTTP réel, URL demandée, détail technique.

## Architecture du proxy

### Principe : chemin miroir

Chaque site visité est servi sous un chemin miroir :

```
https://web.deblock-studios.workers.dev/_p/https/example.com/dossier/page.html?x=1
                                     ^^^^ ^^^^^ ^^^^^^^^^^^
                                     /_p/ protocole  hôte + chemin d'origine
```

Comme le chemin d'origine est conservé tel quel, les URLs relatives (`img/x.png`, `./chunk.js`, `../a`) se résolvent **nativement** dans le navigateur, sans avoir à réécrire le JavaScript.

### Traitement d'une requête

1. `handleRequest` (dans `src/worker.js`) :
   - chemins d'accueil neutres → page de l'interface (`HOME_PAGE`) ;
   - `/favicon.ico`, `/robots.txt` → réponses neutres ;
   - `/_p/...` → `proxyRequest` vers la cible ;
   - sinon → filet de sécurité `rescueTarget` (une URL qui a « fuité » vers notre domaine est rattachée au site courant via le cookie `dweb_origin` puis relancée dans le proxy), sinon 404.
2. `proxyRequest` :
   - validation de l'URL, blocage des adresses internes / locales (anti-SSRF) ;
   - bloqueur de pubs : un domaine listé n'est jamais contacté (204 pour une sous-ressource, page 451 pour une navigation) ;
   - `buildOutgoingHeaders` : retire tous les en-têtes personnels ou propres au proxy (`cookie`, `referer`, `origin`, `cf-*`, `x-forwarded-*`, `sec-fetch-*`, `sec-ch-*`...), puis reconstruit `Referer` / `Origin` vers l'URL réelle de la cible et `Cookie` avec uniquement les cookies du site ;
   - `fetch(..., { redirect: 'manual' })` (ou tunnel sortant optionnel via `PROXY_URL` / `PROXY_CONFIG` : HTTP CONNECT, SOCKS5, SOCKS4) ;
   - redirections 3xx : `Location` réécrit en URL proxy, cookies de redirection conservés ;
   - HTML : `streamHtml` (ou `rewriteHtml` en repli) réécrit les attributs d'URL (`href`, `src`, `action`, `srcset`, formulaires, `style`, balises `<style>`, `<meta refresh>`...), retire les CSP / `integrity` / `ping`, injecte la cible (`<meta name="deblockweb-target">`), un `<base>` vers l'URL proxy du document, le CSS anti-pubs et le script `BOOTSTRAP` ;
   - CSS : `streamCss` / `rewriteCssUrls` réécrit `url()` et `@import` au fil de l'eau ;
   - WebSocket (`Upgrade: websocket`) : la requête est relayée telle quelle vers la cible ;
   - le reste (JS, images, polices, JSON, flux) est relayé tel quel, **en streaming** (`response.body`).
3. `BOOTSTRAP`, injecté dans chaque page HTML, patche côté navigateur : `fetch`, `XMLHttpRequest`, `window.open`, `target=_blank` (ouvre un nouvel onglet DeblockWeb), `history.pushState` / `replaceState`, `location.assign` / `replace`, `Element.setAttribute`, les setters `src` / `href` / `action`..., `navigator.sendBeacon`, `serviceWorker.register` et `document.cookie` (isolation des cookies par site).

### Cookies

- Les cookies posés par un site sont renommés `wp_<hôte>__<nom>` (hôte sans caractères spéciaux) et `Path=/`.
- Les attributs `Domain` sont retirés, `SameSite=None` sans `Secure` devient `Lax`.
- À l'envoi, seuls les cookies du site ciblé sont extraits et renvoyés sous leur nom d'origine.
- `document.cookie` est filtré côté navigateur par le même préfixe.
- `dweb_origin` (HttpOnly) mémorise le site courant pour `rescueTarget` ; `dweb_ab` (1/0) porte le réglage du bloqueur de pubs.

### Bloqueur de publicités

- Liste intégrée (régies et traqueurs majeurs) + EasyList chargée en arrière-plan puis mise en cache dans l'isolat.
- Seules les règles réseau `||domaine^` / `||domaine` sans option ni chemin sont retenues (pas de risque de casser un site).
- Règles cosmétiques `##sélecteur` converties en `display:none!important` (sélecteurs filtrés).
- Réglage : `ADBLOCK=off` (variable d'environnement) ou cookie `dweb_ab=0` (case dans les paramètres).

### Configuration

| Variable / secret | Rôle |
| --- | --- |
| `ADBLOCK` | `off` pour désactiver le bloqueur côté Worker |
| `ADBLOCK_LIST` | URL d'une autre liste au format EasyList |
| `PROXY_URL` | Proxy sortant optionnel (`http://...`, `socks5://...`, `socks4://...`) |
| `PROXY_FALLBACK` | `1` pour autoriser un repli direct si le proxy sortant échoue |

## Déployer

Prérequis : Node.js 18+ et un compte Cloudflare.

```bash
cd deblockweb
npx wrangler deploy
```

`wrangler.toml` définit le nom du Worker (`web`), le point d'entrée (`src/worker.js`) et la date de compatibilité.

Pour un développement local :

```bash
npx wrangler dev --local --port 3000
```

Aucune base de données, aucun stockage, aucune ressource tierce n'est nécessaire.

## Limites connues

- **Cloudflare voit votre adresse IP** : le Worker s'exécute chez Cloudflare, qui reste l'hébergeur et peut journaliser les connexions. Un proxy sortant (`PROXY_URL`) déplace la sortie mais pas l'entrée.
- **Sites hostiles aux centres de données** : captchas, 403 / 419 / 429 (Google, Reddit, Hacker News, Leboncoin, Stack Overflow, Ecosia...) ou réponses 202 anti-bot (Amazon, Booking). Le blocage vient du site, pas du proxy.
- **En-tête `Cf-Worker`** : Cloudflare ajoute `Cf-Worker: deblock-studios.workers.dev` aux requêtes sortantes ; le Worker ne peut pas le retirer.
- **WebSockets relayés mais non garantis** sur tous les sites ; **pas de DRM** (Netflix, Spotify...), **paiements** souvent refusés.
- **Empreinte du navigateur** : heure, langue (`fr-FR`), taille d'écran et caractéristiques du navigateur peuvent encore permettre une reconnaissance. Le User-Agent est fixé par le Worker (desktop ou mobile générique), pas aléatoire.
- **JavaScript non réécrit** : le `BOOTSTRAP` couvre les cas courants, mais certains scripts très particuliers (Web Workers, Service Workers, `import()` dynamiques, `Location` non patchable) peuvent échouer.
- **Une seule entrée d'historique par page** : le bouton retour de l'interface gère sa propre pile ; le bouton retour du navigateur ne reflète pas l'historique interne des onglets.
- **Pas de domaine neutre personnalisé** : l'adresse `web.deblock-studios.workers.dev` reste visible dans la barre du navigateur et dans l'historique.
- **Téléchargements** : relayés quand le navigateur le permet, sans garantie sur les gros fichiers.

## Structure du dépôt

```
README.md            ce fichier
wrangler.toml        configuration du Worker (nom, point d'entrée, règles)
docs/VEILLE.md       veille sur les projets comparables
src/
├── worker.js        point d'entrée : routage (accueil, favicon, /_p/, secours), assemblage de HOME_PAGE
├── ua.js            User-Agent, préfixe /_p/, listes d'en-têtes
├── proxy.js         requête proxy, en-têtes, cookies, favicons, flux (streaming), relais WebSocket, compteur, erreurs
├── upstream.js      proxy sortant optionnel (HTTP CONNECT, SOCKS4, SOCKS5)
├── adblock.js       bloqueur de publicités et de traqueurs
├── bootstrap.js     script injecté dans chaque page proxifiée
└── ui/
    ├── home.html    structure de l'interface (page d'accueil, panneaux, devtools)
    ├── style.css    thèmes et mise en page (dont onglets verticaux, mode lecture, devtools)
    ├── client.js    interface : onglets, barre d'adresse, historique, compteur
    ├── client2.js   suite : URL réelle dans l'iframe, navigation SPA, raccourcis, favoris
    ├── client3.js   suite : mode lecture, devtools intégrés
    └── client4.js   suite : raccourcis clavier, menus, paramètres, démarrage
```

Les fichiers `home.html`, `style.css` et `client*.js` sont importés comme du texte par Wrangler (règle `Text` dans `wrangler.toml`) puis assemblés dans la constante `HOME_PAGE`. Le client est découpé en quatre parties contiguës (même portée JS) pour rester lisible et modifiable.
