# WORLD INTELLIGENCE_

Plateforme OSINT privée : recherche centrale, fiches et carte des liens, outils OSINT, coffre de fichiers chiffré, applications et chat pair à pair. **Accès avec un pass** acheté sur le bot Discord.

Une fois connecté :
- **Accueil** : une barre de recherche qui reconnaît le type (email, domaine, IP, URL, téléphone, pseudo, nom), cherche dans les fiches et les fichiers, et prépare les outils OSINT adaptés (déjà remplis, à lancer un par un ou tous).
- **Cerveau d'une fiche** (bouton « Cerveau ») : la fiche en graphe interactif façon Obsidian (`docs/brain.js`) : la personne au centre, ses catégories (emails, téléphones, comptes, proches, liens, sources, chronologie…) puis chaque élément ; survol = mise en évidence, glisser, zoom, plein écran ; clic = copier, ouvrir, ou aller au cerveau d'une fiche liée.
- **Outils** (28, en 4 catégories avec filtre et recherche) : **Réseau** (DNS, WHOIS, IP, sous-domaines, DNS inverse, sous-réseau, en-têtes & redirections, certificats TLS, propagation DNS) · **Cybersécurité** (audit des en-têtes de sécurité noté A à F, sécurité email SPF/DMARC/MTA-STS, fiche CVE NVD, security.txt, analyse d'URL suspecte, mot de passe créer/évaluer, JWT, hash) · **OSINT** (archives web, email, pseudo, dorks, image inversée, EXIF, entreprise française, téléphone, coordonnées → lieu) · **Utilitaires** (décodeur, dates). Les outils « local » tournent dans le navigateur et ne comptent pas dans le quota de recherches.
- **Archives de pages** (onglet OSINT, ou « archiver une page » dans une fiche) : copie autonome de la page (styles et images intégrés, scripts retirés), chiffrée dans le coffre, avec une **clé `ARC-…`** à mettre dans une fiche ; la clé rouvre la page même si le site a disparu, pour tout membre connecté qui l'a (signée par le Worker, infalsifiable). Limite par jour : 10 (Basique), 100 (Pro), illimité (Ultime).
- **Fiches** : un dossier par personne, organisation, pseudo, email, téléphone, domaine, lieu… avec champs, notes, sources, tags et liens entre fiches ; **carte des liens** interactive (glisser, zoomer, cliquer) ; export Markdown. Chaque fiche est un petit fichier chiffré : privée par défaut, publiable (lecture seule pour les autres), comptée dans l'espace.
- **Data** : graphiques sur tes fichiers et fiches (espace par type, ajouts par mois, fiches les plus liées, tags) ; **catalogue public des fuites connues** (Have I Been Pwned : service, date, ampleur, types de données exposées, sans aucune donnée personnelle), mis en cache 12 h par le Worker ; **mot de passe compromis ?** (Pwned Passwords, k-anonymat : seuls 5 caractères de l'empreinte SHA-1 quittent le navigateur).
- **Fichiers**, **OSINT**, **Applications** : la liste est dans `docs/apps.js` (un bloc par appli, mode d'emploi en tête du fichier).
- **Mon compte** : niveau, fin du pass, espace ; **clé d'export** (toutes tes fiches, privées comprises, dans une clé chiffrée à coller dans un autre navigateur ou compte) ; **sauvegarde complète .zip** (fichiers déchiffrés + fiches + index des tags, dates et publications), réimportable ici ou ailleurs — un .zip quelconque s'importe aussi (`docs/zip.js`, sans bibliothèque).

- **Compte** : créé sur le site en un clic, il donne une **clé** `AXK-` + 28 lettres/chiffres (seule son empreinte est stockée). `/lier` sur le bot relie la clé à ton Discord : ton pseudo Discord s'affiche sur le site. `/cle` en donne une nouvelle (l'ancienne est coupée ; fichiers et forfait restent) et crée le compte si tu n'en as pas.
- **Pass** (forfait) : 30 symboles, créé par un owner après paiement. `/forfait` l'attache au compte ; changer de forfait = attacher le nouveau. Un pass ne sert qu'à un compte ; les fichiers envoyés avec un ancien pass suivent le compte. **Basique est gratuit** : tout compte sans pass actif a les limites Basique.
- **Tes données suivent ton compte** : fichiers, fiches, archives et surveillances sont stockés (chiffrés) avec ton compte, pas dans le navigateur. Ta clé suffit sur n'importe quel appareil ; compte relié à Discord = clé récupérable avec `/cle`. Le .zip et la clé d'export ne sont que des sauvegardes facultatives.
- **Notifications** (cloche 🔔 du site + MP du bot, réglables dans Mon compte) : fin de pass dans 3 jours, connexion depuis un appareil inconnu, surveillance qui change, fiche publiée, parrainage.
- **A2F** (Mon compte → Paramètres, ou `/a2f`) : chaque connexion avec la clé doit être confirmée par le bouton « C'est moi » envoyé en MP par le bot (3 min).
- **Parrainage** : lien `?ref=<id du compte>` ; 3 filleuls qui attachent un pass = 7 jours de Pro (cumulables).
- **Codes promo** : créés par un owner (`/promo` ou panneau Admin), tapés par l'acheteur dans les tarifs (prix réduits affichés), comptés par l'owner au paiement.
- **Fiches en équipe** : ajoute un membre par son pseudo Discord ; l'équipe lit et modifie la fiche même privée. Chaque enregistrement est noté dans l'historique (qui, quand, quoi). **Frise** automatique (chronologie + champs datés) et **rapport PDF** (bouton PDF → « Enregistrer en PDF »).
- **Surveillance** (onglet Outils) : page web, DNS, certificats TLS d'un domaine, nouvelles CVE par mot-clé. Vérifiée par la tâche planifiée du Worker (toutes les 15 min, chaque surveillance au plus une fois par heure). Limites : Basique 3, Pro 20, Ultime 100.
- **Panneau Admin** (owners, sur le site) : chiffres, pass (créer, prolonger, changer de niveau, supprimer), comptes, codes promo, boutique et prix.
- **Niveaux** : Basique, Pro, Ultime. Durées : 1 jour, 1 semaine, 1 mois, à vie.
- **Fichiers** : chacun a son espace privé et peut **publier** un fichier (🌐) pour le rendre visible par tous les connectés.
- **Owners** (`OWNER_IDS`) : leur compte relié devient owner (rôle remis à jour à chaque `/lier`, `/compte`, `/cle`). `/cle` leur donne directement une clé owner. Ils voient tout, créent, prolongent et suppriment les pass. Il n'y a plus de code tournant.

```
docs/      site (GitHub Pages)           → https://getworldintel.vercel.app/
           index.html = page d'accueil publique + structure commune (barre latérale, chat, aperçu)
           onglets/   = le HTML de chaque onglet : accueil, fiches, fichiers, osint, data, applications, compte
           boot.js    = insère les onglets puis lance app.js (logique du site)
           crypto.js = chiffrement · search.js = recherche · chat.js = chat P2P · osint.js = outils
worker/    Cloudflare Worker (gratuit)   → API, comptes (Durable Object SQLite), relais du chat
bot/       bot Discord en Python          → chez ton hébergeur
stockage   Releases du repo privé GH_REPO (1 release = 1 fichier chiffré, en morceaux de 95 Mo)
```

## Niveaux

Réglés dans `worker/src/accounts.js` (`TIERS`) ; les descriptions affichées par `/acheter` sont dans `bot/lib.py`.

| niveau | espace | recherches OSINT / jour | outils OSINT |
|---|---|---|---|
| Basique | 2 Go | 20 | 4 premiers |
| Pro | 20 Go | 200 | tous |
| Ultime | 100 Go | illimitées | tous |

Les quotas d'espace et de recherches sont comptés et appliqués **par le serveur**.

## Sécurité

| quoi | comment |
|---|---|
| fichiers | chiffrés dans le navigateur (AES-256-GCM par blocs de 1 Mio, ordre et fin authentifiés) |
| clé d'un fichier | `HMAC(VAULT_KEY, nonce)` : calculée par le Worker, donnée seulement au propriétaire (ou à tous les connectés si le fichier est publié), jamais stockée |
| métadonnées | nom, type, tags, taille réelle : chiffrés aussi |
| taille | bourrage « Padmé » : la taille stockée ne trahit la vraie qu'à ~12 % près |
| sur GitHub | releases au nom aléatoire, contenu = octets aléatoires. GitHub ne voit que le nombre de fichiers, les dates et l'id (aléatoire) du propriétaire |
| pass | jamais stocké en clair (empreinte SHA-256), montré une seule fois à sa création |
| sessions | 1 h renouvelée automatiquement, 24 h max, coupées dès qu'un pass expire ou est supprimé |

⚠ **`VAULT_KEY` ne doit jamais changer ni se perdre** : c'est elle qui permet de relire tous les fichiers. Garde-en une copie hors ligne.

Les anciens fichiers (en clair, ou chiffrés avec l'ancienne phrase secrète) apparaissent chez les owners avec ⚠ / 🔑. Le bouton **tout convertir** les rechiffre au nouveau format, puis supprime l'original.

## Bot Discord (`bot/`)

| commande | qui | effet |
|---|---|---|
| `/acheter` | tous | offres et prix, comment payer (les mêmes que la section Tarifs du site) |
| `/lier` | tous | relie la clé de ton compte (AXK-…) à ce Discord ; ton pseudo s'affiche sur le site |
| `/forfait` | tous | attache un pass acheté à ton compte (ou change de forfait) |
| `/cle` | tous | nouvelle clé de compte (perdue, volée) ; crée le compte s'il n'existe pas ; clé owner pour les owners |
| `/compte` | tous | forfait, fin, espace, recherches du jour |
| `/delier` | tous | délie ton compte de ce Discord |
| `/a2f activer\|désactiver` | tous | double sécurité : connexion confirmée par bouton en MP |
| `/parrainage` | tous | ton lien et tes filleuls |
| `/promo creer\|liste\|utiliser\|supprimer` | owners | codes promo |
| `/pass creer niveau duree [note]` | owners | crée un pass après paiement, et te donne le message à envoyer à l'acheteur |
| `/pass liste` · `info` · `supprimer` · `prolonger` · `niveau` | owners | gestion des pass |
| `/boutique voir` · `prix niveau duree montant` · `paiement texte` · `lien url` · `intro texte` | owners | ce que voient les acheteurs, sur le site (Tarifs) **et** dans `/acheter` |
| `/stats` · `/remove id` | owners | fichiers |

Toutes les réponses ne sont visibles que par la personne qui tape la commande.

**Paiement manuel** : l'acheteur paie comme indiqué par `/boutique paiement`, un owner vérifie puis fait `/pass creer`. Prix, moyen de paiement et lien Discord sont stockés dans le Worker : un changement avec `/boutique` apparaît tout de suite sur le site et dans `/acheter`.

Fichiers à mettre chez l'hébergeur : `bot.py`, `lib.py`, `requirements.txt` + les variables `DISCORD_TOKEN`, `SEED` (la même que le Worker), `WORKER_URL`, `OWNER_IDS`, `SITE_URL` (dans le panneau, ou dans `env.txt` / `.env` à côté de `bot.py`). `python bot/test_lib.py` vérifie que le bot calcule les mêmes codes que le Worker.

## Chat pair à pair

Bulle en bas à droite.
- **salon « général »** : toutes les personnes connectées.
- **+ lien d'invitation** : un salon privé, lien valable 7 jours ; l'invité discute sans pass et sans accès aux fichiers. La clé du salon est après le `#` du lien, jamais envoyée au serveur.

Messages en direct entre navigateurs (WebRTC), stockés nulle part. Le Worker (Durable Object `ChatRoom`) ne fait que présenter les navigateurs entre eux, avec des échanges chiffrés par la clé du salon. 8 personnes maximum par salon. Les personnes du salon voient ton adresse IP. Sur des réseaux très fermés, la connexion directe peut échouer (pas de serveur relais).

## Recherche dans les fichiers

| syntaxe | effet |
|---|---|
| `mots libres` | tous doivent apparaître dans le nom ou les tags (accents ignorés) |
| `"phrase exacte"` · `-mot` · `a\|b` | phrase, exclusion, OU |
| `/regex/` | expression régulière sur le nom |
| `type:image\|video` | image, video, audio, doc, data, archive, code, app, other |
| `ext:pdf\|docx` · `tag:perso` · `tag:none` · `name:texte` | extension, tag, sans tag, nom seul |
| `size:>100mb` · `size:10mo..2go` | taille |
| `date:2026-11` · `date:7d` · `after:2026-01-01` · `before:3m` | dates absolues ou relatives |
| `sort:type,size-desc` | tri multi-clés : date, name, size, type, ext + `-asc`/`-desc` |


## Mise en place

1. **Token GitHub** : https://github.com/settings/personal-access-tokens/new → *Only select repositories* : le dépôt de stockage → *Contents : Read and write*.
2. **Application Discord** : https://discord.com/developers/applications → *New Application* → *Bot* → *Reset Token*. Ton ID Discord : Paramètres → Avancés → Mode développeur, puis clic droit sur ton profil → *Copier l'identifiant*.
3. **Worker** (compte Cloudflare gratuit), dans `worker/` :
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\setup.ps1
   ```
   Déploie le Worker, enregistre `GH_TOKEN`, `SEED` et `VAULT_KEY`, met à jour `docs/config.js` et crée `bot/.env`.
4. **Hébergeur** : envoie `bot/` (Python 3.9+, `pip install -r requirements.txt`), mets les variables, démarre `bot.py`.
5. **Inviter le bot** : le lien s'affiche dans la console du bot au démarrage.

Changer `SEED` coupe les sessions et les liens d'invitation, (mets la même dans le bot). Les pass et les fichiers ne sont pas touchés.
