// Bot Discord intégré au Worker : plus besoin d'hébergeur.
//  - Les commandes slash arrivent en HTTP sur /api/discord (signature Ed25519 vérifiée).
//  - Toutes les 30 min, le Cron Trigger envoie le nouveau code en MP à chaque OWNER_IDS et supprime l'ancien MP.
// Le code vient de la même fonction que celle qui le vérifie (core.js) : impossible d'avoir deux codes différents.
import { HttpError, codeFor, deleteFile, listFiles } from './core.js';

const WINDOW = 30 * 60;
const MARK = '🔑'; // repère des MP de code (pour supprimer l'ancien)
const te = new TextEncoder();
const EPHEMERAL = 64;

const COMMANDS = [
  { name: 'code', description: 'Code d\'accès actuel au site' },
  { name: 'stats', description: 'Nombre de fichiers et volume stocké' },
  {
    name: 'remove', description: 'Supprimer un fichier par son ID (copié sur le site)',
    options: [{ type: 4, name: 'id', description: 'ID du fichier', required: true }],
  },
  { name: 'aide', description: 'À quoi sert ce bot' },
];

const api = (env) => env.DISCORD_API || 'https://discord.com/api/v10';
async function discord(env, path, init = {}) {
  const res = await fetch(api(env) + path, {
    ...init,
    headers: { Authorization: `Bot ${env.DISCORD_TOKEN}`, 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (axhub, 1)', ...init.headers },
  });
  if (!res.ok && res.status !== 404) throw new Error(`Discord ${res.status}: ${await res.text()}`);
  return res.status === 204 || res.status === 404 ? null : res.json();
}

const owners = (env) => String(env.OWNER_IDS || '').split(/[,\s]+/).filter(Boolean);
const hex = (s) => Uint8Array.from(String(s).match(/../g) || [], (b) => parseInt(b, 16));

async function currentCode(env) {
  const now = Math.floor(Date.now() / 1000);
  const code = await codeFor(env.SEED, Math.floor(now / WINDOW));
  return { code, left: WINDOW - (now % WINDOW) };
}
const fmtLeft = (s) => `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
const codeMessage = (env, code, left) =>
  `${MARK} **Code d'accès** (encore ${fmtLeft(left)}) :\n\`\`\`\n${code}\n\`\`\`${env.SITE_URL ? `\n${env.SITE_URL}` : ''}\n-# Colle ce message entier sur le site, le code est extrait tout seul.`;
const size = (n) => { const u = ['o', 'Ko', 'Mo', 'Go', 'To']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return `${n.toFixed(i && n < 10 ? 1 : 0)} ${u[i]}`; };

// ---------- commandes slash (HTTP) ----------

export async function handleInteraction(request, env, ctx) {
  if (!env.DISCORD_PUBLIC_KEY) throw new HttpError(501, 'Bot non configuré');
  const sig = request.headers.get('x-signature-ed25519'), ts = request.headers.get('x-signature-timestamp');
  const body = await request.text();
  let ok = false;
  try {
    const key = await crypto.subtle.importKey('raw', hex(env.DISCORD_PUBLIC_KEY), { name: 'Ed25519' }, false, ['verify']);
    ok = !!sig && !!ts && (await crypto.subtle.verify('Ed25519', key, hex(sig), te.encode(ts + body)));
  } catch {}
  if (!ok) throw new HttpError(401, 'Signature invalide');

  const it = JSON.parse(body);
  const reply = (content) => new Response(JSON.stringify({ type: 4, data: { content, flags: EPHEMERAL } }), { headers: { 'Content-Type': 'application/json' } });
  if (it.type === 1) return new Response('{"type":1}', { headers: { 'Content-Type': 'application/json' } }); // PING
  if (it.type !== 2) return reply('?');

  const user = it.member?.user?.id || it.user?.id;
  if (!owners(env).includes(user)) return reply('⛔ Ce bot est privé.');

  switch (it.data?.name) {
    case 'code': {
      const { code, left } = await currentCode(env);
      return reply(codeMessage(env, code, left));
    }
    case 'stats': {
      const files = await listFiles(env);
      const enc = files.filter((f) => f.enc), legacy = files.filter((f) => f.legacy);
      const total = files.reduce((a, f) => a + f.size, 0);
      return reply(`📦 **${files.length}** fichier${files.length > 1 ? 's' : ''} · ${size(total)} stockés\n🔒 ${enc.length} chiffré${enc.length > 1 ? 's' : ''}${legacy.length ? `\n⚠ ${legacy.length} encore en clair : bouton « tout chiffrer » sur le site` : ''}\n-# Les noms sont chiffrés : seul le site (avec ta phrase secrète) peut les lire.`);
    }
    case 'remove': {
      const id = String(it.data.options?.find((o) => o.name === 'id')?.value ?? '');
      if (!/^\d+$/.test(id)) return reply('ID invalide.');
      try { await deleteFile(env, id, { admin: true }); return reply(`🗑 Fichier ${id} supprimé.`); }
      catch (e) { return reply(`❌ ${e.status === 404 ? 'Aucun fichier avec cet ID.' : e.message}`); }
    }
    case 'aide':
      return reply([
        '**AXHUB** : coffre chiffré de bout en bout.',
        '`/code` : code d\'accès actuel (il change toutes les 30 min, et je te l\'envoie aussi en MP)',
        '`/stats` : nombre de fichiers et volume',
        '`/remove id` : supprimer un fichier (l\'ID se copie sur le site)',
        'Recherche, aperçu, renommage et tags : sur le site. Je n\'ai pas ta phrase secrète, donc je ne peux pas lire les noms.',
      ].join('\n'));
    default:
      return reply('Commande inconnue.');
  }
}

// ---------- rotation (Cron Trigger, toutes les 30 min) ----------

export async function rotate(env) {
  if (!env.DISCORD_TOKEN) return;
  await syncCommands(env).catch((e) => console.error('commandes', e));
  const { code, left } = await currentCode(env);
  const me = await discord(env, '/users/@me');
  for (const uid of owners(env)) {
    try {
      const dm = await discord(env, '/users/@me/channels', { method: 'POST', body: JSON.stringify({ recipient_id: uid }) });
      const old = (await discord(env, `/channels/${dm.id}/messages?limit=25`)) || [];
      for (const m of old) if (m.author?.id === me.id && m.content?.startsWith(MARK)) await discord(env, `/channels/${dm.id}/messages/${m.id}`, { method: 'DELETE' });
      await discord(env, `/channels/${dm.id}/messages`, { method: 'POST', body: JSON.stringify({ content: codeMessage(env, code, left) }) });
    } catch (e) { console.error(`MP à ${uid}`, e); }
  }
}

/** Enregistre les commandes slash si elles ont changé. */
async function syncCommands(env) {
  if (!env.DISCORD_APP_ID) return;
  const cur = (await discord(env, `/applications/${env.DISCORD_APP_ID}/commands`)) || [];
  const sig = (l) => JSON.stringify(l.map((c) => [c.name, c.description, (c.options || []).map((o) => [o.name, o.type])]).sort());
  if (sig(cur) !== sig(COMMANDS)) await discord(env, `/applications/${env.DISCORD_APP_ID}/commands`, { method: 'PUT', body: JSON.stringify(COMMANDS) });
}
