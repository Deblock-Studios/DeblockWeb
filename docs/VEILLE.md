# Veille concurrents — proxies web et navigateurs proxifiés

Mise à jour : décembre 2026. Synthèse des projets comparables à DeblockWeb, de ce
qu'ils apportent et de ce qui a été repris ici (ou reste à faire).

## 1. Kitesurf (Cloudflare, 2026)

- Navigateur « agent-first » sans moteur Chromium : moteur d'affichage en
  isolates V8 sur Workers, exécuté dans Browser Run, piloté par CDP/WebSocket.
- Points forts : très faible coût CPU/mémoire, sessions sans état, un seul
  composant (`SandboxOutbound`) touche le réseau, sortie pensée pour les agents
  (texte, captures), pas pour l'humain (pas d'onglets, pas de thèmes).
- Ce que DeblockWeb a déjà : sortie réseau centralisée dans le Worker (le
  navigateur ne contacte jamais les sites), légèreté d'un Worker unique.
- Ce qu'il manque : API d'automatisation (CDP), rendu sans moteur pour agents,
  sessions chiffrées multi-instances. Hors périmètre d'un navigateur humain.

## 2. Rammerhead (Titanium Network / Holy Unblocker)

- Proxy « session » : un identifiant de session dans l'URL, `localStorage` et
  cookies synchronisés côté serveur, ce qui permet de conserver ses connexions
  et de simuler fidèlement les requêtes avec cookies.
- Très bonne compatibilité (formulaires, sites à sessions, WebSockets),
  repli de Holy Unblocker pour les sites qui cassent Scramjet/Ultraviolet.
- Ce que DeblockWeb a déjà : cookies par hôte (`wp_<hôte>_…`) isolés entre
  sites, cookies de redirection conservés, WebSockets relayés via le proxy.
- Pistes : session multi-appareils, profil de cookies exportable (non retenu :
  contraire au principe « rien côté serveur »).

## 3. Ultraviolet / Scramjet (Titanium Network)

- Architecture en deux parties : service worker côté client (interception de
  toutes les requêtes, y compris dynamiques) + transport « bare » côté serveur.
- Points forts : réécriture fine du JS (imports, `fetch`, `WebSocket`,
  `Worker`, `history`, `location`), encodage d'URL configurable, support
  CAPTCHA/hCAPTCHA, listes noires, prévention de fuites, cache des ressources.
- Faiblesses : nécessite un service worker (donc HTTPS + scope), une bonne
  partie du JS est réécrite à la volée (fragile), Scramjet remplace désormais
  Ultraviolet.
- Ce que DeblockWeb a déjà : réécriture HTML/CSS au fil de l'eau (streaming),
  patchs JS (fetch/XHR/WebSocket/history/cookies/`src`,`href`), `<base href>`
  vers le proxy, `replaceState` du chemin d'origine pour les routeurs SPA,
  `Referer`/`Origin` traduits, en-têtes personnels supprimés.
- Piste non retenue ici : service worker (imposerait de servir le proxy à la
  racine du domaine et compliquerait le cloisonnement par onglet).

## 4. Holy Unblocker / InvisiProxy (Titanium Network)

- Moteurs interchangeables (Scramjet, Ultraviolet, Rammerhead), camouflage du
  titre et du favicon de l'onglet, « DOM masquerading » et randomisation des
  sources (invisiproxy), routage Tor/SOCKS5, liste de jeux, changement de
  région.
- Ce que DeblockWeb a déjà : titre d'onglet neutre, chemins neutres
  (`/notes`, `/docs`…), thèmes appliqués à toute l'interface, proxy sortant
  optionnel (`PROXY_URL`, CONNECT/SOCKS4/SOCKS5), blocage pub/traqueurs,
  Panic (fermeture de tous les onglets).
- Piste : randomisation des chemins neutres à chaque déploiement (simple).

## 5. Nebula (Titanium Network, 2026)

- Successeur de la génération Ultraviolet : transport repensé pour résister à
  l'analyse de trafic, meilleures performances sur les contenus volumineux
  (vidéo).
- Ce que DeblockWeb a déjà : flux relayés sans mise en tampon (streaming
  HTML/CSS, corps des médias relayé tel quel), cache HTTP des favicons.
- Piste : cache partagé des ressources statiques (images, polices) via l'API
  Cache de Cloudflare pour limiter la latence.

## 6. Tableau comparatif rapide

| Capacité | DeblockWeb | Ultraviolet/Scramjet | Rammerhead | Holy Unblocker |
| --- | --- | --- | --- | --- |
| Interface type navigateur (onglets, barre d'adresse, thèmes) | oui | non | non | non |
| Proxy par chemin (`/_p/…`) | oui | non (service worker) | non (session) | non |
| Réécriture HTML/CSS en streaming | oui | non (buffer) | non | non |
| Patch JS (fetch/XHR/WebSocket/history/cookies) | oui | oui (plus complet) | oui | oui |
| WebSockets | oui (relais) | oui | oui | oui |
| Cookies isolés par site | oui | oui | session | oui |
| Bloqueur pubs/traqueurs | oui + compteur 24 h local | listes noires | non | oui |
| Mode lecture / devtools intégrés | oui | non | non | non |
| Service worker client | non | oui | oui | oui |
| Sessions multi-appareils | non | non | oui | non |
| Tor / SOCKS5 | proxy sortant SOCKS4/5 | non | proxy HTTP | oui |

## 7. Améliorations intégrées pendant ce lot

1. Chargement progressif : HTML et CSS réécrits via `TransformStream` (le corps
   est relayé dès que le `<head>` arrive, sans attendre la page entière).
2. `<base href>` vers l'URL proxy + `history.replaceState` vers le chemin
   d'origine : les routeurs SPA (Vue, Angular, React) ne lisent plus
   `/_p/https/…` et les sites concernés (Sepia Search, Movix, JoinPeerTube)
   fonctionnent.
3. Historique par onglet : une seule entrée par navigation réelle (clic de
   lien, redirection, `pushState`), URL d'origine affichée dans la barre.
4. WebSockets relayés par le Worker (`wss://<domaine>/_p/https/…`).
5. Favicons des favoris récupérés côté Worker (cache Cloudflare, aucune
   requête directe du navigateur vers les sites).
6. Compteur de blocages 24 h dans un cookie local (buckets horaires) + compteur
   de la page en cours.
7. Onglets verticaux (gauche/droite), mode lecture, devtools (DOM, console,
   réseau, erreurs), focus neutre.

## 8. Pistes restantes (faisables)

- Cache Cloudflare des ressources statiques (images, polices) pour réduire la
  latence.
- Randomisation des chemins neutres de la page d'accueil.
- Proxy des `blob:`/`data:` générés par les sites (téléchargements).
- Capture audio/vidéo : `MediaSource` et DRM restent hors de portée.
