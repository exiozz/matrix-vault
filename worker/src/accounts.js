// Comptes : les pass achetés. Un seul Durable Object (SQLite) pour toute l'appli.
// Le pass n'est jamais stocké en clair : seulement son empreinte SHA-256. Il n'est montré qu'à la création.
import { DurableObject } from 'cloudflare:workers';

// Niveaux d'abonnement. quota/maxFile en octets ; osint = recherches OSINT par jour (null = illimité) ;
// tools = nombre d'outils OSINT intégrés accessibles (null = tous).
export const TIERS = {
  basique: { label: 'Basique', quota: 2 * 1024 ** 3, osint: 20, tools: 4, archives: 10 },
  pro: { label: 'Pro', quota: 20 * 1024 ** 3, osint: 200, tools: null, archives: 100 },
  ultime: { label: 'Ultime', quota: 100 * 1024 ** 3, osint: null, tools: null, archives: null },
};
export const DURATIONS = { '1j': 1, '7j': 7, '30j': 30, vie: null };
// Compte sans forfait actif : il se connecte, voit les fichiers publiés, mais n'a ni espace ni outils.
export const NOPASS = { label: 'Sans forfait', quota: 0, osint: 0, tools: 0, archives: 0 };
/** Limites de la personne connectée. */
export const tierOf = (who) => (who.pass ? TIERS[who.pass.tier] : NOPASS);

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!#$%&+=?@^';
const te = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const hashKey = async (key) => hex(await crypto.subtle.digest('SHA-256', te.encode(String(key))));

function newKey() {
  let s = '';
  while (s.length < 30) for (const b of crypto.getRandomValues(new Uint8Array(64))) if (b < 198 && s.length < 30) s += ALPHABET[b % 66];
  return s;
}
// Clé de compte : AXK- + 28 lettres/chiffres (≈ 162 bits), plus simple à recopier qu'un pass.
const ALNUM = ALPHABET.slice(0, 56);
export const ACCOUNT_KEY = /^AXK-[A-Za-z2-9]{28}$/;
function newAccountKey() {
  let s = '';
  while (s.length < 28) for (const b of crypto.getRandomValues(new Uint8Array(64))) if (b < 224 && s.length < 28) s += ALNUM[b % 56];
  return `AXK-${s}`;
}
const newId = () => [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, '0')).join('');
const now = () => Math.floor(Date.now() / 1000);
const today = () => new Date().toISOString().slice(0, 10);

