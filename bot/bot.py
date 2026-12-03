"""Bot Discord de World Intelligence.

Comptes : on crée son compte sur le site (clé AXK-…), puis le bot le synchronise avec Discord.
Tout le monde :
  /lier               relie la clé de ton compte à ce Discord (ton pseudo Discord s'affiche sur le site)
  /forfait            attache un pass acheté à ton compte (changer de forfait = attacher le nouveau)
  /cle                nouvelle clé de compte (perdue, volée…) ; crée le compte si tu n'en as pas
  /compte             ton compte : forfait, expiration, espace, recherches
  /delier             délie ton compte de ce Discord
  /a2f                double sécurité : chaque connexion au site se confirme par un bouton en MP
  /parrainage         ton lien : 3 filleuls qui prennent un forfait = 7 jours de Pro
  /acheter, /aide
MP automatiques : fin de pass dans 3 jours, connexion depuis un nouvel appareil, surveillance qui change,
fiche publiée (si activé dans les réglages du site), demandes de connexion A2F.
Owners (OWNER_IDS) : leur compte est owner (accès complet). /cle leur donne une clé owner.
  /pass creer|liste|info|supprimer|prolonger|niveau   gérer les pass (paiement vérifié à la main)
  /boutique voir|prix|paiement|lien|intro             prix et infos affichés sur le site et par /acheter
  /promo creer|liste|supprimer|utiliser               codes promo (réduction affichée sur le site)
  /stats, /remove     fichiers

Le bot ne voit jamais le contenu des fichiers (chiffrés). Il connaît SEED, comme le Worker, pour
signer ses appels admin.

Variables d'environnement (ou fichier .env / env.txt à côté) :
  DISCORD_TOKEN, SEED, WORKER_URL, OWNER_IDS, SITE_URL (facultatif)
"""
import asyncio
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

import aiohttp
import discord
from discord import app_commands

from lib import DURATIONS, TIERS, admin_token, format_size, tier_desc

HERE = Path(__file__).resolve().parent


def load_env():
    """Lit .env (ou env.txt) à côté de bot.py. Une variable vide dans le panneau de l'hébergeur
    ne doit pas masquer la valeur du fichier."""
    for name in (".env", "env.txt"):
        f = HERE / name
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


def when(ts: Optional[int]) -> str:
    if ts is None:
        return "à vie"
    return f"<t:{ts}:f> (<t:{ts}:R>)"


def pass_line(p: dict) -> str:
    t = TIERS.get(p["tier"], {}).get("label", p["tier"])
    who = f" · <@{p['discord']}>" if p.get("discord") else ""
    note = f" · {p['note']}" if p.get("note") else ""
    exp = "à vie" if p.get("expires") is None else f"<t:{p['expires']}:R>"
    return f"`{p['id']}` **{t}** · {p['status']} · fin {exp}{who}{note}"


class WorkerError(Exception):
    pass


async def worker(method: str, path: str, body: Optional[dict] = None):
    """Appel au Worker avec un jeton admin (signé avec SEED, valable 5 min)."""
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=30)) as s:
        async with s.request(method, WORKER + path, json=body, headers={"Authorization": f"Bearer {admin_token(SEED)}"}) as r:
            data = await r.json(content_type=None)
            if r.status >= 400:
                raise WorkerError((data or {}).get("error") or f"Erreur {r.status}")
            return data


