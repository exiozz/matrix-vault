// Comptes : les pass achetés. Un seul Durable Object (SQLite) pour toute l'appli.
// Le pass n'est jamais stocké en clair : seulement son empreinte SHA-256. Il n'est montré qu'à la création.
import { DurableObject } from 'cloudflare:workers';

// Niveaux d'abonnement. quota/maxFile en octets ; osint = recherches OSINT par jour (null = illimité) ;
// tools = nombre d'outils OSINT intégrés accessibles (null = tous).
export const TIERS = {
  basique: { label: 'Basique', free: true, quota: 2 * 1024 ** 3, osint: 20, tools: 4, archives: 10, watches: 3 },
  pro: { label: 'Pro', quota: 20 * 1024 ** 3, osint: 200, tools: null, archives: 100, watches: 20 },
  ultime: { label: 'Ultime', quota: 100 * 1024 ** 3, osint: null, tools: null, archives: null, watches: 100 },
};
export const DURATIONS = { '1j': 1, '7j': 7, '30j': 30, vie: null };
// Compte sans pass actif : niveau Basique, gratuit pour tout compte.
export const NOPASS = TIERS.basique;
const RANK = { basique: 0, pro: 1, ultime: 2 };
/** Niveau effectif : pass actif, sinon Basique ; le bonus de parrainage donne au moins Pro. */
export function tierKey(who) {
  const base = who.pass?.tier || 'basique';
  return who.bonus > Math.floor(Date.now() / 1000) && RANK[base] < RANK.pro ? 'pro' : base;
}
/** Limites de la personne connectée. */
export const tierOf = (who) => TIERS[tierKey(who)];

