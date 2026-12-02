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

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!#$%&+=?@^';
const te = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const hashKey = async (key) => hex(await crypto.subtle.digest('SHA-256', te.encode(String(key))));

function newKey() {
  let s = '';
  while (s.length < 30) for (const b of crypto.getRandomValues(new Uint8Array(64))) if (b < 198 && s.length < 30) s += ALPHABET[b % 66];
  return s;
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
    this.sql.exec('CREATE TABLE IF NOT EXISTS usage (id TEXT NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (id, day, kind))');
  }

  view(r) {
    if (!r) return null;
    const t = now();
    const status = r.revoked ? 'supprimé' : r.expires != null && r.expires <= t ? 'expiré' : 'actif';
    return { id: r.id, tier: r.tier, created: r.created, expires: r.expires, note: r.note || '', discord: r.discord || null, status, active: status === 'actif' };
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
