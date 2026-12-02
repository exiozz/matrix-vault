// Matrix Vault — Cloudflare Worker : API du site (le bot Discord tourne à part, voir bot/).
import {
  HttpError, checkAdmin, checkCode, checkFileLink, checkSession, completeFile, createFile, createVault, deleteFile, getVault,
  checkRoom, downloadFile, fileLink, listFiles, makeRoom, makeSession, refreshSession, updateFile, uploadPart,
} from './core.js';

import { handleInteraction, rotate } from './discord.js';

export { ChatRoom } from './chat.js';

function cors(env) {
  return {
    'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Range',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

// Anti-bruteforce, au mieux : compté par instance du Worker (pas global), mais suffit à casser
// une rafale depuis une même IP. 8 codes faux en 10 min → blocage jusqu'à la fin de la fenêtre.
const FAILS = new Map();
const FAIL_WINDOW = 10 * 60 * 1000, FAIL_MAX = 8;
function failState(ip) {
  const now = Date.now();
  for (const [k, v] of FAILS) if (now - v.since > FAIL_WINDOW) FAILS.delete(k);
  return FAILS.get(ip);
}

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const p = url.pathname.replace(/\/+$/, '');
  const m = request.method;
  let r;

  // Bot Discord (commandes slash) : Discord appelle cette adresse, signée en Ed25519.
  if (m === 'POST' && p === '/api/discord') return handleInteraction(request, env, ctx);

  if (m === 'POST' && p === '/api/login') {
    const ip = request.headers.get('cf-connecting-ip') || 'local';
    const st = failState(ip);
    if (st && st.n >= FAIL_MAX) {
      const wait = Math.ceil((st.since + FAIL_WINDOW - Date.now()) / 60000);
      throw new HttpError(429, `Trop d'essais ratés — réessaie dans ${wait} min`);
    }
    const body = await request.json().catch(() => ({}));
    if (!(await checkCode(env, body.password))) {
      FAILS.set(ip, { since: st?.since ?? Date.now(), n: (st?.n ?? 0) + 1 });
      await new Promise((res) => setTimeout(res, 600));
      throw new HttpError(401, 'Code invalide ou expiré — vérifie le dernier MP du bot (ou /code)');
    }
    FAILS.delete(ip);
    return json(await makeSession(env));
  }

  // Renouvellement de session (le site le fait tout seul tant qu'il est ouvert).
  if (m === 'POST' && p === '/api/session') {
    const auth = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
    return json(await refreshSession(env, auth));
  }

  // Téléchargement : session OU lien signé propre au fichier.
  if ((r = p.match(/^\/api\/files\/(\d+)\/download$/)) && m === 'GET') {
    const ok = (await checkSession(env, url.searchParams.get('t'))) || (await checkFileLink(env, r[1], url.searchParams.get('dl')));
    if (!ok) throw new HttpError(401, 'Lien expiré');
    return downloadFile(env, ctx, r[1], { inline: url.searchParams.has('inline'), rangeHeader: request.headers.get('range') });
  }

  // Chat P2P : WebSocket de signalisation. Salon « coffre » = session exigée ; salon d'invitation = lien signé.
  if (m === 'GET' && p === '/api/chat') {
    if (request.headers.get('Upgrade') !== 'websocket') throw new HttpError(426, 'WebSocket attendu');
    const origin = request.headers.get('Origin');
    if (origin && origin !== env.ALLOWED_ORIGIN) throw new HttpError(403, 'Origine refusée');
    if (!env.ROOMS) throw new HttpError(501, 'Chat non configuré (Durable Object ROOMS absent de wrangler.toml)');
    const q = url.searchParams;
    let name;
    if (q.get('room') === 'vault') {
      if (!(await checkSession(env, q.get('t')))) throw new HttpError(401, 'Session expirée');
      name = 'vault';
    } else {
      const id = await checkRoom(env, q.get('room'));
      if (!id) throw new HttpError(404, 'Lien d\'invitation invalide ou expiré');
      name = `room:${id}`;
    }
    return env.ROOMS.get(env.ROOMS.idFromName(name)).fetch(request);
  }

  // Tout le reste exige une session (site) ou le jeton admin (bot).
  const auth = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
  const isAdmin = await checkAdmin(env, auth);
  if (!isAdmin && !(await checkSession(env, auth))) throw new HttpError(401, 'Session expirée');

  if (m === 'POST' && p === '/api/chat/rooms') return json(await makeRoom(env));
  if (m === 'GET' && p === '/api/vault') return json(await getVault(env));
  if (m === 'POST' && p === '/api/vault') return json(await createVault(env, await request.json().catch(() => null)));
  if (m === 'GET' && p === '/api/files') return json(await listFiles(env));
  if (m === 'POST' && p === '/api/files') return json(await createFile(env, await request.json().catch(() => null)));
  if ((r = p.match(/^\/api\/files\/(\d+)\/parts\/(\d+)$/)) && m === 'PUT') return json(await uploadPart(env, r[1], Number(r[2]), request));
  if ((r = p.match(/^\/api\/files\/(\d+)\/complete$/)) && m === 'POST') return json(await completeFile(env, r[1]));
  if ((r = p.match(/^\/api\/files\/(\d+)\/link$/)) && m === 'POST') return json(await fileLink(env, url.origin, r[1]));
  if ((r = p.match(/^\/api\/files\/(\d+)$/)) && m === 'PATCH') {
    const body = await request.json().catch(() => null);
    // la session ne peut que remplacer les métadonnées chiffrées ; renommer en clair reste au bot
    if (!isAdmin && (body?.name !== undefined || body?.tags !== undefined)) throw new HttpError(403, 'Action réservée au bot');
    return json(await updateFile(env, r[1], body));
  }
  if ((r = p.match(/^\/api\/files\/(\d+)$/)) && m === 'DELETE') return json(await deleteFile(env, r[1], { admin: isAdmin }));

  throw new HttpError(404, 'Route inconnue');
}

export default {
  // Toutes les 30 min : nouveau code en MP (et mise à jour des commandes du bot si besoin).
  async scheduled(event, env, ctx) { ctx.waitUntil(rotate(env)); },

  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(env) });
    let res;
    try {
      res = await route(request, env, ctx);
      if (res.status === 101) return res; // WebSocket : renvoyé tel quel
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status >= 500) console.error(e);
      res = json({ error: e instanceof HttpError ? e.message : 'Erreur serveur' }, status);
    }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors(env))) out.headers.set(k, v);
    return out;
  },
};