class Bot(discord.Client):
    def __init__(self):
        super().__init__(intents=discord.Intents.none())
        self.tree = app_commands.CommandTree(self)
    async def setup_hook(self):
        self.tree.add_command(PassGroup())
        self.tree.add_command(ShopGroup())
        self.tree.add_command(PromoGroup())
        await self.tree.sync()
        self.loop.create_task(self.events_loop())

    async def events_loop(self):
        """Relève les MP à envoyer (notifications, demandes A2F) toutes les 4 secondes."""
        await self.wait_until_ready()
        while not self.is_closed():
            try:
                for ev in await worker("GET", "/api/admin/events"):
                    await self.deliver(ev)
            except Exception as e:  # le Worker peut être momentanément injoignable
                print("Notifications :", repr(e))
            await asyncio.sleep(4)

    async def deliver(self, ev: dict):
        try:
            user = await self.fetch_user(int(ev["discord"]))
            if ev["kind"] == "a2f":
                await user.send(ev["text"] + "\n-# La demande expire dans 3 minutes.", view=A2FView(ev["data"]["id"]))
            else:
                await user.send(ev["text"] + (f"\n-# {SITE}" if SITE else ""))
        except (discord.HTTPException, ValueError, KeyError) as e:
            print(f"MP impossible à {ev.get('discord')} : {e}")

    async def on_interaction(self, it: discord.Interaction):
        """Boutons A2F (« c'est moi » / « ce n'est pas moi ») : marchent même après un redémarrage du bot."""
        cid = (it.data or {}).get("custom_id", "") if it.type == discord.InteractionType.component else ""
        if not cid.startswith("a2f:"):
            return
        _, ok, rid = cid.split(":", 2)
        try:
            await worker("POST", "/api/admin/a2f", {"id": rid, "discord": str(it.user.id), "ok": ok == "ok"})
            msg = "✅ Connexion autorisée. Le site s'ouvre tout seul." if ok == "ok" else "⛔ Connexion refusée. Si ce n'était pas toi, change ta clé : /cle"
        except WorkerError as e:
            msg = f"❌ {e}"
        try:
            await it.response.edit_message(content=f"{it.message.content.split(chr(10))[0]}\n{msg}", view=None)
        except discord.HTTPException:
            await it.response.send_message(msg)

    async def on_ready(self):
        print(f"Connecté : {self.user} — commandes enregistrées")
        print(f"Inviter le bot : https://discord.com/oauth2/authorize?client_id={self.user.id}&scope=bot+applications.commands&permissions=0")

class A2FView(discord.ui.View):
    def __init__(self, rid: str):
        super().__init__(timeout=None)
        self.add_item(discord.ui.Button(label="C'est moi", style=discord.ButtonStyle.success, custom_id=f"a2f:ok:{rid}"))
        self.add_item(discord.ui.Button(label="Ce n'est pas moi", style=discord.ButtonStyle.danger, custom_id=f"a2f:no:{rid}"))


bot = Bot()
is_owner = lambda it: it.user.id in OWNERS  # noqa: E731


def owner_only():
    async def pred(it: discord.Interaction) -> bool:
        if not is_owner(it):
            await it.response.send_message("⛔ Réservé aux owners.", ephemeral=True)
            return False
        return True
    return app_commands.check(pred)


@bot.tree.error
async def on_error(it: discord.Interaction, err: app_commands.AppCommandError):
    if isinstance(err, app_commands.CheckFailure):
        return
    orig = getattr(err, "original", err)
    msg = f"❌ {orig}" if isinstance(orig, WorkerError) else f"❌ Erreur : {orig}"
    if not isinstance(orig, WorkerError):
        print("Erreur de commande :", repr(orig))
    if it.response.is_done():
        await it.followup.send(msg, ephemeral=True)
    else:
        await it.response.send_message(msg, ephemeral=True)


# ---------- tout le monde ----------

def shop_embed(o: dict) -> discord.Embed:
    prix = o.get("prices", {})
    e = discord.Embed(title="🔑 Pass World Intelligence", description=o.get("intro") or "", color=0xFF3048)
    for key, t in TIERS.items():
        p = prix.get(key, {})
        tarifs = "**Gratuit** pour tout compte (crée-le sur le site, ou /cle)" if t.get("free") or o.get("tiers", {}).get(key, {}).get("free") else " · ".join(f"{DURATIONS[d]['label']} : **{p[d]}**" for d in DURATIONS if p.get(d)) or "_prix à venir_"
        e.add_field(name=t["label"], value=f"{tier_desc(o.get('tiers', {}).get(key))}\n{tarifs}", inline=False)
    e.add_field(name="Comment payer", value=o.get("payment") or "Contacte un owner.", inline=False)
    if SITE:
        e.add_field(name="Site", value=SITE, inline=False)
    e.set_footer(text="Après paiement, un owner te donne ton pass. Ensuite : /forfait")
    return e


@bot.tree.command(name="acheter", description="Voir les offres et comment acheter un pass")
async def cmd_acheter(it: discord.Interaction):
    await it.response.defer(ephemeral=True)
    await it.followup.send(embed=shop_embed(await worker("GET", "/api/admin/offers")), ephemeral=True)