// Réglages d'un compte (page « Mon compte » du site, ou /a2f sur le bot).
export const SETTINGS = { a2f: false, nExp: true, nDevice: true, nPub: false, nWatch: true, nRef: true };
// Quel réglage autorise le MP du bot pour chaque type d'événement (l'événement reste visible sur le site).
const DM_SETTING = { expiry: 'nExp', device: 'nDevice', pub: 'nPub', watch: 'nWatch', ref: 'nRef', a2f: null, info: null };
const randHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');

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
    const addCol = (t, c) => { try { this.sql.exec(`ALTER TABLE ${t} ADD COLUMN ${c}`); } catch { /* déjà là */ } };
    addCol('passes', 'account TEXT');
    addCol('passes', 'notified INTEGER NOT NULL DEFAULT 0');
    addCol('users', "settings TEXT NOT NULL DEFAULT '{}'");
    addCol('users', 'ref TEXT');
    addCol('users', 'refs_ok INTEGER NOT NULL DEFAULT 0');
    addCol('users', 'ref_rewarded INTEGER NOT NULL DEFAULT 0');
    addCol('users', 'bonus INTEGER');
    // événements : cloche du site + MP du bot (dm : 0 à envoyer, 1 envoyé, 2 pas de MP)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT, discord TEXT, kind TEXT NOT NULL,
      text TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}', created INTEGER NOT NULL, dm INTEGER NOT NULL DEFAULT 0, seen INTEGER NOT NULL DEFAULT 0)`);
    this.sql.exec('CREATE TABLE IF NOT EXISTS devices (uid TEXT NOT NULL, dev TEXT NOT NULL, label TEXT, first INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY (uid, dev))');
    this.sql.exec('CREATE TABLE IF NOT EXISTS promos (code TEXT PRIMARY KEY, pct INTEGER NOT NULL, max INTEGER, used INTEGER NOT NULL DEFAULT 0, expires INTEGER, created INTEGER NOT NULL)');
    this.sql.exec(`CREATE TABLE IF NOT EXISTS watches (id TEXT PRIMARY KEY, uid TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, label TEXT,
      state TEXT, summary TEXT, checked INTEGER NOT NULL DEFAULT 0, changed INTEGER, error TEXT, created INTEGER NOT NULL)`);
    this.sql.exec('CREATE TABLE IF NOT EXISTS logins (id TEXT PRIMARY KEY, uid TEXT NOT NULL, info TEXT, created INTEGER NOT NULL, status TEXT NOT NULL)');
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
    return {
      id: r.id, name: r.name || null, discord: r.discord || null, owner: !!r.owner, created: r.created, pass, ids: [r.id, ...JSON.parse(r.alias || '[]')],
      settings: { ...SETTINGS, ...JSON.parse(r.settings || '{}') }, ref: r.ref || null, refsOk: r.refs_ok || 0, bonus: r.bonus || null,
    };
  }
  userRow(where, ...args) { return this.sql.exec(`SELECT * FROM users WHERE revoked = 0 AND ${where}`, ...args).toArray()[0] || null; }
  getUser(id) { return this.userView(this.userRow('id = ?', id)); }
  async findUserByKey(key) { return this.userView(this.userRow('hash = ?', await hashKey(key))); }
  userByDiscord(discord) { return this.userView(this.userRow('discord = ?', String(discord))); }

  /** Nouveau compte (site, ou /cle sur le bot sans compte). La clé n'est montrée qu'ici. */
  async createUser({ discord = null, name = null, owner = false, ref = null } = {}) {
    const key = newAccountKey(), id = `a${newId()}`;
    if (discord) this.sql.exec('UPDATE users SET discord = NULL WHERE discord = ?', String(discord));
    const parrain = ref && /^a[0-9a-f]{8}$/.test(ref) && this.userRow('id = ?', ref) ? ref : null;
    this.sql.exec('INSERT INTO users (id, hash, name, discord, owner, created, ref) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, await hashKey(key), name ? String(name).slice(0, 40) : null, discord ? String(discord) : null, owner ? 1 : 0, now(), parrain);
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
    const first = alias.length === 0;
    if (!alias.includes(p.id)) alias.push(p.id);
    if (u.pass && u.pass !== p.id) this.sql.exec('UPDATE passes SET discord = NULL WHERE id = ?', u.pass);
    this.sql.exec('UPDATE users SET pass = ?, alias = ? WHERE id = ?', p.id, JSON.stringify(alias), u.id);
    this.sql.exec('UPDATE passes SET account = ?, discord = ? WHERE id = ?', u.id, String(discord), p.id);
    if (first && u.ref) this.referralDone(u.ref, u.name);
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

  // ---------- parrainage : 3 filleuls qui attachent un pass = 7 jours de Pro ----------
  referralDone(refId, name) {
    const r = this.userRow('id = ?', refId);
    if (!r) return;
    const ok = (r.refs_ok || 0) + 1;
    this.sql.exec('UPDATE users SET refs_ok = ? WHERE id = ?', ok, r.id);
    const due = Math.floor(ok / 3);
    if (due > (r.ref_rewarded || 0)) {
      const bonus = Math.max(r.bonus || 0, now()) + 7 * 86400;
      this.sql.exec('UPDATE users SET bonus = ?, ref_rewarded = ? WHERE id = ?', bonus, due, r.id);
      this.addEvent(r.id, 'ref', `🎁 Parrainage : ${ok} filleuls actifs, tu gagnes 7 jours de Pro (jusqu'au ${new Date(bonus * 1000).toLocaleDateString('fr-FR')}).`);
    } else {
      this.addEvent(r.id, 'ref', `👥 ${name || 'Un filleul'} a pris un forfait (${ok % 3}/3 avant ta prochaine semaine de Pro).`);
    }
  }

  // ---------- réglages ----------
  setSettings(uid, patch) {
    const u = this.userRow('id = ?', uid);
    if (!u) throw new Error('Compte introuvable');
    const cur = { ...SETTINGS, ...JSON.parse(u.settings || '{}') };
    for (const k of Object.keys(SETTINGS)) if (typeof patch?.[k] === 'boolean') cur[k] = patch[k];
    if (cur.a2f && !u.discord) throw new Error('A2F : relie d\'abord ton compte au bot (/lier), c\'est lui qui t\'envoie la confirmation.');
    this.sql.exec('UPDATE users SET settings = ? WHERE id = ?', JSON.stringify(cur), uid);
    return cur;
  }
  setSettingsByDiscord(discord, patch) {
    const u = this.userRow('discord = ?', String(discord));
    if (!u) throw new Error('Aucun compte relié : /lier ou /cle');
    return this.setSettings(u.id, patch);
  }

  // ---------- événements (cloche du site, MP du bot) ----------
  addEvent(uid, kind, text, data = {}, discord = null) {
    const u = uid ? this.userRow('id = ?', uid) : null;
    const st = u ? { ...SETTINGS, ...JSON.parse(u.settings || '{}') } : SETTINGS;
    const to = u?.discord || discord;
    const key = DM_SETTING[kind];
    const dm = to && (key == null || st[key]) ? 0 : 2;
    this.sql.exec('INSERT INTO events (uid, discord, kind, text, data, created, dm) VALUES (?, ?, ?, ?, ?, ?, ?)',
      uid, to ? String(to) : null, kind, String(text).slice(0, 500), JSON.stringify(data), now(), dm);
    this.sql.exec('DELETE FROM events WHERE created < ?', now() - 30 * 86400);
  }
  /** Même événement pour tous les comptes (sauf un), ex. fiche publiée. */
  broadcast(kind, text, except) {
    for (const r of this.sql.exec('SELECT id FROM users WHERE revoked = 0 AND id != ?', String(except || '')).toArray()) this.addEvent(r.id, kind, text);
  }
  listEvents(uid) {
    return this.sql.exec('SELECT id, kind, text, created, seen FROM events WHERE uid = ? AND kind != ? ORDER BY id DESC LIMIT 50', uid, 'a2f').toArray();
  }
  seenEvents(uid) { this.sql.exec('UPDATE events SET seen = 1 WHERE uid = ?', uid); return { ok: true }; }
  /** MP à envoyer par le bot (relevés une seule fois). Vérifie au passage les pass qui finissent bientôt. */
  pendingDms() {
    const t = now();
    for (const p of this.sql.exec('SELECT * FROM passes WHERE revoked = 0 AND notified = 0 AND expires IS NOT NULL AND expires > ? AND expires < ?', t, t + 3 * 86400).toArray()) {
      this.sql.exec('UPDATE passes SET notified = 1 WHERE id = ?', p.id);
      const label = TIERS[p.tier]?.label || p.tier;
      this.addEvent(p.account || null, 'expiry', `⏳ Ton pass ${label} se termine le ${new Date(p.expires * 1000).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Paris' })}. Pour prolonger : /acheter.`, {}, p.discord);
    }
    const rows = this.sql.exec('SELECT id, discord, kind, text, data FROM events WHERE dm = 0 AND created > ? ORDER BY id LIMIT 30', t - 86400).toArray();
    for (const r of rows) this.sql.exec('UPDATE events SET dm = 1 WHERE id = ?', r.id);
    return rows.map((r) => ({ ...r, data: JSON.parse(r.data) }));
  }

  // ---------- appareils : MP quand une connexion vient d'un appareil jamais vu ----------
  seenDevice(uid, dev, label) {
    if (!/^[0-9a-f]{16,64}$/.test(String(dev || ''))) return;
    const known = this.sql.exec('SELECT dev FROM devices WHERE uid = ?', uid).toArray();
    if (known.some((d) => d.dev === dev)) { this.sql.exec('UPDATE devices SET last = ? WHERE uid = ? AND dev = ?', now(), uid, dev); return; }
    this.sql.exec('INSERT INTO devices (uid, dev, label, first, last) VALUES (?, ?, ?, ?, ?)', uid, dev, String(label || '').slice(0, 120), now(), now());
    if (known.length) this.addEvent(uid, 'device', `🔐 Nouvelle connexion à ton compte depuis un appareil inconnu : ${String(label || 'navigateur inconnu').slice(0, 120)}. Si ce n'est pas toi : /cle sur le bot pour changer de clé.`);
  }

  // ---------- double sécurité (A2F) : confirmation par bouton dans les MP ----------
  startLogin(uid, info) {
    const id = randHex(12);
    this.sql.exec('DELETE FROM logins WHERE created < ?', now() - 600);
    this.sql.exec('INSERT INTO logins (id, uid, info, created, status) VALUES (?, ?, ?, ?, ?)', id, uid, String(info || '').slice(0, 160), now(), 'wait');
    this.addEvent(uid, 'a2f', `🛡 Quelqu'un essaie de se connecter à ton compte World Intelligence (${String(info || 'appareil inconnu').slice(0, 120)}). C'est toi ?`, { id });
    return id;
  }
  getLogin(id) {
    const r = this.sql.exec('SELECT * FROM logins WHERE id = ?', String(id)).toArray()[0];
    if (!r) return null;
    if (r.status === 'wait' && r.created < now() - 180) return { ...r, status: 'expired' };
    return r;
  }
  decideLogin(id, discord, ok) {
    const r = this.getLogin(id);
    if (!r || r.status !== 'wait') throw new Error('Demande expirée ou déjà traitée');
    const u = this.userRow('id = ?', r.uid);
    if (!u || u.discord !== String(discord)) throw new Error('Cette demande ne te concerne pas');
    this.sql.exec('UPDATE logins SET status = ? WHERE id = ?', ok ? 'ok' : 'no', id);
    return { ok: true, status: ok ? 'ok' : 'no' };
  }
  consumeLogin(id) { this.sql.exec('UPDATE logins SET status = ? WHERE id = ?', 'used', String(id)); }

  // ---------- codes promo (affichés sur le site, vérifiés par l'owner au paiement) ----------
  createPromo({ code, pct, max = null, days = null }) {
    const c = String(code || '').trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,24}$/.test(c)) throw new Error('Code : 3 à 24 lettres, chiffres, - ou _');
    const n = Math.round(Number(pct));
    if (!(n >= 1 && n <= 100)) throw new Error('Réduction : de 1 à 100 %');
    const m = max == null || max === '' ? null : Math.max(1, Math.round(Number(max)));
    const exp = days == null || days === '' ? null : now() + Math.max(1, Number(days)) * 86400;
    this.sql.exec('INSERT INTO promos (code, pct, max, expires, created) VALUES (?, ?, ?, ?, ?) ON CONFLICT (code) DO UPDATE SET pct = excluded.pct, max = excluded.max, expires = excluded.expires', c, n, m, exp, now());
    return this.promoView(c);
  }
  promoView(code) {
    const r = this.sql.exec('SELECT * FROM promos WHERE code = ?', String(code || '').trim().toUpperCase()).toArray()[0];
    if (!r) return null;
    const valid = (r.max == null || r.used < r.max) && (r.expires == null || r.expires > now());
    return { ...r, valid };
  }
  listPromos() { return this.sql.exec('SELECT code FROM promos ORDER BY created DESC').toArray().map((r) => this.promoView(r.code)); }
  deletePromo(code) { return { ok: this.sql.exec('DELETE FROM promos WHERE code = ?', String(code).toUpperCase()).rowsWritten > 0 }; }
  usePromo(code) {
    const p = this.promoView(code);
    if (!p?.valid) throw new Error('Code promo invalide, épuisé ou expiré');
    this.sql.exec('UPDATE promos SET used = used + 1 WHERE code = ?', p.code);
    return this.promoView(p.code);
  }

  // ---------- surveillance (vérifiée par la tâche planifiée du Worker) ----------
  listWatches(uid) { return this.sql.exec('SELECT * FROM watches WHERE uid = ? ORDER BY created DESC', uid).toArray(); }
  addWatch(uid, { kind, target, label }, limit) {
    if (limit != null && this.listWatches(uid).length >= limit) throw new Error(`Limite de ${limit} surveillances pour ton niveau`);
    const id = randHex(6);
    this.sql.exec('INSERT INTO watches (id, uid, kind, target, label, created) VALUES (?, ?, ?, ?, ?, ?)', id, uid, kind, String(target).slice(0, 300), String(label || '').slice(0, 80), now());
    return this.sql.exec('SELECT * FROM watches WHERE id = ?', id).toArray()[0];
  }
  getWatch(uid, id) { return this.sql.exec('SELECT * FROM watches WHERE id = ? AND uid = ?', id, uid).toArray()[0] || null; }
  deleteWatch(uid, id) { return { ok: this.sql.exec('DELETE FROM watches WHERE id = ? AND uid = ?', id, uid).rowsWritten > 0 }; }
  dueWatches(n) { return this.sql.exec('SELECT * FROM watches WHERE checked < ? ORDER BY checked LIMIT ?', now() - 3000, n).toArray(); }
  saveWatch(w, { state, summary, error, change }) {
    if (error) { this.sql.exec('UPDATE watches SET checked = ?, error = ? WHERE id = ?', now(), String(error).slice(0, 200), w.id); return; }
    this.sql.exec('UPDATE watches SET checked = ?, error = NULL, state = ?, summary = ?, changed = COALESCE(?, changed) WHERE id = ?',
      now(), state, String(summary || '').slice(0, 300), change ? now() : null, w.id);
    if (change) this.addEvent(w.uid, 'watch', `👁 Surveillance « ${w.label || w.target} » : ${String(change).slice(0, 300)}`);
  }

  // ---------- recherche de membres (fiches partagées) ----------
  findUserByName(name) {
    const r = this.sql.exec('SELECT id, name FROM users WHERE revoked = 0 AND discord IS NOT NULL AND lower(name) = lower(?)', String(name || '').trim()).toArray();
    return r.length === 1 ? r[0] : null;
  }
  names(ids) {
    const out = {};
    for (const id of [].concat(ids || []).slice(0, 100)) {
      const r = this.sql.exec('SELECT name FROM users WHERE id = ?', String(id)).toArray()[0];
      if (r) out[id] = r.name || id;
    }
    return out;
  }
  deleteUser(id) {
    const ok = this.sql.exec('UPDATE users SET revoked = 1, discord = NULL WHERE id = ? AND revoked = 0', id).rowsWritten > 0;
    return { ok };
  }
  stats() {
    const one = (q, ...a) => this.sql.exec(q, ...a).toArray()[0]?.n || 0;
    const t = now();
    return {
      users: one('SELECT count(*) AS n FROM users WHERE revoked = 0'),
      linked: one('SELECT count(*) AS n FROM users WHERE revoked = 0 AND discord IS NOT NULL'),
      newUsers7: one('SELECT count(*) AS n FROM users WHERE revoked = 0 AND created > ?', t - 7 * 86400),
      passesActive: one('SELECT count(*) AS n FROM passes WHERE revoked = 0 AND (expires IS NULL OR expires > ?)', t),
      byTier: this.sql.exec('SELECT tier, count(*) AS n FROM passes WHERE revoked = 0 AND (expires IS NULL OR expires > ?) GROUP BY tier', t).toArray(),
      passes30: one('SELECT count(*) AS n FROM passes WHERE created > ?', t - 30 * 86400),
      watches: one('SELECT count(*) AS n FROM watches'),
      a2f: this.sql.exec('SELECT settings FROM users WHERE revoked = 0').toArray().filter((r) => JSON.parse(r.settings || '{}').a2f).length,
    };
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
