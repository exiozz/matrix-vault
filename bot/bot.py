"""Bot Discord d'AXHUB.

- Envoie le code d'accès en MP à chaque rotation (heure pile et demi-heure) et supprime l'ancien MP.
- /code, /stats, /remove, /aide : réponses visibles par toi seul, refusées à tout autre compte que OWNER_IDS.

Le bot n'a pas la phrase secrète : il ne peut ni lire les fichiers ni leurs noms (tout est chiffré
dans le navigateur). Il connaît seulement SEED, comme le Worker, pour calculer le même code.

Variables d'environnement (ou fichier .env à côté) :
  DISCORD_TOKEN  token du bot
  SEED           la même que celle du Worker
  WORKER_URL     https://….workers.dev
  OWNER_IDS      ton ID Discord (plusieurs : séparés par des virgules)
  SITE_URL       https://exiozz.github.io/matrix-vault/  (facultatif)
"""
import asyncio
import os
import time
from pathlib import Path

import aiohttp
import discord
from discord import app_commands

from lib import WINDOW, admin_token, current_code, format_size

MARK = "🔑"  # repère des MP de code (pour retrouver et supprimer l'ancien)


def load_env():
    """Lit .env (ou env.txt) à côté de bot.py. Une variable vide dans le panneau de l'hébergeur
    ne doit pas masquer la valeur du fichier."""
    here = Path(__file__).resolve().parent
    for name in (".env", "env.txt"):
        f = here / name
        if not f.exists():
            continue
        for line in f.read_text(encoding="utf-8-sig").splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                k, v = k.strip(), v.strip().strip('"').strip("'")
                if v and not os.environ.get(k, "").strip():
                    os.environ[k] = v


load_env()
TOKEN = os.environ.get("DISCORD_TOKEN", "").strip()
SEED = os.environ.get("SEED", "").strip()
WORKER = os.environ.get("WORKER_URL", "").strip().rstrip("/")
SITE = os.environ.get("SITE_URL", "").strip()
OWNERS = {int(x) for x in os.environ.get("OWNER_IDS", "").replace(" ", "").split(",") if x}
missing = [k for k, v in {"DISCORD_TOKEN": TOKEN, "SEED": SEED, "WORKER_URL": WORKER, "OWNER_IDS": OWNERS}.items() if not v]
if missing:
    raise SystemExit(
        f"Variables manquantes : {', '.join(missing)}.\n"
        "Mets-les dans le panneau de l'hébergeur (onglet Startup / Variables), ou dans un fichier .env ou env.txt "
        "à côté de bot.py, une par ligne : NOM=valeur"
    )


def code_message(code: str, left: int) -> str:
    return (
        f"{MARK} **Code d'accès** (encore {left // 60} min {left % 60:02d} s) :\n```\n{code}\n```"
        + (f"\n{SITE}" if SITE else "")
        + "\n-# Colle ce message entier sur le site, le code est extrait tout seul."
    )


async def worker(method: str, path: str):
    """Appel au Worker avec un jeton admin (signé avec SEED, valable 5 min)."""
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=30)) as s:
        async with s.request(method, WORKER + path, headers={"Authorization": f"Bearer {admin_token(SEED)}"}) as r:
            data = await r.json(content_type=None)
            if r.status >= 400:
                raise RuntimeError((data or {}).get("error") or f"Erreur {r.status}")
            return data