def me_info(it: discord.Interaction) -> dict:
    return {"discord": str(it.user.id), "name": it.user.name, "owner": is_owner(it)}


def key_block(key: str, owner: bool) -> str:
    role = "owner" if owner else "de compte"
    return (
        f"Ta clé {role} (montrée une seule fois, garde-la) :\n```\n{key}\n```"
        f"Connecte-toi au site avec{f' : {SITE}' if SITE else ' elle'}.\n-# L'ancienne clé, s'il y en avait une, ne marche plus."
    )


def account_embed(d: dict) -> discord.Embed:
    u, p, t = d["user"], d.get("pass"), d.get("tier")
    e = discord.Embed(title=f"Compte {u.get('name') or ''}".strip(), color=0xFFFFFF)
    if u.get("owner"):
        e.add_field(name="Rôle", value="Owner : accès complet")
        e.add_field(name="Espace utilisé", value=format_size(d.get("used", 0)))
    else:
        active = bool(p and p.get("active"))
        e.add_field(name="Forfait", value=t["label"] if active else "Basique (gratuit)" + (f" · ancien pass {p['status']}" if p else ""))
        e.add_field(name="Fin", value=when(p.get("expires")) if active else "gratuit, sans fin")
        osint = "illimitées" if t.get("osint") is None else f"{d['osintUsed']} / {t['osint']} aujourd'hui"
        e.add_field(name="Espace", value=f"{format_size(d['used'])} / {format_size(t['quota'])}")
        e.add_field(name="Recherches", value=osint)
        e.add_field(name="Outils", value="tous" if t.get("tools") is None else f"{t['tools']} outils")
        if u.get("bonus") and u["bonus"] > datetime.now(timezone.utc).timestamp():
            e.add_field(name="Bonus parrainage", value=f"Pro jusqu'à {when(u['bonus'])}", inline=False)
        if not active:
            e.add_field(name="Passer à Pro ou Ultime", value="/acheter pour un pass, puis /forfait", inline=False)
    if SITE:
        e.add_field(name="Site", value=SITE, inline=False)
    return e


async def link_or_pass(it: discord.Interaction, raw: str):
    """/lier et /forfait acceptent les deux : clé de compte (AXK-…, 32 car.) ou pass (30 car.).
    Un pass sans compte relié : le compte est créé, relié à ce Discord, et le pass y est attaché."""
    await it.response.defer(ephemeral=True, thinking=True)
    key = "".join(str(raw).split()).strip("`")
    try:
        if key.upper().startswith("AXK-"):
            d = await worker("POST", "/api/admin/users/link", {"key": key, **me_info(it)})
            extra = "\nTu es owner : accès complet." if is_owner(it) else (
                "" if d.get("pass") and d["pass"].get("active") else "\nTu es en Basique (gratuit). Pour Pro ou Ultime : /acheter puis /forfait.")
            await it.followup.send(f"✅ Compte relié : sur le site, tu t'appelles maintenant **{it.user.name}**.{extra}", embed=account_embed(d), ephemeral=True)
            return
        if len(key) != 30:
            await it.followup.send(f"❌ Ce n'est ni une clé de compte (AXK-… : 32 caractères) ni un pass (30 caractères) : j'ai reçu {len(key)} caractères. Recopie-le en entier.", ephemeral=True)
            return
        created = None
        has = (await worker("POST", "/api/admin/users/sync", me_info(it))).get("user")
        if not has:
            created = await worker("POST", "/api/admin/users/key", me_info(it))
        d = await worker("POST", "/api/admin/users/pass", {"key": key, **me_info(it)})
    except WorkerError as e:
        await it.followup.send(f"❌ {e}", ephemeral=True)
        return
    head = f"✅ Pass **{d['tier']['label']}** attaché à ton compte."
    if created:
        head = f"🆕 Je t'ai créé un compte relié à ce Discord, avec ton pass **{d['tier']['label']}**.\n{key_block(created['key'], created['user']['owner'])}\n-# Ton pass marche aussi pour te connecter : il ouvre ce compte."
    await it.followup.send(head, embed=account_embed(d), ephemeral=True)


