// Cœur du vault : sessions, liens signés, stockage GitHub Releases.
import { cleanTags } from '../../docs/search.js';
import { ACCOUNT_KEY, accounts, tierOf } from './accounts.js';

const SESSION_TTL = 60 * 60;               // durée d'un jeton de session (s), prolongé tant que le site est ouvert
const SESSION_MAX = 24 * 60 * 60;          // durée maximale d'une session depuis la saisie du code (s)
const LINK_TTL = 24 * 60 * 60;             // durée d'un lien de téléchargement signé (s)
const CHUNK = 95 * 1024 * 1024;            // < 100 Mo (limite de body Cloudflare free)
const MAX_PARTS = 22;                      // 2 sous-requêtes par morceau au download, limite free = 50
const MAX_SIZE = CHUNK * MAX_PARTS;        // ≈ 2 Go par fichier
const te = new TextEncoder();

export class HttpError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}

async function hmac(secret, msg, hash = 'SHA-256') {
  const key = await crypto.subtle.importKey('raw', te.encode(secret), { name: 'HMAC', hash }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, te.encode(msg)));
}

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const nowSec = () => Math.floor(Date.now() / 1000);
// ---------- jetons signés ----------

async function sign(env, scope, ttl) {
  const exp = nowSec() + ttl;
  return { token: `${exp}.${b64url(await hmac(env.SEED, `${scope}:${exp}`))}`, exp };
}

async function verify(env, scope, token) {
  const [exp, sig] = String(token || '').split('.');
  if (!exp || !sig || Number(exp) < nowSec()) return false;
  return safeEqual(sig, b64url(await hmac(env.SEED, `${scope}:${exp}`)));
}

// ---------- sessions ----------
// Jeton : `${exp}.${born}.${uid}.${sig}`. uid = id du compte (a + 8 hex) ou d'un pass seul (8 hex, anciens accès).
// born = moment de la connexion ; renouvelable (POST /api/session) jusqu'à born + 24 h (ou la fin du pass seul).
// Plus de code tournant : les owners se connectent avec la clé de leur compte (rôle donné par le bot).
export async function makeSession(env, uid, born = nowSec(), until = null) {
  const max = Math.min(born + SESSION_MAX, until ?? Infinity);
  const exp = Math.min(nowSec() + SESSION_TTL, max);
  const sig = b64url(await hmac(env.SEED, `s3:${uid}:${born}:${exp}`));
  return { token: `${exp}.${born}.${uid}.${sig}`, exp, max };
}

async function readSession(env, token) {
  const p = String(token || '').split('.');
  if (p.length !== 4) return null;
  const [exp, born, uid, sig] = p;
  if (!/^\d+$/.test(exp) || !/^\d+$/.test(born) || !/^a?[0-9a-f]{8}$/.test(uid) || Number(exp) < nowSec()) return null;
  return safeEqual(sig, b64url(await hmac(env.SEED, `s3:${uid}:${born}:${exp}`))) ? { born: Number(born), uid } : null;
}

/**
 * Qui fait la requête : { uid, ids, owner, pass, account, until }.
 * uid = propriétaire des nouveaux fichiers (« owner » pour un compte owner) ; ids = tous les ids dont les fichiers sont à lui.
 * pass = forfait actif ou null. null si la session est invalide ou le compte supprimé.
 */
export async function whoIs(env, token) {
  const s = await readSession(env, token);
  if (!s) return null;
  const acc = accounts(env);
  if (s.uid.length === 9) { // compte : a + 8 hex (un pass seul a 8 hex, qui peuvent commencer par « a »)
    const u = await acc.getUser(s.uid);
    if (!u) return null;
    const account = { id: u.id, name: u.name, discord: !!u.discord };
    if (u.owner) return { uid: 'owner', ids: ['owner', ...u.ids], owner: true, born: s.born, pass: null, account, until: null, sid: u.id };
    return { uid: u.id, ids: u.ids, owner: false, born: s.born, pass: u.pass?.active ? u.pass : null, bonus: u.bonus, account, until: null, sid: u.id };
  }
  const pass = await acc.getPass(s.uid);
  if (!pass?.active) return null;
  return { uid: s.uid, ids: [s.uid], owner: false, born: s.born, pass, account: null, until: pass.expires, sid: s.uid };
}

