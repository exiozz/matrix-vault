// Chiffrement de bout en bout, dans le navigateur (Web Crypto). Rien de lisible ne sort du navigateur :
// GitHub, le Worker et le bot ne voient que des octets aléatoires (contenu, nom, type, tags, taille réelle).
//
// Clé maître   = 256 premiers bits de PBKDF2-SHA256(phrase secrète, sel du coffre, ITER, 512 bits) — jamais
//                stockée, jamais envoyée. Les 256 bits suivants = clé du salon de chat « coffre ».
// Clé fichier  = 256 bits aléatoires par fichier, stockée chiffrée par la clé maître (champ k).
// Métadonnées  = { name, type, tags, size } chiffrées par la clé fichier (champ m).
// Contenu      = fichier + bourrage (la taille stockée ne trahit pas la taille réelle), découpé en blocs
//                de BLOCK octets, chacun en AES-256-GCM (+16 octets). IV = nonce (8 o, champ n) + index (4 o).
//                Données associées "mv2:<index>:<dernier ?>" : impossible de réordonner ou tronquer.

export const BLOCK = 1024 * 1024;
export const ITER = 600_000;
const TAG = 16;
const te = new TextEncoder(), td = new TextDecoder();

export const b64url = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const unb64url = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));

/** Taille bourrée (Padmé : au plus ~12 % de plus, au moins 4 Kio) : la taille stockée ne dit presque rien. */
export function paddedSize(n) {
  const L = Math.max(n, 4096);
  const E = Math.floor(Math.log2(L));
  const S = Math.floor(Math.log2(E)) + 1;
  const unit = 2 ** (E - S);
  return Math.ceil(L / unit) * unit;
}
export const blockCount = (plain) => Math.max(1, Math.ceil(plain / BLOCK));
export const storedSize = (realSize) => { const p = paddedSize(realSize); return p + blockCount(p) * TAG; };

// ---------- coffre (clé maître) ----------

async function master(pass, salt, iter) {
  const base = await crypto.subtle.importKey('raw', te.encode(pass.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64url(salt), iterations: iter }, base, 512));
  const imp = (b) => crypto.subtle.importKey('raw', b, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const [key, chat] = await Promise.all([imp(bits.slice(0, 32)), imp(bits.slice(32))]);
  bits.fill(0);
  return { key, chat };
}

async function seal(key, bytes, aad) {
  const iv = rand(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(aad) }, key, bytes));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
  return b64url(out);
}
async function open(key, b64, aad) {
  const raw = unb64url(b64);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(0, 12), additionalData: te.encode(aad) }, key, raw.subarray(12)));
}

/** Première utilisation : crée la configuration du coffre (publique, ne révèle rien). */
export async function createVault(pass) {
  const cfg = { v: 2, iter: ITER, salt: b64url(rand(16)) };
  const { key, chat } = await master(pass, cfg.salt, cfg.iter);
  cfg.check = await seal(key, te.encode('matrix-vault'), 'mv2:check');
  return { cfg, key, chat };
}

/** Déverrouille le coffre : { key, chat }, ou null si la phrase est fausse. */
export async function unlockVault(pass, cfg) {
  const keys = await master(pass, cfg.salt, cfg.iter);
  try { await open(keys.key, cfg.check, 'mv2:check'); return keys; } catch { return null; }
}

// ---------- chat ----------
export const newRoomKey = () => b64url(rand(32));
export const importRoomKey = (b64) => crypto.subtle.importKey('raw', unb64url(b64), 'AES-GCM', false, ['encrypt', 'decrypt']);
export const sealJson = (key, obj) => seal(key, te.encode(JSON.stringify(obj)), 'mv2:chat');
export const openJson = async (key, b64) => JSON.parse(td.decode(await open(key, b64, 'mv2:chat')));

// ---------- fichiers ----------

export async function newFileKey(mkey) {
  const raw = rand(32);
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const k = await seal(mkey, raw, 'mv2:key');
  raw.fill(0);
  return { key, k, n: b64url(rand(8)) };
}

export async function openFileKey(mkey, k) {
  const raw = await open(mkey, k, 'mv2:key');
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  raw.fill(0);
  return key;
}

export const sealMeta = (key, meta) => seal(key, te.encode(JSON.stringify(meta)), 'mv2:meta');
export const openMeta = async (key, m) => JSON.parse(td.decode(await open(key, m, 'mv2:meta')));

function blockParams(n, i, total) {
  const iv = new Uint8Array(12);
  iv.set(unb64url(n).subarray(0, 8)); // 8 premiers octets du nonce (la clé est propre au fichier)
  new DataView(iv.buffer).setUint32(8, i);
  return { name: 'AES-GCM', iv, additionalData: te.encode(`mv2:${i}:${i === total - 1 ? 1 : 0}`) };
}

/**
 * Octets stockés [from, to[ du fichier chiffré (bourrage compris), en ne chiffrant que les blocs utiles.
 * Déterministe : un morceau renvoyé après un échec réseau est identique.
 */
export async function encryptRange(file, key, n, from, to) {
  const padded = paddedSize(file.size), total = blockCount(padded), cb = BLOCK + TAG;
  const first = Math.floor(from / cb), last = Math.floor((to - 1) / cb);
  const out = [];
  for (let i = first; i <= last; i++) {
    const len = Math.min(BLOCK, padded - i * BLOCK);
    const plain = new Uint8Array(len); // zéros = bourrage au-delà de la fin du fichier
    if (i * BLOCK < file.size) plain.set(new Uint8Array(await file.slice(i * BLOCK, Math.min((i + 1) * BLOCK, file.size)).arrayBuffer()));
    out.push(new Uint8Array(await crypto.subtle.encrypt(blockParams(n, i, total), key, plain)));
  }
  return new Blob(out).slice(from - first * cb, to - first * cb);
}

/**
 * Déchiffre un flux (réponse fetch) bloc par bloc et retire le bourrage.
 * write(Uint8Array) reçoit le clair dans l'ordre (s'arrêter : lever une exception) ; onProgress(octets lus).
 */
export async function decryptStream(stream, key, n, realSize, write, onProgress = () => {}) {
  const padded = paddedSize(realSize), total = blockCount(padded), cb = BLOCK + TAG;
  const reader = stream.getReader();
  let buf = new Uint8Array(0), i = 0, read = 0, written = 0;
  const flush = async (bytes) => {
    let plain;
    try { plain = new Uint8Array(await crypto.subtle.decrypt(blockParams(n, i, total), key, bytes)); }
    catch { throw new Error('Données altérées ou mauvaise clé'); }
    i++;
    const keep = Math.max(0, Math.min(plain.length, realSize - written));
    if (keep) { written += keep; await write(keep === plain.length ? plain : plain.subarray(0, keep)); }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      read += value.length; onProgress(read);
      const next = new Uint8Array(buf.length + value.length);
      next.set(buf); next.set(value, buf.length); buf = next;
      let off = 0;
      while (buf.length - off >= cb && i < total - 1) { await flush(buf.subarray(off, off + cb)); off += cb; }
      buf = buf.slice(off);
    }
    if (i !== total - 1 || !buf.length) throw new Error('Fichier chiffré incomplet');
    await flush(buf);
  } finally { reader.cancel().catch(() => {}); }
}