class LinkModal(discord.ui.Modal, title="Relier ton compte World Intelligence"):
    key = discord.ui.TextInput(label="Clé de compte (AXK-…) ou pass", min_length=28, max_length=80, placeholder="colle ta clé AXK-… (créée sur le site) ou ton pass")

    async def on_submit(self, it: discord.Interaction):
        await link_or_pass(it, self.key.value)


class PassModal(discord.ui.Modal, title="Attacher un pass à ton compte"):
    key = discord.ui.TextInput(label="Ton pass (30 caractères)", min_length=28, max_length=80, placeholder="le pass donné par un owner")

    async def on_submit(self, it: discord.Interaction):
        await link_or_pass(it, self.key.value)


@bot.tree.command(name="lier", description="Relier la clé de ton compte (créé sur le site) à ce Discord")
async def cmd_lier(it: discord.Interaction):
    await it.response.send_modal(LinkModal())


@bot.tree.command(name="forfait", description="Attacher un pass acheté à ton compte (ou changer de forfait)")
async def cmd_forfait(it: discord.Interaction):
    await it.response.send_modal(PassModal())


@bot.tree.command(name="cle", description="Nouvelle clé de compte (perdue, volée…) ; crée ton compte si tu n'en as pas")
async def cmd_cle(it: discord.Interaction):
    await it.response.defer(ephemeral=True)
    d = await worker("POST", "/api/admin/users/key", me_info(it))
    head = "🆕 Compte créé et relié à ce Discord." if d.get("created") else "🔁 Nouvelle clé générée."
    await it.followup.send(f"{head}\n{key_block(d['key'], d['user']['owner'])}", ephemeral=True)


@bot.tree.command(name="delier", description="Délier ton compte de ce Discord")
async def cmd_delier(it: discord.Interaction):
    await it.response.defer(ephemeral=True)
    await worker("POST", "/api/admin/users/unlink", {"discord": str(it.user.id)})
    await it.followup.send("👋 Compte délié de ce Discord. Ta clé marche toujours sur le site.", ephemeral=True)


@bot.tree.command(name="compte", description="Ton compte : forfait, expiration, espace et recherches")
async def cmd_compte(it: discord.Interaction):
    await it.response.defer(ephemeral=True)
    d = await worker("POST", "/api/admin/users/sync", me_info(it))
    if not d.get("user"):
        await it.followup.send("Aucun compte relié. Crée ton compte sur le site puis /lier, ou tape /cle pour en créer un ici.", ephemeral=True)
        return
    await it.followup.send(embed=account_embed(d), ephemeral=True)


A2F_CHOICES = [app_commands.Choice(name="activer", value="on"), app_commands.Choice(name="désactiver", value="off")]


@bot.tree.command(name="a2f", description="Double sécurité : confirmer chaque connexion au site par un bouton en MP")
@app_commands.choices(etat=A2F_CHOICES)
async def cmd_a2f(it: discord.Interaction, etat: app_commands.Choice[str]):
    await it.response.defer(ephemeral=True)
    st = await worker("POST", "/api/admin/users/settings", {"discord": str(it.user.id), "patch": {"a2f": etat.value == "on"}})
    if st["a2f"]:
        await it.followup.send("🛡 A2F activée : à chaque connexion au site, je t'envoie un MP avec « C'est moi ». Garde tes MP ouverts pour ce serveur.", ephemeral=True)
    else:
        await it.followup.send("A2F désactivée : la clé suffit pour se connecter.", ephemeral=True)


@bot.tree.command(name="parrainage", description="Ton lien de parrainage : 3 filleuls avec un forfait = 7 jours de Pro")
async def cmd_parrainage(it: discord.Interaction):
    await it.response.defer(ephemeral=True)
    d = await worker("POST", "/api/admin/users/sync", me_info(it))
    u = d.get("user")
    if not u:
        await it.followup.send("Aucun compte relié : /lier ou /cle d'abord.", ephemeral=True)
        return
    link = f"{SITE.rstrip('/')}/?ref={u['id']}" if SITE else f"(lien du site)/?ref={u['id']}"
    ok = u.get("refsOk", 0)
    bonus = f"\nBonus en cours : Pro jusqu'à {when(u['bonus'])}" if u.get("bonus") and u["bonus"] > datetime.now(timezone.utc).timestamp() else ""
    await it.followup.send(
        f"👥 **Ton lien** :\n{link}\nUn filleul compte quand il crée son compte avec ce lien puis attache un pass (/forfait).\n"
        f"Filleuls actifs : **{ok}** · prochaine semaine de Pro dans **{3 - ok % 3}** filleul(s).{bonus}", ephemeral=True)


