# AXHUB_

Coffre de fichiers perso gratuit et **chiffré de bout en bout**. On y entre avec deux clés :

1. un **code de 30 symboles** (majuscules, minuscules, chiffres, symboles) qui change toutes les 30 min, envoyé en MP par le bot Discord (intégré au Worker) ;
2. ta **phrase secrète**, qui chiffre tout dans le navigateur. Elle n'est jamais envoyée ni stockée.

GitHub, le Worker et le bot ne voient que des octets aléatoires : contenu, **noms, types, tags et taille réelle** sont chiffrés. Onglet OSINT intégré (12 outils + annuaire de 109 outils légaux).

```
docs/      site (GitHub Pages)          → https://exiozz.github.io/matrix-vault/
           crypto.js = chiffrement (AES-256-GCM, PBKDF2) · search.js = recherche/tri
worker/    Cloudflare Worker (gratuit)  → API, bot Discord (discord.js), relais du chat (chat.js)
stockage   Releases du repo privé exiozz/vault-data (1 release = 1 fichier chiffré, en morceaux de 95 Mo)
```

## Sécurité

| quoi | comment |
|---|---|
| clé maître | PBKDF2-SHA256, 600 000 itérations, sel aléatoire. Dérivée dans le navigateur, gardée en mémoire seulement |
| fichiers | une clé AES-256 aléatoire par fichier, elle-même chiffrée par la clé maître |
| contenu | AES-256-GCM par blocs de 1 Mio, ordre et fin authentifiés (rien ne peut être altéré, réordonné ni tronqué sans être détecté) |
| métadonnées | nom, type, tags, taille réelle, date d'origine : chiffrés (champ `m`) |
| taille | bourrage « Padmé » : la taille stockée ne trahit la vraie qu'à ~12 % près (4 Kio minimum) |
| sur GitHub | releases nommées par un identifiant aléatoire, `body` = `{v, size, parts, k, n, m}` : du base64 opaque |
| verrouillage | bouton « verrouiller », automatique après 15 min d'onglet caché, et à chaque rechargement |

⚠ **Phrase secrète oubliée = fichiers perdus.** Personne, ni toi, ni GitHub, ni le Worker, ne peut la retrouver.

Ce qui reste visible pour GitHub : le nombre de fichiers, les dates d'envoi, et la taille à ~12 % près.

Les anciens fichiers envoyés en clair sont signalés par ⚠ sur le site. Le bouton **tout chiffrer** les recopie chiffrés (nom, tags et date conservés), puis supprime l'original.

## Code d'accès

30 symboles tirés de cet alphabet de 66 caractères (`0 O o 1 I l` exclus), soit environ 181 bits :
`ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!#$%&+=?@^`

Il change à chaque heure pile et chaque demi-heure. Le Worker accepte aussi le code précédent pendant 2 min après la rotation, et le suivant 90 s avant. Sur le site, il suffit de coller le MP entier du bot : le code est extrait tout seul et la connexion part automatiquement.

## Chat pair à pair

Bulle en bas à droite, sur toutes les pages.
- **salon « coffre »** : les personnes connectées au coffre (même phrase secrète) se parlent entre elles.
- **+ lien d'invitation** : crée un salon et copie un lien valable 7 jours. La personne qui l'ouvre discute avec toi **sans code Discord et sans accès aux fichiers**. La clé du salon est après le `#` du lien : elle n'est jamais envoyée au serveur.

Les messages passent en direct entre navigateurs (WebRTC) et ne sont stockés nulle part. Le Worker (Durable Object `ChatRoom`) ne fait que présenter les navigateurs entre eux. Ces échanges sont chiffrés avec la clé du salon, donc il ne peut ni les lire ni s'interposer. 8 personnes maximum par salon.
À savoir : en pair à pair, les personnes du salon voient ton adresse IP. Sur certains réseaux très fermés (entreprise, 4G avec CGNAT strict), la connexion directe peut échouer : il n'y a pas de serveur relais (TURN).

## Session

Après le code, la session dure 1 h et se prolonge toute seule tant que le site est ouvert, jusqu'à 24 h. « Rester connecté » la garde entre les onglets et les redémarrages du navigateur. La phrase secrète, elle, est toujours redemandée après un rechargement.

## Recherche (sur le site)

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

## Bot Discord (intégré au Worker)

Plus d'hébergeur : le bot tourne dans le Worker Cloudflare, gratuitement.
- Toutes les 30 min (Cron Trigger), il t'envoie le nouveau code en MP et supprime l'ancien MP.
- Les commandes slash arrivent en HTTP sur `/api/discord` (signature Ed25519 vérifiée). Les réponses ne sont visibles que par toi, et tout autre compte que `OWNER_IDS` est refusé.

| commande | effet |
|---|---|
| `/code` | code d'accès actuel |
| `/stats` | nombre de fichiers, volume, fichiers encore en clair |
| `/remove id` | supprime un fichier (l'ID se copie sur le site) |
| `/aide` | rappel |

Le bot n'a pas la phrase secrète, donc il ne peut pas lire les noms. La recherche, l'aperçu, le renommage et les tags se font sur le site.

## Mise en place

1. **Token GitHub** : https://github.com/settings/personal-access-tokens/new → *Only select repositories* : `vault-data` → *Contents : Read and write*.
2. **Application Discord** : https://discord.com/developers/applications → *New Application* → *Bot* → *Reset Token*. Ton ID Discord : Paramètres → Avancés → Mode développeur, puis clic droit sur ton profil → *Copier l'identifiant*.
3. **Tout installer** (compte Cloudflare gratuit), dans `worker/` :
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\setup.ps1
   ```
   Déploie le Worker (site + bot + chat), enregistre les secrets, relie les commandes slash au Worker et met à jour `docs/config.js`.
4. **Inviter le bot** sur un serveur où tu es (pour qu'il puisse t'envoyer des MP). Le lien s'affiche à la fin du script.
5. Si tu avais l'**ancien bot Python** chez un hébergeur, **arrête-le** : il enverrait encore les anciens codes.

Changer `SEED` invalide tous les codes, sessions et liens d'invitation. Ça ne touche pas aux fichiers : ils dépendent seulement de ta phrase secrète.

### Mise à jour depuis l'ancienne version

1. Lance `setup.ps1` (étape 3). Il redéploie le Worker et installe le bot dedans.
2. Arrête l'ancien bot Python.
3. Ouvre le site, colle le MP du bot, choisis ta phrase secrète, puis clique **tout chiffrer** pour les anciens fichiers.
