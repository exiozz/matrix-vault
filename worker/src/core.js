// Cœur du vault : codes tournants, sessions, liens signés, stockage GitHub Releases.
import { cleanTags } from '../../docs/search.js';

const WINDOW = 30 * 60;                    // durée de vie d'un code (s) — doit matcher le bot et docs/app.js
const GRACE = 120;                         // l'ancien code reste valide 2 min après la rotation
const SKEW = 90;                           // le code suivant est accepté 90 s avant la rotation (horloge du bot en avance)
const SESSION_TTL = 60 * 60;               // durée d'un jeton de session (s), prolongé tant que le site est ouvert
const SESSION_MAX = 24 * 60 * 60;          // durée maximale d'une session depuis la saisie du code (s)
const LINK_TTL = 24 * 60 * 60;             // durée d'un lien de téléchargement signé (s)
const CHUNK = 95 * 1024 * 1024;            // < 100 Mo (limite de body Cloudflare free)
const MAX_PARTS = 22;                      // 2 sous-requêtes par morceau au download, limite free = 50
const MAX_SIZE = CHUNK * MAX_PARTS;        // ≈ 2 Go par fichier
// Code d'accès : 30 symboles parmi 66 (majuscules, minuscules, chiffres, symboles ; sans 0 O o 1 I l),
// ≈ 181 bits. Le bot doit générer exactement le même (voir README, « Code d'accès »).
export const CODE_LEN = 30;
export const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!#$%&+=?@^';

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
const windowAt = (sec) => Math.floor(sec / WINDOW);

// ---------- codes tournants (le bot génère les mêmes, voir bot/lib.js) ----------

// Tirage sans biais : on ne garde que les octets < 198 (= 3 × 66).
export async function codeFor(seed, w) {
  let s = '';
  for (let ctr = 0; s.length < CODE_LEN; ctr++) {
    for (const b of await hmac(seed, ctr ? `pw2:${w}:${ctr}` : `pw2:${w}`, 'SHA-512')) {
      if (b < 198 && s.length < CODE_LEN) s += ALPHABET[b % 66];
    }
  }
  return s;
}