@bot.tree.command(name="aide", description="Les commandes du bot")
async def cmd_aide(it: discord.Interaction):
    lines = [
        "**World Intelligence** : espace de fichiers chiffrés, outils OSINT et chat, accessible avec un pass.",
        "`/lier` : relier ton compte (clé AXK-… créée sur le site) · `/forfait` : attacher un pass · `/cle` : nouvelle clé (ou créer ton compte)",
        "`/compte` : ton abonnement · `/acheter` : offres et prix · `/delier`",
        "`/a2f` : double sécurité par MP · `/parrainage` : ton lien (3 filleuls = 7 jours de Pro)",
    ]
    if is_owner(it):
        lines += [
            "**Owners** :",
            "`/pass creer niveau duree [note]` : crée un pass (après paiement) et te le donne",
            "`/pass liste` · `/pass info id` · `/pass supprimer id` · `/pass prolonger id duree` · `/pass niveau id niveau`",
            "`/promo creer code pourcentage [utilisations] [jours]` · `/promo liste` · `/promo utiliser code` · `/promo supprimer code`",
            "`/boutique voir` · `/boutique prix niveau duree montant` · `/boutique paiement texte` · `/boutique lien url` · `/boutique intro texte` : ce que voient les acheteurs (site + /acheter)",
            "Ton compte est owner : `/cle` te donne une clé owner pour le site · `/stats` · `/remove id`",
        ]
    await it.response.send_message("\n".join(lines), ephemeral=True)


# ---------- owners ----------

TIER_CHOICES = [app_commands.Choice(name=t["label"], value=k) for k, t in TIERS.items()]
DURATION_CHOICES = [app_commands.Choice(name=d["label"], value=k) for k, d in DURATIONS.items()]


class PassGroup(app_commands.Group):
    def __init__(self):
        super().__init__(name="pass", description="Gérer les pass (owners)")

    async def interaction_check(self, it: discord.Interaction) -> bool:
        if not is_owner(it):
            await it.response.send_message("⛔ Réservé aux owners.", ephemeral=True)
            return False
        return True

    @app_commands.command(name="creer", description="Créer un pass (après avoir vérifié le paiement)")
    @app_commands.describe(niveau="Niveau d'accès", duree="Durée", note="Pour t'y retrouver (pseudo de l'acheteur…)")
    @app_commands.choices(niveau=TIER_CHOICES, duree=DURATION_CHOICES)
    async def creer(self, it: discord.Interaction, niveau: app_commands.Choice[str], duree: app_commands.Choice[str], note: Optional[str] = None):
        await it.response.defer(ephemeral=True)
        p = await worker("POST", "/api/admin/passes", {"tier": niveau.value, "duration": duree.value, "note": note or ""})
        msg = (
            f"✅ Pass `{p['id']}` créé : **{niveau.name}**, {duree.name}, fin {when(p.get('expires'))}.\n"
            "À envoyer à l'acheteur (il ne sera plus jamais affiché) :\n"
            f"```\nTon pass World Intelligence ({niveau.name}, {duree.name}) :\n{p['key']}\nSite : {SITE or '(lien du site)'}\nSur le bot : /lier puis colle ce pass (ça crée ton compte s'il n'existe pas).\n```"
        )
        await it.followup.send(msg, ephemeral=True)

    @app_commands.command(name="liste", description="Les pass actifs et expirés")
    async def liste(self, it: discord.Interaction):
        await it.response.defer(ephemeral=True)
        ps = await worker("GET", "/api/admin/passes")
        if not ps:
            await it.followup.send("Aucun pass pour l'instant. /pass creer", ephemeral=True)
            return
        actifs = sum(1 for p in ps if p["active"])
        text = f"**{len(ps)}** pass ({actifs} actifs) :\n" + "\n".join(pass_line(p) for p in ps[:40])
        if len(ps) > 40:
            text += f"\n… et {len(ps) - 40} autres"
        await it.followup.send(text[:1990], ephemeral=True)

    @app_commands.command(name="info", description="Détail d'un pass")
    async def info(self, it: discord.Interaction, id: str):
        await it.response.defer(ephemeral=True)
        p = await worker("GET", f"/api/admin/passes/{id.strip()}")
        created = datetime.fromtimestamp(p["created"], timezone.utc)
        await it.followup.send(pass_line(p) + f"\ncréé <t:{int(created.timestamp())}:f>", ephemeral=True)

    @app_commands.command(name="supprimer", description="Supprimer un pass (l'accès est coupé tout de suite)")
    async def supprimer(self, it: discord.Interaction, id: str):
        await it.response.defer(ephemeral=True)
        r = await worker("DELETE", f"/api/admin/passes/{id.strip()}")
        await it.followup.send("🗑 Pass supprimé : l'accès est coupé." if r.get("ok") else "Pass introuvable ou déjà supprimé.", ephemeral=True)

    @app_commands.command(name="prolonger", description="Ajouter du temps à un pass")
    @app_commands.choices(duree=DURATION_CHOICES)
    async def prolonger(self, it: discord.Interaction, id: str, duree: app_commands.Choice[str]):
        await it.response.defer(ephemeral=True)
        p = await worker("PATCH", f"/api/admin/passes/{id.strip()}", {"duration": duree.value})
        await it.followup.send(f"⏳ Prolongé : {pass_line(p)}", ephemeral=True)

    @app_commands.command(name="niveau", description="Changer le niveau d'un pass")
    @app_commands.choices(niveau=TIER_CHOICES)
    async def niveau(self, it: discord.Interaction, id: str, niveau: app_commands.Choice[str]):
        await it.response.defer(ephemeral=True)
        p = await worker("PATCH", f"/api/admin/passes/{id.strip()}", {"tier": niveau.value})
        await it.followup.send(f"⬆ Niveau changé : {pass_line(p)}", ephemeral=True)


