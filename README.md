# AXHUB_

Coffre de fichiers perso gratuit et **chiffré de bout en bout**. On y entre avec deux clés :

1. un **code de 30 symboles** (majuscules, minuscules, chiffres, symboles) qui change toutes les 30 min, envoyé en MP par ton bot Discord ;
2. ta **phrase secrète**, qui chiffre tout dans le navigateur. Elle n'est jamais envoyée ni stockée.

GitHub, le Worker et le bot ne voient que des octets aléatoires : contenu, **noms, types, tags et taille réelle** sont chiffrés. Onglet OSINT intégré (12 outils + annuaire de 109 outils légaux).

```
docs/      site (GitHub Pages)          → https://exiozz.github.io/matrix-vault/
           crypto.js = chiffrement (AES-256-GCM, PBKDF2) · search.js = recherche/tri
worker/    Cloudflare Worker (gratuit)  → API : code, sessions, stockage opaque vers GitHub
bot/       bot Discord en Python, gardé hors du repo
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

## Code d'accès (bot)

30 symboles tirés de cet alphabet de 66 caractères (`0 O o 1 I l` exclus), soit environ 181 bits :
`ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!#$%&+=?@^`

Le Worker accepte le code de la fenêtre courante, le précédent pendant 2 min après la rotation et le suivant 90 s avant (horloges décalées). **Le bot doit générer le même code** :

```python
import hmac, hashlib, time

ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!#$%&+=?@^"

def code_for(seed: str, window: int) -> str:
    out, ctr = [], 0
    while len(out) < 30:
        msg = f"pw2:{window}" if ctr == 0 else f"pw2:{window}:{ctr}"
        for b in hmac.new(seed.encode(), msg.encode(), hashlib.sha512).digest():
            if b < 198 and len(out) < 30:   # 198 = 3 × 66 : tirage sans biais
                out.append(ALPHABET[b % 66])
        ctr += 1
    return "".join(out)

def current_code(seed: str) -> str:
    return code_for(seed, int(time.time()) // 1800)

assert code_for("test", 12345) == "zyAqEAc!c=Y=A6y&!wYwJrR3?qq!rR"  # vecteur de test commun avec le Worker
```

Dans le MP, envoie le code **dans un bloc de code** (sinon Discord interprète certains symboles comme du formatage) :
`` f"```\n{code}\n```" ``. Sur le site, il suffit de coller le MP entier : le code est extrait tout seul et la connexion part automatiquement.

## Chat pair à pair

Bulle en bas à droite, sur toutes les pages.
- **salon « coffre »** : les personnes connectées au coffre (même phrase secrète) se parlent entre elles.
- **+ lien d'invitation** : crée un salon et copie un lien valable 7 jours. La personne qui l'ouvre discute avec toi **sans code Discord et sans accès aux fichiers**. La clé du salon est après le `#` du lien : elle n'est jamais envoyée au serveur.

Les messages passent en direct entre navigateurs (WebRTC) et ne sont stockés nulle part. Le Worker (Durable Object `ChatRoom`) ne fait que présenter les navigateurs entre eux. Ces échanges sont chiffrés avec la clé du salon, donc il ne peut ni les lire ni s'interposer. 8 personnes maximum par salon.
À savoir : en pair à pair, les personnes du salon voient ton adresse IP. Sur certains réseaux très fermés (entreprise, 4G avec CGNAT strict), la connexion directe peut échouer : il n'y a pas de serveur relais (TURN).

## Session

Après le code, la session dure 1 h et se prolonge toute seule tant que le site est ouvert, jusqu'à 24 h. « Rester connecté » la garde entre les onglets et les redémarrages du navigateur. La phrase secrète, elle, est toujours redemandée après un rechargement.

## Ce que le bot peut encore faire

Le bot n'a pas la phrase secrète, donc il ne peut pas lire les fichiers chiffrés. Il les voit comme `chiffré-<id>.bin`.
- `/code`, `/remove <id>` (l'ID se copie sur le site) et `/stats` (nombre et volume) marchent.
- `/recherche` ne trouve pas les noms. Les liens de téléchargement, `/renommer` et `/tags` sont refusés pour les fichiers chiffrés : tout ça se fait sur le site (aperçu → « renommer · tags »).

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

## Bot Discord

Réponses visibles par toi seul, refusées à tout autre compte que `OWNER_IDS` :
- `/recherche requete tri type page` : résultats paginés (⏮ ◀ ▶ ⏭), menus de tri et de type, liens de téléchargement valables 24 h
- `/stats` : volume par type, plus lourds, derniers ajouts, tags
- `/code` : code d'accès actuel
- `/aide` : syntaxe

Le code est envoyé en MP à chaque rotation (l'ancien MP est supprimé). Les commandes s'enregistrent toutes seules au démarrage.

## Mise en place

1. **Token GitHub** : https://github.com/settings/personal-access-tokens/new → *Only select repositories* : `vault-data` → *Contents : Read and write*.
2. **Bot Discord** : https://discord.com/developers/applications → *New Application* → *Bot* → *Reset Token*. Ton ID Discord : Paramètres → Avancés → Mode développeur, puis clic droit sur ton profil → *Copier l'identifiant*.
3. **Worker + préparation du bot** (compte Cloudflare gratuit), dans `worker/` :
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\setup.ps1
   ```
   Déploie le Worker, enregistre ses secrets, met à jour `docs/config.js` et crée `bot/.env`.
4. **Hébergeur** : envoie le dossier `bot/` seul (Python 3.9+), dépendances `pip install -r requirements.txt`, démarrage `python bot.py`. Mets les variables de `bot/.env` dans le panneau de l'hébergeur si tu n'envoies pas le fichier.
5. **Inviter le bot** : le lien s'affiche dans la console au démarrage (`…/oauth2/authorize?client_id=…&scope=bot+applications.commands&permissions=0`). Le bot doit partager un serveur avec toi pour t'envoyer les MP.

Changer `SEED` (dans le Worker **et** le bot) invalide tous les codes, sessions et liens partagés. Ça ne touche pas aux fichiers : ils dépendent seulement de ta phrase secrète.

### Mise à jour depuis la version sans chiffrement

1. Mets à jour le bot avec `code_for` ci-dessus (sinon ses codes ne seront plus acceptés).
2. `cd worker && npx wrangler deploy`.
3. Ouvre le site, connecte-toi, choisis ta phrase secrète, puis clique **tout chiffrer** pour les anciens fichiers.