export class Accounts extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS passes (
      id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, tier TEXT NOT NULL, created INTEGER NOT NULL,
      expires INTEGER, note TEXT, discord TEXT, revoked INTEGER NOT NULL DEFAULT 0)`);
    this.sql.exec('CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
    // Comptes : créés sur le site (une clé AXK-…), reliés à un Discord par le bot, avec un forfait (pass) attaché.
    // alias = ids des pass déjà attachés : les fichiers envoyés avant avec ces pass restent au compte.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, name TEXT, discord TEXT, owner INTEGER NOT NULL DEFAULT 0,
      pass TEXT, alias TEXT NOT NULL DEFAULT '[]', created INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)`);
    try { this.sql.exec('ALTER TABLE passes ADD COLUMN account TEXT'); } catch { /* déjà là */ }
    this.sql.exec('CREATE TABLE IF NOT EXISTS usage (id TEXT NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (id, day, kind))');
  }

  view(r) {
    if (!r) return null;
    const t = now();
    const status = r.revoked ? 'supprimé' : r.expires != null && r.expires <= t ? 'expiré' : 'actif';
    return { id: r.id, tier: r.tier, created: r.created, expires: r.expires, note: r.note || '', discord: r.discord || null, account: r.account || null, status, active: status === 'actif' };
  }
  row(where, ...args) { return this.sql.exec(`SELECT * FROM passes WHERE ${where}`, ...args).toArray()[0] || null; }

  async createPass({ tier, duration, note = '' }) {
    if (!TIERS[tier]) throw new Error(`Niveau inconnu : ${tier} (${Object.keys(TIERS).join(', ')})`);
    if (!(duration in DURATIONS)) throw new Error(`Durée inconnue : ${duration} (${Object.keys(DURATIONS).join(', ')})`);
    const key = newKey(), id = newId(), days = DURATIONS[duration];
    const expires = days == null ? null : now() + days * 86400;
    this.sql.exec('INSERT INTO passes (id, hash, tier, created, expires, note) VALUES (?, ?, ?, ?, ?, ?)', id, await hashKey(key), tier, now(), expires, String(note).slice(0, 100));
    return { key, ...this.view(this.row('id = ?', id)) };
  }

  /** Pass actif correspondant à cette clé, ou null. */
  async findByKey(key) {
    const p = this.view(this.row('hash = ?', await hashKey(key)));
    return p?.active ? p : null;
  }
  getPass(id) { return this.view(this.row('id = ?', id)); }
  byDiscord(discord) { return this.view(this.row('discord = ? AND revoked = 0 ORDER BY created DESC', String(discord))); }

  listPasses() {
    return this.sql.exec('SELECT * FROM passes WHERE revoked = 0 ORDER BY created DESC LIMIT 200').toArray().map((r) => this.view(r));
  }

  deletePass(id) {
    const ok = this.sql.exec('UPDATE passes SET revoked = 1, discord = NULL WHERE id = ? AND revoked = 0', id).rowsWritten > 0;
    return { ok };
  }

  extendPass(id, duration) {
    const p = this.row('id = ? AND revoked = 0', id);
    if (!p) throw new Error('Pass introuvable');
    if (!(duration in DURATIONS)) throw new Error('Durée inconnue');
    const days = DURATIONS[duration];
    const expires = days == null || p.expires == null ? null : Math.max(p.expires, now()) + days * 86400;
    this.sql.exec('UPDATE passes SET expires = ? WHERE id = ?', expires, id);
    return this.getPass(id);
  }

  setTier(id, tier) {
    if (!TIERS[tier]) throw new Error('Niveau inconnu');
    this.sql.exec('UPDATE passes SET tier = ? WHERE id = ? AND revoked = 0', tier, id);
    return this.getPass(id);
  }

  /** Relie un compte Discord au pass (un compte Discord = un pass à la fois). */
  async linkDiscord(key, discord) {
    const p = await this.findByKey(key);
    if (!p) return null;
    this.sql.exec('UPDATE passes SET discord = NULL WHERE discord = ?', String(discord));
    this.sql.exec('UPDATE passes SET discord = ? WHERE id = ?', String(discord), p.id);
    return this.getPass(p.id);
  }
  unlinkDiscord(discord) { this.sql.exec('UPDATE passes SET discord = NULL WHERE discord = ?', String(discord)); return { ok: true }; }

  // ---------- comptes ----------
  userView(r) {
    if (!r || r.revoked) return null;
    const pass = r.pass ? this.getPass(r.pass) : null;
    return { id: r.id, name: r.name || null, discord: r.discord || null, owner: !!r.owner, created: r.created, pass, ids: [r.id, ...JSON.parse(r.alias || '[]')] };
  }
  userRow(where, ...args) { return this.sql.exec(`SELECT * FROM users WHERE revoked = 0 AND ${where}`, ...args).toArray()[0] || null; }
  getUser(id) { return this.userView(this.userRow('id = ?', id)); }
  async findUserByKey(key) { return this.userView(this.userRow('hash = ?', await hashKey(key))); }
  userByDiscord(discord) { return this.userView(this.userRow('discord = ?', String(discord))); }

  /** Nouveau compte (site, ou /cle sur le bot sans compte). La clé n'est montrée qu'ici. */
  async createUser({ discord = null, name = null, owner = false } = {}) {
    const key = newAccountKey(), id = `a${newId()}`;
    if (discord) this.sql.exec('UPDATE users SET discord = NULL WHERE discord = ?', String(discord));
    this.sql.exec('INSERT INTO users (id, hash, name, discord, owner, created) VALUES (?, ?, ?, ?, ?, ?)',
      id, await hashKey(key), name ? String(name).slice(0, 40) : null, discord ? String(discord) : null, owner ? 1 : 0, now());
    return { key, user: this.getUser(id) };
  }

  /** Le bot relie la clé à un Discord : pseudo Discord, rôle owner selon OWNER_IDS. */
  async linkUser({ key, discord, name, owner }) {
    const u = this.userRow('hash = ?', await hashKey(String(key || '').trim()));
    if (!u) throw new Error('Clé de compte inconnue (elle commence par AXK-). Crée ton compte sur le site.');
    if (u.discord && u.discord !== String(discord)) throw new Error('Ce compte est déjà relié à un autre Discord.');
    this.sql.exec('UPDATE users SET discord = NULL WHERE discord = ? AND id != ?', String(discord), u.id);
    this.sql.exec('UPDATE users SET discord = ?, name = ?, owner = ? WHERE id = ?', String(discord), String(name || '').slice(0, 40) || u.name, owner ? 1 : 0, u.id);
    if (u.pass) this.sql.exec('UPDATE passes SET discord = ? WHERE id = ?', String(discord), u.pass);
    return this.getUser(u.id);
  }

  /** Met à jour pseudo et rôle owner à chaque passage par le bot. */
  syncUser({ discord, name, owner }) {
    const u = this.userRow('discord = ?', String(discord));
    if (!u) return null;
    this.sql.exec('UPDATE users SET name = ?, owner = ? WHERE id = ?', String(name || '').slice(0, 40) || u.name, owner ? 1 : 0, u.id);
    return this.getUser(u.id);
  }

  /** Attache un pass (forfait) au compte relié à ce Discord. Le pass ne peut servir qu'à un compte. */
  async setUserPass({ discord, key }) {
    const u = this.userRow('discord = ?', String(discord));
    if (!u) throw new Error('Aucun compte relié : /lier avec la clé de ton compte, ou /cle pour en créer un.');
    const p = this.row('hash = ?', await hashKey(String(key || '').replace(/[\s`]/g, '')));
    const pv = this.view(p);
    if (!pv?.active) throw new Error('Pass invalide, expiré ou supprimé.');
    if (p.account && p.account !== u.id) throw new Error('Ce pass est déjà attaché à un autre compte.');
    const alias = JSON.parse(u.alias || '[]');
    if (!alias.includes(p.id)) alias.push(p.id);
    if (u.pass && u.pass !== p.id) this.sql.exec('UPDATE passes SET discord = NULL WHERE id = ?', u.pass);
    this.sql.exec('UPDATE users SET pass = ?, alias = ? WHERE id = ?', p.id, JSON.stringify(alias), u.id);
    this.sql.exec('UPDATE passes SET account = ?, discord = ? WHERE id = ?', u.id, String(discord), p.id);
    return this.getUser(u.id);
  }

  /** Nouvelle clé pour le compte relié à ce Discord (perdue, volée…). L'ancienne ne marche plus. */
  async rotateUserKey(discord) {
    const u = this.userRow('discord = ?', String(discord));
    if (!u) return null;
    const key = newAccountKey();
    this.sql.exec('UPDATE users SET hash = ? WHERE id = ?', await hashKey(key), u.id);
    return { key, user: this.getUser(u.id) };
  }

  unlinkUser(discord) {
    this.sql.exec('UPDATE users SET discord = NULL WHERE discord = ?', String(discord));
    this.sql.exec('UPDATE passes SET discord = NULL WHERE discord = ?', String(discord));
    return { ok: true };
  }

  listUsers() {
    return this.sql.exec('SELECT * FROM users WHERE revoked = 0 ORDER BY created DESC LIMIT 200').toArray().map((r) => this.userView(r));
  }

  /** Compte une utilisation (ex : recherche OSINT). limit null = illimité. */
  use(id, kind, limit) {
    const day = today();
    const cur = this.sql.exec('SELECT n FROM usage WHERE id = ? AND day = ? AND kind = ?', id, day, kind).toArray()[0]?.n || 0;
    if (limit != null && cur >= limit) return { ok: false, used: cur, limit };
    this.sql.exec('INSERT INTO usage (id, day, kind, n) VALUES (?, ?, ?, 1) ON CONFLICT (id, day, kind) DO UPDATE SET n = n + 1', id, day, kind);
    this.sql.exec('DELETE FROM usage WHERE day < ?', new Date(Date.now() - 3 * 86400e3).toISOString().slice(0, 10));
    return { ok: true, used: cur + 1, limit };
  }
  // ---------- boutique : prix et moyen de paiement (réglés par les owners avec /boutique) ----------
  getShop() {
    const get = (k, d) => { const r = this.sql.exec('SELECT v FROM settings WHERE k = ?', k).toArray()[0]; return r ? JSON.parse(r.v) : d; };
    return {
      prices: get('prices', {}),
      payment: get('payment', 'Paiement à voir avec un owner sur Discord.'),
      discord: get('discord', ''),
      intro: get('intro', 'Un pass donne accès au site (fichiers chiffrés, outils OSINT, chat) et au bot.'),
    };
  }
  setShop(patch) {
    const put = (k, v) => this.sql.exec('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', k, JSON.stringify(v));
    if (typeof patch.payment === 'string') put('payment', patch.payment.slice(0, 1000));
    if (typeof patch.intro === 'string') put('intro', patch.intro.slice(0, 300));
    if (typeof patch.discord === 'string') {
      const u = patch.discord.trim();
      if (u && !/^https:\/\/(discord\.gg|(www\.)?discord\.com)\//.test(u)) throw new Error('Lien Discord attendu (https://discord.gg/…)');
      put('discord', u);
    }
    if (patch.price) {
      const { tier, duration, price } = patch.price;
      if (!TIERS[tier] || !(duration in DURATIONS)) throw new Error('Niveau ou durée inconnus');
      const prices = this.getShop().prices;
      prices[tier] = prices[tier] || {};
      if (price == null || String(price).trim() === '') delete prices[tier][duration]; else prices[tier][duration] = String(price).trim().slice(0, 20);
      put('prices', prices);
    }
    return this.getShop();
  }

  used(id, kind) { return this.sql.exec('SELECT n FROM usage WHERE id = ? AND day = ? AND kind = ?', id, today(), kind).toArray()[0]?.n || 0; }
}

export const accounts = (env) => env.ACCOUNTS.get(env.ACCOUNTS.idFromName('accounts'));