export async function checkCode(env, input) {
  const clean = String(input || '').replace(/[\s`]/g, '');
  if (clean.length !== CODE_LEN) return false;
  const t = nowSec();
  const windows = [windowAt(t)];
  if (t % WINDOW < GRACE) windows.push(windowAt(t) - 1);
  if (WINDOW - (t % WINDOW) <= SKEW) windows.push(windowAt(t) + 1);
  let ok = false;
  for (const w of windows) ok = safeEqual(clean, await codeFor(env.SEED, w)) || ok;
  return ok;
}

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

// Session : `${exp}.${born}.${sig}`. born = moment de la saisie du code ; le jeton peut être
// renouvelé (POST /api/session) jusqu'à born + SESSION_MAX, sans redemander de code.
// Les anciens jetons `${exp}.${sig}` restent acceptés jusqu'à leur expiration.
export async function makeSession(env, born = nowSec()) {
  const exp = Math.min(nowSec() + SESSION_TTL, born + SESSION_MAX);
  const sig = b64url(await hmac(env.SEED, `s2:${born}:${exp}`));
  return { token: `${exp}.${born}.${sig}`, exp, max: born + SESSION_MAX };
}

async function readSession(env, token) {
  const p = String(token || '').split('.');
  if (p.length === 2) return (await verify(env, 's', token)) ? { born: Number(p[0]) - SESSION_TTL } : null;
  if (p.length !== 3) return null;
  const [exp, born, sig] = p;
  if (!/^\d+$/.test(exp) || !/^\d+$/.test(born) || Number(exp) < nowSec()) return null;
  if (!safeEqual(sig, b64url(await hmac(env.SEED, `s2:${born}:${exp}`)))) return null;
  return { born: Number(born) };
}

export const checkSession = async (env, token) => !!(await readSession(env, token));

export async function refreshSession(env, token) {
  const s = await readSession(env, token);
  if (!s) throw new HttpError(401, 'Session expirée');
  if (s.born + SESSION_MAX <= nowSec() + 60) throw new HttpError(401, 'Session arrivée à son terme (24 h) — entre un nouveau code');
  return makeSession(env, s.born);
}
/** Jeton admin : seul le bot (qui a la SEED) peut le fabriquer. Exigé pour supprimer un fichier. */
export const checkAdmin = (env, token) => verify(env, 'admin', token);

/** Lien de téléchargement d'un seul fichier, valable LINK_TTL, sans session. */
export async function fileLink(env, origin, id) {
  if (parseMeta(await gh(env, `/releases/${id}`)).v === 2) {
    throw new HttpError(409, 'Fichier chiffré : un lien ne donnerait que des octets illisibles. Télécharge-le depuis le site.');
  }
  const { token, exp } = await sign(env, `dl:${id}`, LINK_TTL);
  return { url: `${origin}/api/files/${id}/download?dl=${token}`, exp };
}
export const checkFileLink = (env, id, token) => verify(env, `dl:${id}`, token);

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
    ...extra,
  };
}

async function gh(env, path, init = {}) {
  const res = await fetch(`${env.GH_API || 'https://api.github.com'}/repos/${env.GH_REPO}${path}`, { ...init, headers: ghHeaders(env, init.headers) });
  if (!res.ok) throw new HttpError(res.status === 404 ? 404 : 502, `GitHub ${res.status}: ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

// Deux sortes de releases :
//  - chiffrées (v2, tout ce qui est envoyé désormais) : body = { v:2, size, parts, k, n, m }. GitHub ne voit
//    qu'un identifiant aléatoire et des octets aléatoires ; nom, type, tags et taille réelle sont dans m (chiffré).
//  - anciennes, en clair : body = { name, size, type, parts, tags }. À migrer depuis le site.
// La release « vault-config » contient le sel et le témoin de la phrase secrète (rien de secret).
const CONFIG_TAG = 'vault-config';
const B64 = (max, min = 8) => new RegExp(`^[A-Za-z0-9_-]{${min},${max}}$`);
const K_RE = B64(120, 40), N_RE = B64(11, 11), M_RE = B64(16384, 16);

function parseMeta(release) {
  if (release.tag_name === CONFIG_TAG) throw new HttpError(404, 'Pas un fichier');
  try {
    const m = JSON.parse(release.body || '{}');
    if (typeof m.size === 'number' && typeof m.parts === 'number') {
      if (m.v === 2) return m;
      if (typeof m.name === 'string') return { tags: [], ...m };
    }
  } catch {}
  throw new HttpError(404, 'Release sans métadonnées vault');
}

const partName = (i) => `part-${String(i).padStart(3, '0')}`;
const partSize = (meta, i) => (i < meta.parts - 1 ? CHUNK : meta.size - CHUNK * (meta.parts - 1));
const created = (r) => r.published_at || r.created_at;
// Le bot (qui n'a pas la phrase secrète) voit un fichier chiffré comme « chiffré-<id>.bin ».
const toFile = (r, m) => (m.v === 2
  ? { id: r.id, name: `chiffré-${r.id}.bin`, size: m.size, type: 'application/octet-stream', tags: [], created: created(r), enc: { k: m.k, n: m.n, m: m.m } }
  : { id: r.id, name: m.name, size: m.size, type: m.type, tags: m.tags, created: created(r), legacy: true });

export async function listFiles(env) {
  const out = [];
  for (let page = 1; page <= 40; page++) {
    const rels = await gh(env, `/releases?per_page=100&page=${page}`);
    for (const r of rels) {
      if (r.draft) continue;
      try { out.push(toFile(r, parseMeta(r))); } catch {}
    }
    if (rels.length < 100) break;
  }
  return out;
}

// ---------- configuration du coffre ----------

async function configRelease(env) {
  try { return await gh(env, `/releases/tags/${CONFIG_TAG}`); } catch (e) { if (e.status === 404) return null; throw e; }
}

export async function getVault(env) {
  const r = await configRelease(env);
  if (!r) return { cfg: null };
  try { return { cfg: JSON.parse(r.body) }; } catch { throw new HttpError(500, 'Configuration du coffre illisible'); }
}

/** Créée une seule fois : impossible de la remplacer depuis le site (on perdrait l'accès aux fichiers). */
export async function createVault(env, body) {
  const iter = Number(body?.iter);
  if (body?.v !== 2 || !Number.isInteger(iter) || iter < 100_000 || iter > 10_000_000 || !B64(32, 16).test(body.salt || '') || !B64(200, 40).test(body.check || '')) {
    throw new HttpError(400, 'Configuration invalide');
  }
  if (await configRelease(env)) throw new HttpError(409, 'Le coffre a déjà une phrase secrète');
  const cfg = { v: 2, iter, salt: body.salt, check: body.check };
  await gh(env, '/releases', { method: 'POST', body: JSON.stringify({ tag_name: CONFIG_TAG, name: CONFIG_TAG, body: JSON.stringify(cfg) }) });
  return { cfg };
}

// ---------- fichiers ----------

const randomTag = () => 'f' + [...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function createFile(env, body) {
  // Plus aucun envoi en clair : le navigateur chiffre tout avant.
  if (body?.v !== 2) throw new HttpError(400, 'Envoi refusé : les fichiers doivent être chiffrés par le site (recharge la page)');
  const size = Number(body.size);
  if (!Number.isInteger(size) || size <= 0) throw new HttpError(400, 'Taille invalide');
  if (size > MAX_SIZE) throw new HttpError(413, `Fichier trop gros (max ${Math.floor((MAX_SIZE / 1024 ** 3) * 10) / 10} Go)`);
  if (!K_RE.test(body.k || '') || !N_RE.test(body.n || '') || !M_RE.test(body.m || '')) throw new HttpError(400, 'Données de chiffrement invalides');
  const parts = Math.ceil(size / CHUNK);
  const tag = randomTag();
  const rel = await gh(env, '/releases', {
    method: 'POST',
    body: JSON.stringify({ tag_name: tag, name: tag, body: JSON.stringify({ v: 2, size, parts, k: body.k, n: body.n, m: body.m }), draft: true }),
  });
  return { id: rel.id, parts, chunkSize: CHUNK };
}

export async function uploadPart(env, id, i, request) {
  const rel = await gh(env, `/releases/${id}`);
  if (!rel.draft) throw new HttpError(409, 'Fichier déjà finalisé');
  const meta = parseMeta(rel);
  if (!Number.isInteger(i) || i < 0 || i >= meta.parts) throw new HttpError(400, 'Index de morceau invalide');
  const expected = partSize(meta, i);
  if (Number(request.headers.get('content-length')) !== expected) throw new HttpError(400, `Taille de morceau attendue : ${expected}`);

  // Retry : si le morceau existe déjà (upload interrompu), on le remplace.
  const existing = rel.assets.find((a) => a.name === partName(i));
  if (existing) await gh(env, `/releases/assets/${existing.id}`, { method: 'DELETE' });

  const { readable, writable } = new FixedLengthStream(expected);
  const pipe = request.body.pipeTo(writable);
  const res = await fetch(`${env.GH_UPLOADS || 'https://uploads.github.com'}/repos/${env.GH_REPO}/releases/${id}/assets?name=${partName(i)}`, {
    method: 'POST',
    headers: ghHeaders(env, { 'Content-Type': 'application/octet-stream' }),
    body: readable,
  });
  await pipe.catch(() => {});
  if (!res.ok) throw new HttpError(502, `Upload GitHub ${res.status}: ${await res.text()}`);
  return { ok: true };
}

export async function completeFile(env, id) {
  const rel = await gh(env, `/releases/${id}`);
  const meta = parseMeta(rel);
  for (let i = 0; i < meta.parts; i++) {
    const a = rel.assets.find((x) => x.name === partName(i));
    if (!a || a.state !== 'uploaded' || a.size !== partSize(meta, i)) throw new HttpError(409, `Morceau ${i} manquant ou incomplet`);
  }
  await gh(env, `/releases/${id}`, { method: 'PATCH', body: JSON.stringify({ draft: false }) });
  return { ok: true };
}

/**
 * Fichier chiffré : le site remplace m (nom/tags rechiffrés dans le navigateur).
 * Ancien fichier en clair : renommer / changer les tags (bot).
 */
export async function updateFile(env, id, body) {
  const rel = await gh(env, `/releases/${id}`);
  const meta = parseMeta(rel);
  if (meta.v === 2) {
    if (!M_RE.test(body?.m || '')) throw new HttpError(409, 'Fichier chiffré : renomme-le et tague-le depuis le site');
    meta.m = body.m;
    const out = await gh(env, `/releases/${id}`, { method: 'PATCH', body: JSON.stringify({ body: JSON.stringify(meta) }) });
    return toFile(out, meta);
  }
  if (body?.name !== undefined) {
    const name = String(body.name).trim().slice(0, 255);
    if (!name) throw new HttpError(400, 'Nom vide');
    meta.name = name;
  }
  if (body?.tags !== undefined) meta.tags = cleanTags(body.tags);
  const out = await gh(env, `/releases/${id}`, { method: 'PATCH', body: JSON.stringify({ name: meta.name, body: JSON.stringify(meta) }) });
  return toFile(out, meta);
}

/**
 * Le bot (admin) peut tout supprimer. Une session du site peut supprimer un envoi inachevé, ou un ancien
 * fichier en clair une fois sa copie chiffrée terminée (migration).
 */
export async function deleteFile(env, id, { admin }) {
  const rel = await gh(env, `/releases/${id}`);
  const meta = parseMeta(rel); // ne supprime que des releases créées par le vault
  if (!admin && !rel.draft && meta.v === 2) throw new HttpError(403, 'Suppression réservée au bot Discord (/remove)');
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
  const r1 = await fetch(`${env.GH_API || 'https://api.github.com'}/repos/${env.GH_REPO}/releases/assets/${asset.id}`, {
    headers: ghHeaders(env, { Accept: 'application/octet-stream', ...range }),
    redirect: 'manual',
  });
  const loc = r1.headers.get('location');
  // L'URL signée de GitHub ne doit pas recevoir le token.
  const r2 = loc ? await fetch(loc, { headers: range }) : r1;
  if (!r2.body || (whole ? r2.status !== 200 : r2.status !== 206)) throw new Error(`Lecture du morceau ${asset.name} : ${r2.status}`);
  return r2.body;
}

/**
 * Sert un fichier (ou une plage d'octets, pour la lecture/avance rapide des vidéos).
 * inline : affichage dans le navigateur (aperçu) si le type le permet, sinon téléchargement.
 */
export async function downloadFile(env, ctx, id, { inline = false, rangeHeader = null } = {}) {
  const rel = await gh(env, `/releases/${id}`);
  if (rel.draft) throw new HttpError(404, 'Fichier introuvable');
  const meta = parseMeta(rel);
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
  const enc = meta.v === 2;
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