class ShopGroup(app_commands.Group):
    def __init__(self):
        super().__init__(name="boutique", description="Prix et infos d'achat (owners)")

    async def interaction_check(self, it: discord.Interaction) -> bool:
        if not is_owner(it):
            await it.response.send_message("⛔ Réservé aux owners.", ephemeral=True)
            return False
        return True

    async def save(self, it: discord.Interaction, patch: dict, done: str):
        await it.response.defer(ephemeral=True)
        o = await worker("POST", "/api/admin/shop", patch)
        o["tiers"] = (await worker("GET", "/api/admin/offers")).get("tiers", {})
        await it.followup.send(done + " Aperçu de ce que voient les acheteurs :", embed=shop_embed(o), ephemeral=True)

    @app_commands.command(name="voir", description="Voir la boutique comme un acheteur")
    async def voir(self, it: discord.Interaction):
        await it.response.defer(ephemeral=True)
        await it.followup.send(embed=shop_embed(await worker("GET", "/api/admin/offers")), ephemeral=True)

    @app_commands.command(name="prix", description="Fixer un prix (montant vide = retirer)")
    @app_commands.describe(montant="Ex : 5 €, 10$, 0.002 BTC — laisse vide pour retirer ce prix")
    @app_commands.choices(niveau=TIER_CHOICES, duree=DURATION_CHOICES)
    async def prix(self, it: discord.Interaction, niveau: app_commands.Choice[str], duree: app_commands.Choice[str], montant: Optional[str] = None):
        await self.save(it, {"price": {"tier": niveau.value, "duration": duree.value, "price": montant}}, f"✅ {niveau.name} · {duree.name} : {montant or 'retiré'}.")

    @app_commands.command(name="paiement", description="Comment te payer (PayPal, crypto, etc.)")
    async def paiement(self, it: discord.Interaction, texte: str):
        await self.save(it, {"payment": texte}, "✅ Moyen de paiement mis à jour.")

    @app_commands.command(name="lien", description="Lien d'invitation de ton serveur Discord (bouton « Acheter » du site)")
    async def lien(self, it: discord.Interaction, url: str):
        await self.save(it, {"discord": url}, "✅ Lien mis à jour.")

    @app_commands.command(name="intro", description="Phrase d'accroche des offres")
    async def intro(self, it: discord.Interaction, texte: str):
        await self.save(it, {"intro": texte}, "✅ Accroche mise à jour.")


