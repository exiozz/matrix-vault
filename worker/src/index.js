// World Intelligence — Cloudflare Worker : API du site, comptes (pass achetés), relais du chat. Le bot Discord tourne à part (bot/).
import {
  HttpError, chatKey, checkAdmin, checkFileKey, checkFileLink, checkRoom, completeFile, createFile, deleteFile, downloadFile,
  cveLookup, fetchAsset, fetchPage, fileLink, httpInspect, getVault, listFiles, login, makeFileKey, makeRoom, makeSession, openFileKeyInfo, refreshSession,
  updateFile, uploadPart, usedBy, whoIs,
} from './core.js';
import { DURATIONS, TIERS, accounts, tierKey, tierOf } from './accounts.js';
import { WATCH_KINDS, cleanTarget, runDueWatches, runWatch } from './watch.js';

export { ChatRoom } from './chat.js';
export { Accounts } from './accounts.js';

// ALLOWED_ORIGIN : une ou plusieurs adresses du site, séparées par des virgules (GitHub Pages, Vercel…)
const origins = (env) => String(env.ALLOWED_ORIGIN || '').split(',').map((x) => x.trim()).filter(Boolean);
function cors(env, request) {
  const list = origins(env), o = request?.headers.get('Origin');
  return {
    'Access-Control-Allow-Origin': o && list.includes(o) ? o : list[0],
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Range',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

// Anti-bruteforce, au mieux : compté par instance du Worker (pas global), mais suffit à casser
// une rafale depuis une même IP. 8 essais ratés en 10 min → blocage jusqu'à la fin de la fenêtre.
const FAILS = new Map();
const FAIL_WINDOW = 10 * 60 * 1000, FAIL_MAX = 8;
const SIGNUPS = new Map();
function failState(ip) {
  const now = Date.now();
  for (const [k, v] of FAILS) if (now - v.since > FAIL_WINDOW) FAILS.delete(k);
  return FAILS.get(ip);
}

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const body = (request) => request.json().catch(() => null);
const bearer = (request) => (request.headers.get('authorization') || '').replace(/^Bearer /, '');

const DUR_LABELS = { '1j': '1 jour', '7j': '1 semaine', '30j': '1 mois', vie: 'à vie' };
async function offers(env) {
  return { tiers: TIERS, durations: Object.keys(DURATIONS).map((k) => ({ key: k, label: DUR_LABELS[k] })), ...(await accounts(env).getShop()) };
}

/**
 * Catalogue public des fuites connues (Have I Been Pwned) : nom, date, ampleur, types de données exposées.
 * Aucune donnée de personne : seulement la description de chaque fuite. Mis en cache 12 h.
 */
async function breaches(env, ctx) {
  const src = env.HIBP_API || 'https://haveibeenpwned.com/api/v3';
  const cache = caches.default, key = new Request('https://axhub.cache/breaches-v1');
  const hit = await cache.match(key);
  if (hit) return new Response(hit.body, hit);
  const r = await fetch(`${src}/breaches`, { headers: { 'User-Agent': 'WorldIntel-breach-catalogue', Accept: 'application/json' } });
  if (!r.ok) throw new HttpError(502, `Catalogue des fuites indisponible (${r.status})`);
  const strip = (h) => String(h || '').replace(/<[^>]*>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'").slice(0, 600);
  const list = (await r.json()).map((b) => ({
    name: b.Name, title: b.Title, domain: b.Domain || '', date: b.BreachDate, added: b.AddedDate, count: b.PwnCount,
    classes: b.DataClasses || [], verified: !!b.IsVerified, spam: !!b.IsSpamList, fabricated: !!b.IsFabricated, desc: strip(b.Description),
  }));
  const res = new Response(JSON.stringify(list), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=43200' } });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

/** Description du compte connecté (pour le site). */
async function me(env, who) {
  const acc = accounts(env);
  const u = who.account ? await acc.getUser(who.account.id) : null;
  const extra = u ? { settings: u.settings, referral: { id: u.id, ok: u.refsOk, bonus: u.bonus }, unread: (await acc.listEvents(u.id)).filter((e) => !e.seen).length } : {};
  const base = { uid: who.uid, owner: who.owner, chatKey: await chatKey(env), account: who.account, ...extra };
  if (who.owner) return { ...base, tier: 'owner', label: 'Owner', expires: null, quota: null, used: null, osint: { limit: null, used: 0 }, tools: null, watches: null };
  const k = tierKey(who), t = TIERS[k];
  const bonus = k !== (who.pass?.tier || 'basique');
  return {
    ...base, tier: k, label: bonus ? `${t.label} (parrainage)` : t.label, expires: bonus ? who.bonus : who.pass?.expires ?? null, nopass: !who.pass && !bonus, quota: t.quota, used: await usedBy(env, who.ids),
    osint: { limit: t.osint, used: await acc.used(who.uid, 'osint') }, tools: t.tools, watches: t.watches,
  };
}

/**
 * Gestion : appelée par le bot (jeton admin) ou par le panneau owner du site (session owner).
 * q = chemin après /api/admin (ou /api/owner).
 */
async function adminRoute(env, m, p, b, { bot = false } = {}) {
  let r;
  const acc = accounts(env);
  const wrap = async (fn) => { try { return json(await fn()); } catch (e) { throw e instanceof HttpError ? e : new HttpError(400, e.message); } };
  if (m === 'GET' && p === '/offers') return json(await offers(env));
  if (m === 'POST' && p === '/shop') return wrap(() => acc.setShop(b || {}));
  if (m === 'POST' && p === '/passes') return wrap(() => acc.createPass(b || {}));
  if (m === 'GET' && p === '/passes') return wrap(() => acc.listPasses());
  if ((r = p.match(/^\/passes\/([0-9a-f]{8})$/))) {
    if (m === 'GET') return wrap(async () => (await acc.getPass(r[1])) || Promise.reject(new HttpError(404, 'Pass introuvable')));
    if (m === 'DELETE') return wrap(() => acc.deletePass(r[1]));
    if (m === 'PATCH') return wrap(async () => (b?.duration ? acc.extendPass(r[1], b.duration) : b?.tier ? acc.setTier(r[1], b.tier) : Promise.reject(new HttpError(400, 'duration ou tier attendu'))));
  }
  // comptes (clé AXK-…) : le bot dit qui est owner (OWNER_IDS) et donne le pseudo Discord
  const userInfo = async (u) => {
    if (!u) return { user: null };
    const who = { pass: u.pass?.active ? u.pass : null, bonus: u.bonus };
    const t = u.owner ? null : tierOf(who);
    return {
      user: { id: u.id, name: u.name, owner: u.owner, created: u.created, refsOk: u.refsOk, bonus: u.bonus, a2f: u.settings.a2f }, pass: u.pass, tier: t, tierKey: u.owner ? 'owner' : tierKey(who),
      used: await usedBy(env, u.owner ? ['owner', ...u.ids] : u.ids), osintUsed: await acc.used(u.owner ? 'owner' : u.id, 'osint'),
    };
  };
  if (m === 'GET' && p === '/users') {
    return wrap(async () => Promise.all((await acc.listUsers()).map(async (u) => ({ ...(await userInfo(u)).user, discord: !!u.discord, pass: u.pass, tierKey: (await userInfo(u)).tierKey }))));
  }
  if ((r = p.match(/^\/users\/(a[0-9a-f]{8})$/)) && m === 'DELETE') return wrap(() => acc.deleteUser(r[1]));
  if (m === 'GET' && p === '/stats') {
    return wrap(async () => {
      const files = await listFiles(env, { uid: 'owner', owner: true });
      return { ...(await acc.stats()), files: files.length, bytes: files.reduce((n, f) => n + (f.size || 0), 0), pub: files.filter((f) => f.pub).length };
    });
  }
  // codes promo
  if (m === 'GET' && p === '/promos') return wrap(() => acc.listPromos());
  if (m === 'POST' && p === '/promos') return wrap(() => acc.createPromo(b || {}));
  if ((r = p.match(/^\/promos\/([A-Za-z0-9_-]{3,24})$/)) && m === 'DELETE') return wrap(() => acc.deletePromo(r[1]));
  if ((r = p.match(/^\/promos\/([A-Za-z0-9_-]{3,24})\/use$/)) && m === 'POST') return wrap(() => acc.usePromo(r[1]));
  if (m === 'GET' && p === '/files') return json(await listFiles(env, { uid: 'owner', owner: true }));
  if ((r = p.match(/^\/files\/(\d+)$/)) && m === 'DELETE') return json(await deleteFile(env, r[1], { uid: 'owner', owner: true }));
  if (!bot) throw new HttpError(404, 'Route inconnue');

  // ---------- réservé au bot ----------
  if (m === 'POST' && p === '/users/link') return wrap(async () => userInfo(await acc.linkUser(b || {})));
  if (m === 'POST' && p === '/users/sync') return wrap(async () => userInfo(await acc.syncUser(b || {})));
  if (m === 'POST' && p === '/users/pass') return wrap(async () => userInfo(await acc.setUserPass(b || {})));
  if (m === 'POST' && p === '/users/key') {
    return wrap(async () => {
      let res = await acc.rotateUserKey(b?.discord), created = false;
      if (!res) { res = await acc.createUser({ discord: b?.discord, name: b?.name, owner: b?.owner }); created = true; }
      else await acc.syncUser(b || {});
      return { key: res.key, created, ...(await userInfo(await acc.getUser(res.user.id))) };
    });
  }
  if (m === 'POST' && p === '/users/unlink') return wrap(() => acc.unlinkUser(b?.discord));
  if (m === 'POST' && p === '/users/settings') return wrap(() => acc.setSettingsByDiscord(b?.discord, b?.patch || {}));
  // MP à envoyer (le bot interroge toutes les quelques secondes) et réponse aux demandes A2F
  if (m === 'GET' && p === '/events') return wrap(() => acc.pendingDms());
  if (m === 'POST' && p === '/a2f') return wrap(() => acc.decideLogin(b?.id, b?.discord, !!b?.ok));
  // anciens pass reliés directement à Discord
  if (m === 'POST' && p === '/link') return wrap(async () => (await acc.linkDiscord(b?.key, b?.discord)) || Promise.reject(new HttpError(404, 'Pass invalide, expiré ou supprimé')));
  if (m === 'POST' && p === '/unlink') return wrap(() => acc.unlinkDiscord(b?.discord));
  if ((r = p.match(/^\/discord\/(\d+)$/)) && m === 'GET') {
    return wrap(async () => {
      const pass = await acc.byDiscord(r[1]);
      if (!pass) return { pass: null };
      const t = TIERS[pass.tier];
      return { pass, tier: t, used: await usedBy(env, pass.id), osintUsed: await acc.used(pass.id, 'osint') };
    });
  }
  throw new HttpError(404, 'Route admin inconnue');
}

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const p = url.pathname.replace(/\/+$/, '');
  const m = request.method;
  let r;

  if (m === 'POST' && p === '/api/login') {
    const ip = request.headers.get('cf-connecting-ip') || 'local';
    const st = failState(ip);
    if (st && st.n >= FAIL_MAX) {
      const wait = Math.ceil((st.since + FAIL_WINDOW - Date.now()) / 60000);
      throw new HttpError(429, `Trop d'essais ratés — réessaie dans ${wait} min`);
    }
    const lb = (await body(request)) || {};
    const s = await login(env, lb.password);
    if (!s) {
      FAILS.set(ip, { since: st?.since ?? Date.now(), n: (st?.n ?? 0) + 1 });
      await new Promise((res) => setTimeout(res, 600));
      throw new HttpError(401, 'Clé de compte ou pass invalide (clé perdue ? /cle sur le bot)');
    }
    FAILS.delete(ip);
    const uid = s.token.split('.')[2];
    if (uid.length === 9) {
      const acc = accounts(env), u = await acc.getUser(uid);
      const info = `${String(lb.label || 'navigateur').slice(0, 80)}${request.cf?.country ? ` · ${request.cf.country}` : ''}`;
      // A2F : la session n'est donnée qu'après le clic « c'est moi » dans les MP du bot
      if (u?.settings.a2f && u.discord) return json({ pending: await acc.startLogin(uid, info), dev: lb.device || null });
      await acc.seenDevice(uid, lb.device, info);
    }
    return json(s);
  }

  // A2F : le site attend la réponse de l'utilisateur dans ses MP Discord
  if (m === 'POST' && p === '/api/login/wait') {
    const b = (await body(request)) || {};
    const acc = accounts(env), l = await acc.getLogin(b.id);
    if (!l) throw new HttpError(404, 'Demande inconnue');
    if (l.status === 'ok') {
      await acc.consumeLogin(l.id);
      await acc.seenDevice(l.uid, b.device, l.info);
      return json({ status: 'ok', session: await makeSession(env, l.uid) });
    }
    if (l.status === 'used') throw new HttpError(410, 'Demande déjà utilisée');
    return json({ status: l.status });
  }

  // Code promo : réduction affichée dans les tarifs (l'owner la vérifie au paiement)
  if (m === 'GET' && p === '/api/promo') {
    const pr = await accounts(env).promoView(url.searchParams.get('code'));
    if (!pr?.valid) throw new HttpError(404, 'Code promo invalide ou expiré');
    return json({ code: pr.code, pct: pr.pct });
  }

  // Créer un compte : renvoie la clé une seule fois. 5 comptes par heure et par IP.
  if (m === 'POST' && p === '/api/account') {
    const ip = request.headers.get('cf-connecting-ip') || 'local';
    const now = Date.now();
    for (const [k, v] of SIGNUPS) if (now - v.since > 3600e3) SIGNUPS.delete(k);
    const st = SIGNUPS.get(ip) || { since: now, n: 0 };
    if (st.n >= 5) throw new HttpError(429, 'Trop de comptes créés depuis cette connexion — réessaie dans une heure');
    SIGNUPS.set(ip, { since: st.since, n: st.n + 1 });
    const { key, user } = await accounts(env).createUser({ ref: (await body(request))?.ref || null });
    return json({ key, id: user.id });
  }

  if (m === 'POST' && p === '/api/session') return json(await refreshSession(env, bearer(request)));

  // Offres publiques (page d'accueil du site, /acheter du bot)
  if (m === 'GET' && p === '/api/offers') return json(await offers(env));

  // Téléchargement : session (jeton dans l'URL, pour <img>/<video>) OU lien signé (anciens fichiers en clair).
  if ((r = p.match(/^\/api\/files\/(\d+)\/download$/)) && m === 'GET') {
    let who = await whoIs(env, url.searchParams.get('t'));
    if (!who && !(await checkFileLink(env, r[1], url.searchParams.get('dl')))) throw new HttpError(401, 'Lien expiré');
    // clé d'archive (ARC-…) : lecture de ce fichier précis, même non publié, pour une personne connectée
    if (who && url.searchParams.get('k') && (await checkFileKey(env, url.searchParams.get('k'))) === r[1]) who = null;
    return downloadFile(env, ctx, r[1], { inline: url.searchParams.has('inline'), rangeHeader: request.headers.get('range'), who });
  }

  // Chat P2P : WebSocket de signalisation. Salon commun = session exigée ; salon d'invitation = lien signé.
  if (m === 'GET' && p === '/api/chat') {
    if (request.headers.get('Upgrade') !== 'websocket') throw new HttpError(426, 'WebSocket attendu');
    const origin = request.headers.get('Origin');
    if (origin && !origins(env).includes(origin)) throw new HttpError(403, 'Origine refusée');
    if (!env.ROOMS) throw new HttpError(501, 'Chat non configuré (Durable Object ROOMS absent de wrangler.toml)');
    const q = url.searchParams;
    let name;
    if (q.get('room') === 'vault') {
      if (!(await whoIs(env, q.get('t')))) throw new HttpError(401, 'Session expirée');
      name = 'vault';
    } else {
      const id = await checkRoom(env, q.get('room'));
      if (!id) throw new HttpError(404, 'Lien d\'invitation invalide ou expiré');
      name = `room:${id}`;
    }
    return env.ROOMS.get(env.ROOMS.idFromName(name)).fetch(request);
  }

  // ---------- bot Discord (jeton admin signé avec SEED) ----------
  if (p.startsWith('/api/admin/')) {
    if (!(await checkAdmin(env, bearer(request)))) throw new HttpError(401, 'Jeton admin invalide');
    return adminRoute(env, m, p.slice('/api/admin'.length), m === 'GET' ? null : await body(request), { bot: true });
  }

  // ---------- tout le reste exige une session ----------
  const who = await whoIs(env, bearer(request));
  if (!who) throw new HttpError(401, 'Session expirée');

  if (m === 'GET' && p === '/api/me') return json(await me(env, who));
  const acc = accounts(env);
  const needAccount = () => { if (!who.account) throw new HttpError(403, 'Réservé aux comptes (clé AXK-…) : crée un compte et attache ton pass avec /forfait'); return who.account.id; };
  // panneau owner du site : mêmes actions que le bot
  if (p.startsWith('/api/owner/')) {
    if (!who.owner) throw new HttpError(403, 'Réservé aux owners');
    return adminRoute(env, m, p.slice('/api/owner'.length), m === 'GET' ? null : await body(request));
  }
  // cloche : événements du compte
  if (m === 'GET' && p === '/api/events') return json(await acc.listEvents(needAccount()));
  if (m === 'POST' && p === '/api/events/seen') return json(await acc.seenEvents(needAccount()));
  // réglages (A2F, notifications)
  if (m === 'POST' && p === '/api/settings') {
    const id = needAccount();
    try { return json(await acc.setSettings(id, (await body(request)) || {})); } catch (e) { throw new HttpError(400, e.message); }
  }
  // fiches partagées : retrouver un membre par son pseudo, et les pseudos d'une équipe
  if (m === 'GET' && p === '/api/users/find') {
    const u = await acc.findUserByName(url.searchParams.get('name'));
    if (!u) throw new HttpError(404, 'Aucun membre relié au bot avec ce pseudo exact');
    return json(u);
  }
  if (m === 'POST' && p === '/api/users/names') return json(await acc.names((await body(request))?.ids));
  // surveillance
  if (m === 'GET' && p === '/api/watches') return json({ kinds: WATCH_KINDS, list: await acc.listWatches(needAccount()) });
  if (m === 'POST' && p === '/api/watches') {
    const id = needAccount(), wb = (await body(request)) || {};
    const target = cleanTarget(wb.kind, wb.target, env);
    let w;
    try { w = await acc.addWatch(id, { kind: wb.kind, target, label: wb.label }, who.owner ? null : tierOf(who).watches); } catch (e) { throw new HttpError(403, e.message); }
    await runWatch(env, w); // première vérification = état de référence
    return json(await acc.getWatch(id, w.id));
  }
  if ((r = p.match(/^\/api\/watches\/([0-9a-f]{12})$/)) && m === 'DELETE') return json(await acc.deleteWatch(needAccount(), r[1]));
  if ((r = p.match(/^\/api\/watches\/([0-9a-f]{12})\/check$/)) && m === 'POST') {
    const id = needAccount(), w = await acc.getWatch(id, r[1]);
    if (!w) throw new HttpError(404, 'Surveillance introuvable');
    const res = await runWatch(env, w);
    return json({ ...(await acc.getWatch(id, w.id)), change: res.change || null });
  }
  // Une recherche OSINT : comptée, refusée au-delà de la limite du niveau.
  if (m === 'POST' && p === '/api/usage/osint') {
    if (who.owner) return json({ ok: true, used: 0, limit: null });
    const t = tierOf(who);
    if (!t.osint && t.osint !== null) throw new HttpError(403, 'Pas de forfait actif : les outils en ligne demandent un pass (/forfait sur le bot)');
    const res = await accounts(env).use(who.uid, 'osint', t.osint);
    if (!res.ok) throw new HttpError(429, `Limite de ${res.limit} recherches par jour atteinte (niveau ${t.label})`);
    return json(res);
  }
  if (m === 'POST' && p === '/api/chat/rooms') return json(await makeRoom(env));
  // archives de pages web
  if (m === 'POST' && p === '/api/archive/fetch') {
    if (!who.owner) {
      const t = tierOf(who);
      if (t.archives === 0) throw new HttpError(403, 'Pas de forfait actif : les archives demandent un pass (/forfait sur le bot)');
      const res = await accounts(env).use(who.uid, 'archive', t.archives);
      if (!res.ok) throw new HttpError(429, `Limite de ${res.limit} archives par jour atteinte (niveau ${t.label})`);
    }
    return json(await fetchPage((await body(request))?.url, env));
  }
  // outils réseau / cybersécurité (le comptage des recherches est fait par le site avant l'appel)
  if (m === 'GET' && p === '/api/net/http') return json(await httpInspect(url.searchParams.get('u'), env, { body: url.searchParams.get('body') === '1' }));
  if (m === 'GET' && p === '/api/net/cve') return json(await cveLookup(url.searchParams.get('id')));
  if (m === 'GET' && p === '/api/archive/asset') return fetchAsset(url.searchParams.get('u'), env);
  if ((r = p.match(/^\/api\/files\/(\d+)\/key$/)) && m === 'POST') return json(await makeFileKey(env, r[1], who));
  if ((r = p.match(/^\/api\/key\/(ARC-[\w-]+)$/)) && m === 'GET') return json(await openFileKeyInfo(env, r[1]));
  if (m === 'GET' && p === '/api/data/breaches') return breaches(env, ctx);
  if (m === 'GET' && p === '/api/vault') {
    if (!who.owner) throw new HttpError(403, 'Réservé aux owners');
    return json(await getVault(env));
  }
  if (m === 'GET' && p === '/api/files') return json(await listFiles(env, who));
  if (m === 'POST' && p === '/api/files') return json(await createFile(env, await body(request), who));
  if ((r = p.match(/^\/api\/files\/(\d+)\/parts\/(\d+)$/)) && m === 'PUT') return json(await uploadPart(env, r[1], Number(r[2]), request, who));
  if ((r = p.match(/^\/api\/files\/(\d+)\/complete$/)) && m === 'POST') return json(await completeFile(env, r[1], await body(request), who));
  if ((r = p.match(/^\/api\/files\/(\d+)\/link$/)) && m === 'POST') {
    if (!who.owner) throw new HttpError(403, 'Réservé aux owners');
    return json(await fileLink(env, url.origin, r[1]));
  }
  if ((r = p.match(/^\/api\/files\/(\d+)$/)) && m === 'PATCH') {
    const fb = await body(request);
    const res = await updateFile(env, r[1], fb, who);
    // fiche publiée : prévenir les membres qui l'ont demandé (sans rien dire de son contenu, il est chiffré)
    if (res.published && fb?.kind === 'fiche') await acc.broadcast('pub', `📄 ${who.account?.name || 'Un membre'} a publié une nouvelle fiche sur World Intelligence.`, who.account?.id);
    return json(res);
  }
  if ((r = p.match(/^\/api\/files\/(\d+)$/)) && m === 'DELETE') return json(await deleteFile(env, r[1], who));

  throw new HttpError(404, 'Route inconnue');
}

export default {
  // tâche planifiée (wrangler.toml, [triggers]) : surveillances
  async scheduled(event, env, ctx) { ctx.waitUntil(runDueWatches(env)); },
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(env, request) });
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
    for (const [k, v] of Object.entries(cors(env, request))) out.headers.set(k, v);
    return out;
  },
};