/** Connexion : clé de compte (AXK-…) ou pass. Un pass attaché à un compte ouvre ce compte. */
export async function login(env, input) {
  const key = String(input || '').replace(/[\s`]/g, '');
  const acc = accounts(env);
  if (ACCOUNT_KEY.test(key)) {
    const u = await acc.findUserByKey(key);
    return u ? makeSession(env, u.id) : null;
  }
  const pass = await acc.findByKey(key);
  if (!pass) return null;
  if (pass.account && (await acc.getUser(pass.account))) return makeSession(env, pass.account);
  return makeSession(env, pass.id, nowSec(), pass.expires);
}

export async function refreshSession(env, token) {
  const w = await whoIs(env, token);
  if (!w) throw new HttpError(401, 'Session expirée');
  const until = w.until;
  if (Math.min(w.born + SESSION_MAX, until ?? Infinity) <= nowSec() + 60) throw new HttpError(401, 'Session arrivée à son terme — reconnecte-toi');
  return makeSession(env, w.sid, w.born, until);
}

/** Jeton admin : seul le bot (qui a la SEED) peut le fabriquer. Exigé pour supprimer un fichier. */
export const checkAdmin = (env, token) => verify(env, 'admin', token);

/** Lien de téléchargement d'un seul fichier, valable LINK_TTL, sans session. */
export async function fileLink(env, origin, id) {
  if (parseMeta(await gh(env, `/releases/${id}`)).v) {
    throw new HttpError(409, 'Fichier chiffré : un lien ne donnerait que des octets illisibles. Télécharge-le depuis le site.');
  }
  const { token, exp } = await sign(env, `dl:${id}`, LINK_TTL);
  return { url: `${origin}/api/files/${id}/download?dl=${token}`, exp };
}
export const checkFileLink = (env, id, token) => verify(env, `dl:${id}`, token);

// ---------- clés de fichier (archives de pages) ----------
// ARC-<id>-<signature> : donne la lecture d'un seul fichier à toute personne connectée qui a la clé,
// même s'il n'est pas publié. Impossible à fabriquer sans SEED ; créée seulement par le propriétaire.
export async function makeFileKey(env, id, who) {
  await ownRelease(env, id, who);
  return { key: `ARC-${id}-${b64url(await hmac(env.SEED, `fkey:${id}`)).slice(0, 18)}` };
}
export async function checkFileKey(env, key) {
  const m = /^ARC-(\d+)-([A-Za-z0-9_-]{18})$/.exec(String(key || '').trim());
  if (!m) return null;
  return safeEqual(m[2], b64url(await hmac(env.SEED, `fkey:${m[1]}`)).slice(0, 18)) ? m[1] : null;
}
/** Ce qu'il faut pour lire le fichier d'une clé : id, taille, clé de déchiffrement, métadonnées chiffrées. */
export async function openFileKeyInfo(env, key) {
  const id = await checkFileKey(env, key);
  if (!id) throw new HttpError(404, 'Clé d\'archive invalide');
  const rel = await gh(env, `/releases/${id}`);
  const meta = parseMeta(rel);
  if (rel.draft || meta.v !== 3) throw new HttpError(404, 'Archive introuvable (supprimée ?)');
  return { id: rel.id, size: meta.size, created: created(rel), n: meta.n, m: meta.m, fk: await fileKey(env, meta.n) };
}

// ---------- récupération de pages web (archives) ----------
const PAGE_MAX = 6 * 1024 * 1024, ASSET_MAX = 3 * 1024 * 1024;
export function publicUrl(u, env = {}) {
  let url;
  try { url = new URL(String(u || '').trim()); } catch { throw new HttpError(400, 'Adresse invalide'); }
  if (!/^https?:$/.test(url.protocol)) throw new HttpError(400, 'Seules les adresses http(s) sont acceptées');
  if (env.ARCHIVE_ALLOW_PRIVATE !== '1' && /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[?::1\]?$)/i.test(url.hostname) || /^172\.(1[6-9]|2\d|3[01])\./.test(url.hostname)) throw new HttpError(400, 'Adresse privée refusée');
  return url;
}
async function fetchCapped(url, max, accept) {
  const r = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WorldIntel-archive/1.0)', Accept: accept, 'Accept-Language': 'fr,en;q=0.8' }, cf: { cacheTtl: 0 } });
  if (!r.ok) throw new HttpError(502, `Le site répond ${r.status}`);
  const len = Number(r.headers.get('content-length') || 0);
  if (len > max) throw new HttpError(413, `Trop lourd (${Math.round(len / 1048576)} Mo)`);
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf.length > max) throw new HttpError(413, 'Trop lourd');
  return { r, buf };
}
export async function fetchPage(u, env) {
  const url = publicUrl(u, env);
  const { r, buf } = await fetchCapped(url, PAGE_MAX, 'text/html,application/xhtml+xml,*/*;q=0.8');
  const type = r.headers.get('content-type') || '';
  if (!/html|xml|text\/plain/i.test(type)) throw new HttpError(415, `Ce n'est pas une page web (${type || 'type inconnu'})`);
  const cs = /charset=([\w-]+)/i.exec(type)?.[1];
  let html;
  try { html = new TextDecoder(cs || 'utf-8').decode(buf); } catch { html = new TextDecoder().decode(buf); }
  return { html, url: r.url || url.href, type, at: new Date().toISOString() };
}
export async function fetchAsset(u, env) {
  const url = publicUrl(u, env);
  const { r, buf } = await fetchCapped(url, ASSET_MAX, '*/*');
  return new Response(buf, { headers: { 'Content-Type': r.headers.get('content-type') || 'application/octet-stream' } });
}

// ---------- outils réseau / cybersécurité ----------
/** Suit les redirections une à une (10 max) et renvoie la chaîne + les en-têtes de la réponse finale. */
export async function httpInspect(u, env, { body = false } = {}) {
  let url = publicUrl(u, env), chain = [], res = null;
  const t0 = Date.now();
  for (let i = 0; i < 10; i++) {
    res = await fetch(url.href, { method: 'GET', redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WorldIntel-inspect/1.0)', Accept: '*/*' } });
    const loc = res.headers.get('location');
    chain.push({ url: url.href, status: res.status, location: loc || null });
    if (!(res.status >= 300 && res.status < 400 && loc)) break;
    url = publicUrl(new URL(loc, url).href, env);
    res.body?.cancel();
  }
  const headers = {};
  for (const [k, v] of res.headers) headers[k] = headers[k] ? `${headers[k]}, ${v}` : v;
  const cookies = res.headers.getSetCookie ? res.headers.getSetCookie() : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  let text = null;
  if (body) { const buf = new Uint8Array(await res.arrayBuffer()); text = new TextDecoder().decode(buf.slice(0, 64 * 1024)); }
  else res.body?.cancel();
  return { final: url.href, status: res.status, ms: Date.now() - t0, chain, headers, cookies, text };
}

/** Fiche d'une vulnérabilité depuis la base officielle NVD (NIST). */
export async function cveLookup(id) {
  const m = /^CVE-\d{4}-\d{4,7}$/i.exec(String(id || '').trim());
  if (!m) throw new HttpError(400, 'Identifiant attendu : CVE-AAAA-NNNN');
  const r = await fetch(`https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${m[0].toUpperCase()}`, { headers: { 'User-Agent': 'WorldIntel-cve/1.0' } });
  if (!r.ok) throw new HttpError(502, `Base NVD indisponible (${r.status})`);
  const v = (await r.json()).vulnerabilities?.[0]?.cve;
  if (!v) throw new HttpError(404, 'CVE introuvable');
  const metric = v.metrics?.cvssMetricV31?.[0] || v.metrics?.cvssMetricV30?.[0] || v.metrics?.cvssMetricV2?.[0];
  return {
    id: v.id, published: v.published, modified: v.lastModified, status: v.vulnStatus,
    desc: (v.descriptions || []).find((d) => d.lang === 'en')?.value || '',
    score: metric?.cvssData?.baseScore ?? null, severity: metric?.cvssData?.baseSeverity || metric?.baseSeverity || null, vector: metric?.cvssData?.vectorString || null,
    cwe: [...new Set((v.weaknesses || []).flatMap((w) => w.description.map((d) => d.value)))],
    refs: (v.references || []).slice(0, 15).map((x) => ({ url: x.url, tags: x.tags || [] })),
    kev: !!v.cisaExploitAdd, kevDate: v.cisaExploitAdd || null,
  };
}

// ---------- salons de chat sur invitation ----------
const ROOM_TTL = 7 * 24 * 60 * 60;
/** Crée un salon : `${id}.${exp}.${sig}`. Seul le propriétaire (session) peut en créer ; le lien vaut 7 jours. */
export async function makeRoom(env) {
  const id = b64url(crypto.getRandomValues(new Uint8Array(12)));
  const { token, exp } = await sign(env, `room:${id}`, ROOM_TTL);
  return { room: `${id}.${token}`, exp };
}
/** Renvoie l'id du salon si le jeton est valide. */
export async function checkRoom(env, room) {
  const m = /^([A-Za-z0-9_-]{16})\.(\d+\.[A-Za-z0-9_-]+)$/.exec(String(room || ''));
  return m && (await verify(env, `room:${m[1]}`, m[2])) ? m[1] : null;
}

// ---------- GitHub ----------

function ghHeaders(env, extra = {}) {
  return {
    Authorization: `Bearer ${env.GH_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'matrix-vault',
    'Cache-Control': 'no-cache', // toujours la liste fraîche (publication, renommage visibles tout de suite)
    ...extra,
  };
}

// Nom actuel du dépôt (s'il a été renommé ou si le compte a changé de nom, GitHub redirige les lectures,
// mais pas les envois de fichiers : on demande donc le vrai nom une fois, puis on s'en sert partout).
let canonicalRepo = null;
async function repoName(env) {
  if (!canonicalRepo) {
    const res = await fetch(`${env.GH_API || 'https://api.github.com'}/repos/${env.GH_REPO}`, { headers: ghHeaders(env) });
    const r = res.ok ? await res.json() : null;
    canonicalRepo = r?.full_name || env.GH_REPO;
  }
  return canonicalRepo;
}

// Toutes les requêtes passent par le nom actuel du dépôt : après un renommage, GitHub redirige,
// et une redirection perd les identifiants (téléchargements) ou le corps de la requête (envois).
async function gh(env, path, init = {}) {
  const res = await fetch(`${env.GH_API || 'https://api.github.com'}/repos/${await repoName(env)}${path}`, { ...init, headers: ghHeaders(env, init.headers) });
  if (!res.ok) throw new HttpError(res.status === 404 ? 404 : 502, `GitHub ${res.status}: ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

// Releases :
//  - v3 (tout ce qui est envoyé désormais) : body = { v:3, size, parts, n, m, o, pub }.
//      Contenu et métadonnées (nom, type, tags, taille réelle) chiffrés dans le navigateur avec la clé du fichier,
//      clé = HMAC(VAULT_KEY, n) : seul le Worker peut la calculer, il ne la donne qu'aux personnes autorisées.
//      o = id du pass propriétaire (« owner » pour toi), pub = publié (visible par tous les connectés).
//  - v2 : chiffré avec l'ancienne phrase secrète (à convertir depuis le site, owners).
//  - anciennes en clair : body = { name, size, type, parts, tags } (à convertir, owners).
const CONFIG_TAG = 'vault-config';
const B64 = (max, min = 8) => new RegExp(`^[A-Za-z0-9_-]{${min},${max}}$`);
const M_RE = B64(16384, 16);

function parseMeta(release) {
  if (release.tag_name === CONFIG_TAG) throw new HttpError(404, 'Pas un fichier');
  try {
    const m = JSON.parse(release.body || '{}');
    if (typeof m.size === 'number' && typeof m.parts === 'number') {
      if (m.v === 3 || m.v === 2) return m;
      if (typeof m.name === 'string') return { tags: [], ...m };
    }
  } catch {}
  throw new HttpError(404, 'Release sans métadonnées vault');
}

const partName = (i) => `part-${String(i).padStart(3, '0')}`;
const partSize = (meta, i) => (i < meta.parts - 1 ? CHUNK : meta.size - CHUNK * (meta.parts - 1));
const created = (r) => r.published_at || r.created_at;

async function vaultKey(env) {
  if (!env.VAULT_KEY) throw new HttpError(500, 'Secret VAULT_KEY manquant sur le Worker');
  return env.VAULT_KEY;
}
/** Clé d'un fichier (32 octets, base64url) : dérivée de VAULT_KEY, jamais stockée. */
export const fileKey = async (env, n) => b64url(await hmac(await vaultKey(env), `fk:${n}`));
/** Clé du salon de chat commun aux connectés. */
export const chatKey = async (env) => b64url(await hmac(await vaultKey(env), 'chat'));

const mineOf = (who, m) => m.o === who.uid || (who.ids || []).includes(m.o);
// sh = membres d'équipe (ids de compte) : ils lisent et modifient le fichier (fiches partagées)
const sharedWith = (who, m) => Array.isArray(m.sh) && (who.ids || [who.uid]).some((id) => m.sh.includes(id));
const canRead = (who, m) => who.owner || (m.v === 3 && (mineOf(who, m) || m.pub || sharedWith(who, m)));
const canWrite = (who, m) => who.owner || (m.v === 3 && (mineOf(who, m) || sharedWith(who, m)));

async function allReleases(env) {
  const out = [];
  for (let page = 1; page <= 40; page++) {
    const rels = await gh(env, `/releases?per_page=100&page=${page}`);
    for (const r of rels) {
      if (r.draft) continue;
      try { out.push([r, parseMeta(r)]); } catch {}
    }
    if (rels.length < 100) break;
  }
  return out;
}

/** Liste visible par `who` : ses fichiers + les publiés (owners : tout). */
export async function listFiles(env, who) {
  const out = [];
  for (const [r, m] of await allReleases(env)) {
    if (!canRead(who, m)) continue;
    const base = { id: r.id, size: m.size, created: created(r) };
    if (m.v === 3) out.push({ ...base, enc: 3, name: `chiffré-${r.id}.bin`, tags: [], n: m.n, m: m.m, fk: await fileKey(env, m.n), pub: !!m.pub, mine: mineOf(who, m), shared: sharedWith(who, m), ...(who.owner || mineOf(who, m) || sharedWith(who, m) ? { o: m.o, sh: m.sh || [] } : {}) });
    else if (m.v === 2) out.push({ ...base, enc: 2, name: `chiffré-${r.id}.bin`, tags: [], k: m.k, n: m.n, m: m.m, mine: true });
    else out.push({ ...base, name: m.name, type: m.type, tags: m.tags, legacy: true, mine: true });
  }
  return out;
}

/** Espace utilisé par un compte (octets stockés). */
export async function usedBy(env, ids) {
  const set = new Set([].concat(ids));
  let n = 0;
  for (const [, m] of await allReleases(env)) if (m.v === 3 && set.has(m.o)) n += m.size;
  return n;
}

// ---------- configuration de l'ancien coffre (phrase secrète), lue seulement pour la conversion ----------

async function configRelease(env) {
  try { return await gh(env, `/releases/tags/${CONFIG_TAG}`); } catch (e) { if (e.status === 404) return null; throw e; }
}
export async function getVault(env) {
  const r = await configRelease(env);
  if (!r) return { cfg: null };
  try { return { cfg: JSON.parse(r.body) }; } catch { throw new HttpError(500, 'Configuration du coffre illisible'); }
}

// ---------- fichiers ----------

const randomTag = () => 'f' + [...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function createFile(env, body, who) {
  if (body?.v !== 3) throw new HttpError(400, 'Envoi refusé : recharge la page (nouvelle version du site)');
  const size = Number(body.size);
  if (!Number.isInteger(size) || size <= 0) throw new HttpError(400, 'Taille invalide');
  if (size > MAX_SIZE) throw new HttpError(413, `Fichier trop gros (max ${Math.floor((MAX_SIZE / 1024 ** 3) * 10) / 10} Go)`);
  if (!who.owner) {
    const t = tierOf(who);
    if (!t.quota) throw new HttpError(403, 'Pas de forfait actif : achète un pass, puis /forfait sur le bot pour l\'attacher à ton compte.');
    const used = await usedBy(env, who.ids);
    if (used + size > t.quota) throw new HttpError(413, `Espace plein : ${fmt(used)} utilisés sur ${fmt(t.quota)} (niveau ${t.label}). Supprime des fichiers ou passe au niveau supérieur.`);
  }
  const n = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const parts = Math.ceil(size / CHUNK);
  const tag = randomTag();
  const rel = await gh(env, '/releases', {
    method: 'POST',
    body: JSON.stringify({ tag_name: tag, name: tag, body: JSON.stringify({ v: 3, size, parts, n, o: who.uid, pub: false }), draft: true }),
  });
  return { id: rel.id, parts, chunkSize: CHUNK, n, fk: await fileKey(env, n) };
}
const fmt = (n) => { const u = ['o', 'Ko', 'Mo', 'Go', 'To']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return `${n.toFixed(i && n < 10 ? 1 : 0)} ${u[i]}`; };

async function ownRelease(env, id, who) {
  const rel = await gh(env, `/releases/${id}`);
  const meta = parseMeta(rel);
  if (!canWrite(who, meta)) throw new HttpError(403, 'Ce fichier n\'est pas à toi');
  return [rel, meta];
}

export async function uploadPart(env, id, i, request, who) {
  const [rel, meta] = await ownRelease(env, id, who);
  if (!rel.draft) throw new HttpError(409, 'Fichier déjà finalisé');
  if (!Number.isInteger(i) || i < 0 || i >= meta.parts) throw new HttpError(400, 'Index de morceau invalide');
  const expected = partSize(meta, i);
  if (Number(request.headers.get('content-length')) !== expected) throw new HttpError(400, `Taille de morceau attendue : ${expected}`);

  // Retry : si le morceau existe déjà (upload interrompu), on le remplace.
  const existing = rel.assets.find((a) => a.name === partName(i));
  if (existing) await gh(env, `/releases/assets/${existing.id}`, { method: 'DELETE' });

  const { readable, writable } = new FixedLengthStream(expected);
  const pipe = request.body.pipeTo(writable);
  const res = await fetch(`${env.GH_UPLOADS || 'https://uploads.github.com'}/repos/${await repoName(env)}/releases/${id}/assets?name=${partName(i)}`, {
    method: 'POST',
    headers: ghHeaders(env, { 'Content-Type': 'application/octet-stream' }),
    body: readable,
  });
  await pipe.catch(() => {});
  if (!res.ok) throw new HttpError(502, `Upload GitHub ${res.status}: ${await res.text()}`);
  return { ok: true };
}

/** Finalise l'envoi ; m = métadonnées chiffrées par le navigateur. */
export async function completeFile(env, id, body, who) {
  const [rel, meta] = await ownRelease(env, id, who);
  if (!M_RE.test(body?.m || '')) throw new HttpError(400, 'Métadonnées chiffrées manquantes');
  for (let i = 0; i < meta.parts; i++) {
    const a = rel.assets.find((x) => x.name === partName(i));
    if (!a || a.state !== 'uploaded' || a.size !== partSize(meta, i)) throw new HttpError(409, `Morceau ${i} manquant ou incomplet`);
  }
  meta.m = body.m;
  await gh(env, `/releases/${id}`, { method: 'PATCH', body: JSON.stringify({ draft: false, body: JSON.stringify(meta) }) });
  return { ok: true };
}

/** v3 : m (nom/tags rechiffrés) et/ou pub (publier). Anciens fichiers en clair : nom/tags (bot). */
export async function updateFile(env, id, body, who) {
  const [rel, meta] = await ownRelease(env, id, who);
  if (meta.v === 3) {
    if (body?.m !== undefined) { if (!M_RE.test(body.m)) throw new HttpError(400, 'Métadonnées invalides'); meta.m = body.m; }
    const wasPub = !!meta.pub;
    if (body?.pub !== undefined) meta.pub = !!body.pub;
    if (body?.sh !== undefined) {
      if (!Array.isArray(body.sh) || body.sh.length > 20 || !body.sh.every((x) => /^a[0-9a-f]{8}$/.test(x))) throw new HttpError(400, 'Équipe invalide');
      meta.sh = [...new Set(body.sh)].filter((x) => x !== meta.o);
      if (!meta.sh.length) delete meta.sh;
    }
    await gh(env, `/releases/${id}`, { method: 'PATCH', body: JSON.stringify({ body: JSON.stringify(meta) }) });
    return { ok: true, pub: meta.pub, sh: meta.sh || [], published: meta.pub && !wasPub };
  }
  if (meta.v === 2) throw new HttpError(409, 'Ancien fichier chiffré : convertis-le depuis le site');
  if (body?.name !== undefined) {
    const name = String(body.name).trim().slice(0, 255);
    if (!name) throw new HttpError(400, 'Nom vide');
    meta.name = name;
  }
  if (body?.tags !== undefined) meta.tags = cleanTags(body.tags);
  await gh(env, `/releases/${id}`, { method: 'PATCH', body: JSON.stringify({ name: meta.name, body: JSON.stringify(meta) }) });
  return { ok: true };
}

/** Chacun supprime ses fichiers ; les owners (et le bot) peuvent tout supprimer. */
export async function deleteFile(env, id, who) {
  const [rel] = await ownRelease(env, id, who);
  await gh(env, `/releases/${id}`, { method: 'DELETE' });
  if (!rel.draft) await gh(env, `/git/refs/tags/${encodeURIComponent(rel.tag_name)}`, { method: 'DELETE' }).catch(() => {});
  return { ok: true };
}

// Types affichables dans le navigateur pour l'aperçu. Tout le reste est servi en téléchargement.
const INLINE = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', ogv: 'video/ogg',
  mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', m4a: 'audio/mp4',
  pdf: 'application/pdf',
};
const TEXT_EXT = new Set('txt md csv tsv json jsonl ndjson xml yaml yml log ini toml sql js mjs ts jsx tsx py java c cpp h hpp cs go rs rb php html css scss sh ps1 bat lua kt swift dart r tex srt vtt'.split(' '));

function inlineType(meta) {
  const ext = (/\.([a-z0-9]{1,10})$/i.exec(meta.name) || [])[1]?.toLowerCase() || '';
  if (INLINE[ext]) return INLINE[ext];
  // texte (y compris HTML/SVG… jamais interprété : servi en text/plain)
  if (TEXT_EXT.has(ext) || (meta.type || '').startsWith('text/')) return 'text/plain; charset=utf-8';
  return null;
}

/** Lit un morceau entier ou une plage [from, to] via l'URL signée de GitHub. */
async function fetchPart(env, asset, from, to, whole) {
  const range = whole ? {} : { Range: `bytes=${from}-${to}` };
  const r1 = await fetch(`${env.GH_API || 'https://api.github.com'}/repos/${await repoName(env)}/releases/assets/${asset.id}`, {
    headers: ghHeaders(env, { Accept: 'application/octet-stream', ...range }),
    redirect: 'manual',
  });
  let loc = r1.headers.get('location');
  // redirection vers l'API GitHub elle-même (dépôt renommé) : on la suit avec les identifiants
  if (loc && new URL(loc).host === new URL(env.GH_API || 'https://api.github.com').host) {
    const r0 = await fetch(loc, { headers: ghHeaders(env, { Accept: 'application/octet-stream', ...range }), redirect: 'manual' });
    loc = r0.headers.get('location');
    if (!loc) return r0.body;
  }
  // L'URL signée de GitHub ne doit pas recevoir le token.
  const r2 = loc ? await fetch(loc, { headers: range }) : r1;
  if (!r2.body || (whole ? r2.status !== 200 : r2.status !== 206)) throw new Error(`Lecture du morceau ${asset.name} : ${r2.status}`);
  return r2.body;
}

/**
 * Sert un fichier (ou une plage d'octets, pour la lecture/avance rapide des vidéos).
 * inline : affichage dans le navigateur (aperçu) si le type le permet, sinon téléchargement.
 */
export async function downloadFile(env, ctx, id, { inline = false, rangeHeader = null, who = null } = {}) {
  const rel = await gh(env, `/releases/${id}`);
  if (rel.draft) throw new HttpError(404, 'Fichier introuvable');
  const meta = parseMeta(rel);
  if (who && !canRead(who, meta)) throw new HttpError(404, 'Fichier introuvable');
  const parts = [];
  for (let i = 0; i < meta.parts; i++) {
    const a = rel.assets.find((x) => x.name === partName(i));
    if (!a) throw new HttpError(500, `Morceau ${i} manquant`);
    parts.push(a);
  }

  const total = meta.size;
  let start = 0, end = total - 1, partial = false;
  const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader || '');
  if (m && (m[1] || m[2])) {
    if (m[1] === '') start = Math.max(0, total - Number(m[2]));
    else { start = Number(m[1]); if (m[2]) end = Math.min(Number(m[2]), total - 1); }
    if (start > end || start >= total) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
    }
    partial = true;
  }

  const { readable, writable } = new FixedLengthStream(end - start + 1);
  ctx.waitUntil((async () => {
    try {
      for (let i = 0; i < parts.length; i++) {
        const pStart = i * CHUNK, pEnd = pStart + partSize(meta, i) - 1;
        if (pEnd < start || pStart > end) continue;
        const from = Math.max(start, pStart) - pStart, to = Math.min(end, pEnd) - pStart;
        const body = await fetchPart(env, parts[i], from, to, from === 0 && to === pEnd - pStart);
        await body.pipeTo(writable, { preventClose: true });
      }
      await writable.close();
    } catch (e) {
      await writable.abort(e).catch(() => {});
    }
  })());

  // un fichier chiffré n'est que des octets aléatoires : c'est le navigateur qui le déchiffre
  const enc = !!meta.v;
  const type = inline && !enc ? inlineType(meta) : null;
  const headers = {
    'Content-Type': type || (enc ? 'application/octet-stream' : meta.type) || 'application/octet-stream',
    'Content-Disposition': `${type ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(enc ? `chiffré-${id}.bin` : meta.name)}`,
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
  };
  // Un aperçu ouvert directement dans un onglet ne peut exécuter aucun script (SVG piégé, etc.).
  if (type && type !== 'application/pdf') headers['Content-Security-Policy'] = 'sandbox';
  if (partial) headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
  return new Response(readable, { status: partial ? 206 : 200, headers });
}