class PromoGroup(app_commands.Group):
    def __init__(self):
        super().__init__(name="promo", description="Codes promo (owners)")

    async def interaction_check(self, it: discord.Interaction) -> bool:
        if not is_owner(it):
            await it.response.send_message("⛔ Réservé aux owners.", ephemeral=True)
            return False
        return True

    @staticmethod
    def line(p: dict) -> str:
        lim = f"{p['used']}/{p['max']}" if p.get("max") else f"{p['used']} utilisations"
        fin = f" · fin <t:{p['expires']}:R>" if p.get("expires") else ""
        return f"`{p['code']}` **-{p['pct']} %** · {lim}{fin} · {'✅ valide' if p['valid'] else '⛔ épuisé/expiré'}"

    @app_commands.command(name="creer", description="Créer (ou modifier) un code promo")
    @app_commands.describe(code="Ex : NOEL20", pourcentage="Réduction en %", utilisations="Nombre max (vide = illimité)", jours="Validité en jours (vide = sans fin)")
    async def creer(self, it: discord.Interaction, code: str, pourcentage: int, utilisations: Optional[int] = None, jours: Optional[int] = None):
        await it.response.defer(ephemeral=True)
        p = await worker("POST", "/api/admin/promos", {"code": code, "pct": pourcentage, "max": utilisations, "days": jours})
        await it.followup.send(f"✅ {self.line(p)}\nL'acheteur le tape dans les tarifs du site (prix réduits affichés) et te le donne au paiement.", ephemeral=True)

    @app_commands.command(name="liste", description="Les codes promo")
    async def liste(self, it: discord.Interaction):
        await it.response.defer(ephemeral=True)
        ps = await worker("GET", "/api/admin/promos")
        await it.followup.send("\n".join(self.line(p) for p in ps)[:1990] if ps else "Aucun code. /promo creer", ephemeral=True)

    @app_commands.command(name="utiliser", description="Compter une utilisation (au moment du paiement)")
    async def utiliser(self, it: discord.Interaction, code: str):
        await it.response.defer(ephemeral=True)
        p = await worker("POST", f"/api/admin/promos/{code.strip().upper()}/use")
        await it.followup.send(f"🧾 Utilisation comptée : {self.line(p)}", ephemeral=True)

    @app_commands.command(name="supprimer", description="Supprimer un code promo")
    async def supprimer(self, it: discord.Interaction, code: str):
        await it.response.defer(ephemeral=True)
        r = await worker("DELETE", f"/api/admin/promos/{code.strip().upper()}")
        await it.followup.send("🗑 Code supprimé." if r.get("ok") else "Code introuvable.", ephemeral=True)


@bot.tree.command(name="stats", description="Fichiers et pass (owners)")
@owner_only()
async def cmd_stats(it: discord.Interaction):
    await it.response.defer(ephemeral=True)
    files = await worker("GET", "/api/admin/files")
    ps = await worker("GET", "/api/admin/passes")
    total = sum(f.get("size", 0) for f in files)
    pub = sum(1 for f in files if f.get("pub"))
    old = sum(1 for f in files if f.get("legacy") or f.get("enc") == 2)
    lines = [
        f"📦 **{len(files)}** fichier{'s' if len(files) > 1 else ''} · {format_size(total)} · 🌐 {pub} publiés",
        f"🔑 **{sum(1 for p in ps if p['active'])}** pass actifs sur {len(ps)}",
    ]
    if old:
        lines.append(f"⚠ {old} anciens fichiers à convertir : bouton « tout convertir » sur le site")
    await it.followup.send("\n".join(lines), ephemeral=True)


@bot.tree.command(name="remove", description="Supprimer un fichier par son ID (owners)")
@app_commands.describe(id="ID du fichier (copié sur le site)")
@owner_only()
async def cmd_remove(it: discord.Interaction, id: int):
    await it.response.defer(ephemeral=True)
    try:
        await worker("DELETE", f"/api/admin/files/{id}")
        await it.followup.send(f"🗑 Fichier {id} supprimé.", ephemeral=True)
    except WorkerError as e:
        await it.followup.send(f"❌ {e}", ephemeral=True)


if __name__ == "__main__":
    bot.run(TOKEN)