class Bot(discord.Client):
    def __init__(self):
        super().__init__(intents=discord.Intents.none())
        self.tree = app_commands.CommandTree(self)
        self.last_dm = {}  # owner id → message du dernier code

    async def setup_hook(self):
        await self.tree.sync()
        self.loop.create_task(self.rotation())

    async def on_ready(self):
        print(f"Connecté : {self.user} — commandes /code /stats /remove /aide enregistrées")
        print(f"Inviter le bot : https://discord.com/oauth2/authorize?client_id={self.user.id}&scope=bot+applications.commands&permissions=0")

    async def send_code(self):
        code, left = current_code(SEED)
        for uid in OWNERS:
            try:
                user = await self.fetch_user(uid)
                dm = user.dm_channel or await user.create_dm()
                # supprime l'ancien MP (y compris ceux d'avant un redémarrage du bot)
                old = [self.last_dm.get(uid)] if self.last_dm.get(uid) else [
                    m async for m in dm.history(limit=25) if m.author.id == self.user.id and m.content.startswith(MARK)
                ]
                for m in old:
                    try:
                        await m.delete()
                    except discord.HTTPException:
                        pass
                self.last_dm[uid] = await dm.send(code_message(code, left))
            except discord.HTTPException as e:
                print(f"MP impossible à {uid} : {e} (le bot doit partager un serveur avec toi)")

    async def rotation(self):
        await self.wait_until_ready()
        await self.send_code()
        while not self.is_closed():
            # se réveille juste après la prochaine rotation
            await asyncio.sleep(WINDOW - (time.time() % WINDOW) + 2)
            await self.send_code()


bot = Bot()


def owner_only():
    async def pred(it: discord.Interaction) -> bool:
        if it.user.id not in OWNERS:
            await it.response.send_message("⛔ Ce bot est privé.", ephemeral=True)
            return False
        return True
    return app_commands.check(pred)


@bot.tree.error
async def on_error(it: discord.Interaction, err: app_commands.AppCommandError):
    if isinstance(err, app_commands.CheckFailure):
        return
    msg = f"❌ {getattr(err, 'original', err)}"
    if it.response.is_done():
        await it.followup.send(msg, ephemeral=True)
    else:
        await it.response.send_message(msg, ephemeral=True)


@bot.tree.command(name="code", description="Code d'accès actuel au site")
@owner_only()
async def cmd_code(it: discord.Interaction):
    code, left = current_code(SEED)
    await it.response.send_message(code_message(code, left), ephemeral=True)


@bot.tree.command(name="stats", description="Nombre de fichiers et volume stocké")
@owner_only()
async def cmd_stats(it: discord.Interaction):
    await it.response.defer(ephemeral=True)
    files = await worker("GET", "/api/files")
    enc = sum(1 for f in files if f.get("enc"))
    legacy = sum(1 for f in files if f.get("legacy"))
    total = sum(f.get("size", 0) for f in files)
    lines = [f"📦 **{len(files)}** fichier{'s' if len(files) > 1 else ''} · {format_size(total)} stockés", f"🔒 {enc} chiffré{'s' if enc > 1 else ''}"]
    if legacy:
        lines.append(f"⚠ {legacy} encore en clair : bouton « tout chiffrer » sur le site")
    lines.append("-# Les noms sont chiffrés : seul le site (avec ta phrase secrète) peut les lire.")
    await it.followup.send("\n".join(lines), ephemeral=True)


@bot.tree.command(name="remove", description="Supprimer un fichier par son ID (copié sur le site)")
@app_commands.describe(id="ID du fichier")
@owner_only()
async def cmd_remove(it: discord.Interaction, id: int):
    await it.response.defer(ephemeral=True)
    try:
        await worker("DELETE", f"/api/files/{id}")
        await it.followup.send(f"🗑 Fichier {id} supprimé.", ephemeral=True)
    except RuntimeError as e:
        await it.followup.send(f"❌ {e}", ephemeral=True)


@bot.tree.command(name="aide", description="À quoi sert ce bot")
@owner_only()
async def cmd_aide(it: discord.Interaction):
    await it.response.send_message("\n".join([
        "**AXHUB** : coffre chiffré de bout en bout.",
        "`/code` : code d'accès actuel (il change toutes les 30 min, et je te l'envoie aussi en MP)",
        "`/stats` : nombre de fichiers et volume",
        "`/remove id` : supprimer un fichier (l'ID se copie sur le site)",
        "Recherche, aperçu, renommage et tags : sur le site. Je n'ai pas ta phrase secrète, donc je ne peux pas lire les noms.",
    ]), ephemeral=True)


if __name__ == "__main__":
    bot.run(TOKEN)
