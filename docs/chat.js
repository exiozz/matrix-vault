// Chat pair à pair (WebRTC). Le Worker ne fait que présenter les navigateurs entre eux : ces échanges sont
// chiffrés par la clé du salon (qu'il ne connaît pas), donc il ne peut ni lire ni s'interposer. Ensuite les
// messages passent en direct d'un navigateur à l'autre (DataChannel chiffré DTLS). Rien n'est stocké.
//
// Salons :
//  - « général »  : toutes les personnes connectées au site ; clé donnée par le Worker à la connexion.
//  - invitation   : lien `#chat=<salon signé>~<clé>`. La clé est dans le fragment (#), jamais envoyée au serveur.
//                   L'invité parle sans code Discord et sans accès aux fichiers.
import { importRoomKey, newRoomKey, openJson, sealJson } from './crypto.js';

const ICE = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
const MAX_TEXT = 2000;
const $ = (s, el = document) => el.querySelector(s);
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const store = {
  get(s, k, d) { try { return JSON.parse(s.getItem(k)) ?? d; } catch { return d; } },
  set(s, k, v) { try { s.setItem(k, JSON.stringify(v)); } catch {} },
};

export function initChat({ API, api, getSession, toast }) {
  // ---------- interface ----------
  const root = h('div', 'chat');
  root.innerHTML = `
    <button class="chat-fab" type="button" aria-label="Ouvrir le chat" aria-expanded="false">
      <svg class="fab-ico fab-chat" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 1 19 17H10l-4.5 3.5V17H5A1.5 1.5 0 0 1 3.5 15.5V7A1.5 1.5 0 0 1 5 5.5z"/><circle cx="8.5" cy="11.3" r="1.1"/><circle cx="12" cy="11.3" r="1.1"/><circle cx="15.5" cy="11.3" r="1.1"/></svg>
      <svg class="fab-ico fab-close" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
      <span class="fab-label">Chat</span><b class="chat-badge" hidden></b>
    </button>
    <section class="chat-panel" role="dialog" aria-label="Chat pair à pair" hidden>
      <div class="chat-title"><b>Chat</b><span>pair à pair · rien n'est stocké</span></div>
      <header class="chat-head">
        <div class="chat-tabs" role="tablist"></div>
        <button class="chat-x" type="button" aria-label="Fermer le chat">×</button>
      </header>
      <div class="chat-status"></div>
      <div class="chat-log" aria-live="polite"></div>
      <form class="chat-form" autocomplete="off">
        <input class="chat-input" maxlength="${MAX_TEXT}" placeholder="message…" aria-label="Message" spellcheck="true">
        <button class="chat-send" aria-label="Envoyer">➤</button>
      </form>
      <footer class="chat-foot">
        <button type="button" class="link chat-name"></button>
        <button type="button" class="link chat-invite">+ lien d'invitation</button>
      </footer>
    </section>`;
  document.body.appendChild(root);
  const fab = $('.chat-fab', root), panel = $('.chat-panel', root), log = $('.chat-log', root), tabs = $('.chat-tabs', root);
  const input = $('.chat-input', root), status = $('.chat-status', root), badge = $('.chat-badge', root);

  let myName = store.get(localStorage, 'axhub.pseudo', '') || `anonyme-${Math.random().toString(36).slice(2, 6)}`;
  const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 24) || 'anonyme';
  const rooms = new Map(); // id → salon
  let active = null;

  // ---------- salons ----------
  function addRoom(r) {
    if (rooms.has(r.id)) return rooms.get(r.id);
    Object.assign(r, { peers: new Map(), log: [], unread: 0, ws: null, closed: false, me: null, retry: 0 });
    rooms.set(r.id, r);
    if (!active) active = r.id;
    connect(r);
    draw();
    return r;
  }
  function removeRoom(id) {
    const r = rooms.get(id); if (!r) return;
    r.closed = true;
    for (const p of r.peers.values()) try { p.pc.close(); } catch {}
    try { r.ws?.close(); } catch {}
    clearInterval(r.ping);
    rooms.delete(id);
    if (r.kind === 'invite') saveInvites();
    if (active === id) active = rooms.keys().next().value ?? null;
    draw();
  }
  function saveInvites() {
    store.set(sessionStorage, 'axhub.invites', [...rooms.values()].filter((r) => r.kind === 'invite' && r.mine).map((r) => ({ token: r.token, k: r.k })));
  }
  async function addInvite(token, k, mine = false) {
    const id = `inv:${token.split('.')[0]}`;
    if (rooms.has(id)) return rooms.get(id);
    let key;
    try { key = await importRoomKey(k); } catch { toast('Lien de chat invalide'); return null; }
    const r = addRoom({ id, kind: 'invite', label: `salon ${token.slice(0, 4)}`, token, k, key, mine });
    if (mine) saveInvites();
    return r;
  }

  // ---------- signalisation ----------
  function connect(r) {
    if (r.closed) return;
    let q;
    if (r.kind === 'vault') { const s = getSession(); if (!s) return; q = `room=vault&t=${encodeURIComponent(s.token)}`; }
    else q = `room=${encodeURIComponent(r.token)}`;
    r.state = 'connexion';
    let ws;
    try { ws = new WebSocket(`${API.replace(/^http/, 'ws')}/api/chat?${q}`); } catch { r.state = 'hors ligne'; return draw(); }
    r.ws = ws;
    ws.onopen = () => { r.retry = 0; r.state = 'en ligne'; draw(); clearInterval(r.ping); r.ping = setInterval(() => ws.readyState === 1 && ws.send('{"t":"ping"}'), 25000); };
    ws.onmessage = async (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'welcome') { r.me = m.id; for (const id of m.peers) call(r, id); }
      else if (m.t === 'leave') dropPeer(r, m.id);
      else if (m.t === 'sig') {
        let d; try { d = await openJson(r.key, m.data); } catch { return; } // pas la clé du salon : ignoré
        onSignal(r, m.from, d).catch(() => {});
      }
      draw();
    };
    ws.onclose = (e) => {
      clearInterval(r.ping);
      if (r.ws !== ws) return;
      r.ws = null;
      if (r.closed) return;
      r.state = 'hors ligne'; draw();
      // lien expiré / session finie : inutile d'insister
      if (e.code === 1006 && r.retry > 4) { sys(r, 'Connexion au salon impossible (lien expiré, session finie ou serveur hors ligne).'); return; }
      r.retry++;
      setTimeout(() => connect(r), Math.min(30000, 1500 * r.retry));
    };
  }
  const signal = async (r, to, obj) => { if (r.ws?.readyState === 1) r.ws.send(JSON.stringify({ to, data: await sealJson(r.key, obj) })); };

  // ---------- pairs (WebRTC) ----------
  function peer(r, id) {
    let p = r.peers.get(id);
    if (p) return p;
    const pc = new RTCPeerConnection({ iceServers: ICE });
    p = { id, pc, dc: null, name: null, ice: [] };
    r.peers.set(id, p);
    pc.onicecandidate = (e) => { if (e.candidate) signal(r, id, { k: 'ice', c: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') { sys(r, `Connexion directe impossible avec ${p.name || 'un pair'} (réseau trop fermé).`); dropPeer(r, id); }
      draw();
    };
    pc.ondatachannel = (e) => channel(r, p, e.channel);
    return p;
  }
  async function call(r, id) {
    const p = peer(r, id);
    channel(r, p, p.pc.createDataChannel('chat'));
    await p.pc.setLocalDescription(await p.pc.createOffer());
    signal(r, id, { k: 'offer', sdp: { type: p.pc.localDescription.type, sdp: p.pc.localDescription.sdp } });
    setTimeout(() => {
      if (r.peers.get(id) === p && p.dc?.readyState !== 'open') {
        sys(r, 'Quelqu\'un est dans le salon mais ne répond pas : lien incomplet ou mauvaise clé ?');
        dropPeer(r, id);
      }
    }, 15000);
  }
  async function onSignal(r, from, d) {
    const p = peer(r, from);
    if (d.k === 'offer' || d.k === 'answer') {
      await p.pc.setRemoteDescription(d.sdp);
      for (const c of p.ice.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
      if (d.k === 'offer') {
        await p.pc.setLocalDescription(await p.pc.createAnswer());
        signal(r, from, { k: 'answer', sdp: { type: p.pc.localDescription.type, sdp: p.pc.localDescription.sdp } });
      }
    } else if (d.k === 'ice' && d.c) {
      if (p.pc.remoteDescription) await p.pc.addIceCandidate(d.c).catch(() => {}); else p.ice.push(d.c);
    }
  }
  function channel(r, p, dc) {
    p.dc = dc;
    dc.onopen = () => { dc.send(JSON.stringify({ t: 'hello', name: myName })); draw(); };
    dc.onclose = () => dropPeer(r, p.id);
    dc.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'hello' || m.t === 'name') {
        const before = p.name; p.name = cleanName(m.name);
        if (m.t === 'hello' && !before) sys(r, `${p.name} est là, en direct`);
        else if (before && before !== p.name) sys(r, `${before} s'appelle maintenant ${p.name}`);
      } else if (m.t === 'msg' && typeof m.text === 'string') {
        msg(r, { who: p.name || 'anonyme', text: m.text.slice(0, MAX_TEXT), me: false });
      }
      draw();
    };
  }
  function dropPeer(r, id) {
    const p = r.peers.get(id); if (!p) return;
    r.peers.delete(id);
    try { p.pc.close(); } catch {}
    if (p.name) sys(r, `${p.name} est parti`);
    draw();
  }
  const open = (r) => [...r.peers.values()].filter((p) => p.dc?.readyState === 'open');

  // ---------- messages ----------
  function push(r, item) {
    r.log.push({ ...item, at: new Date() });
    if (r.log.length > 300) r.log.shift();
    if (panel.hidden || active !== r.id) { if (!item.sys) r.unread++; }
    if (active === r.id) drawLog();
    drawBadge();
  }
  const msg = (r, m) => push(r, m);
  const sys = (r, text) => push(r, { sys: true, text });

  $('.chat-form', root).addEventListener('submit', (e) => {
    e.preventDefault();
    const r = rooms.get(active), text = input.value.trim().slice(0, MAX_TEXT);
    if (!r || !text) return;
    const peers = open(r);
    if (!peers.length) { sys(r, 'Personne n\'est connecté en direct : message non envoyé.'); return; }
    for (const p of peers) try { p.dc.send(JSON.stringify({ t: 'msg', text })); } catch {}
    msg(r, { who: myName, text, me: true });
    input.value = '';
  });

  // ---------- dessin ----------
  function drawBadge() {
    const n = [...rooms.values()].reduce((a, r) => a + r.unread, 0);
    badge.hidden = !n; badge.textContent = n > 9 ? '9+' : n;
    fab.classList.toggle('ping', !!n);
  }
  function drawLog() {
    const r = rooms.get(active);
    log.replaceChildren();
    if (!r) {
      log.append(h('p', 'chat-sys', 'Aucun salon. Connecte-toi pour le salon « général », ou ouvre un lien d\'invitation.'));
      return;
    }
    if (!r.log.length) log.append(h('p', 'chat-sys', 'Messages en direct entre navigateurs, chiffrés, jamais stockés. Les personnes du salon voient ton adresse IP.'));
    for (const m of r.log) {
      if (m.sys) { log.append(h('p', 'chat-sys', m.text)); continue; }
      const row = h('div', `chat-msg${m.me ? ' me' : ''}`);
      const meta = h('span', 'chat-who', `${m.who} · ${m.at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`);
      row.append(meta, h('p', 'chat-text', m.text));
      log.append(row);
    }
    log.scrollTop = log.scrollHeight;
  }
  function draw() {
    tabs.replaceChildren(...[...rooms.values()].map((r) => {
      const b = h('button', 'chat-tab', r.label);
      b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(r.id === active));
      b.dataset.id = r.id;
      if (r.unread) b.append(h('i', 'chat-dot'));
      if (r.kind === 'invite') { const x = h('span', 'chat-leave', '×'); x.title = 'Quitter ce salon'; x.dataset.leave = r.id; b.append(x); }
      return b;
    }));
    const r = rooms.get(active);
    if (r) {
      const live = open(r).length, pending = r.peers.size - live;
      status.replaceChildren(
        h('i', `chat-led ${r.state === 'en ligne' ? (live ? 'on' : 'wait') : 'off'}`),
        h('span', null, r.state !== 'en ligne' ? r.state + '…' : live ? `${live} en direct${pending ? ` · ${pending} en connexion` : ''}` : pending ? 'connexion directe…' : 'en attente de quelqu\'un…'),
      );
      if (r.kind === 'invite') {
        const c = h('button', 'link chat-copy', 'copier le lien'); c.type = 'button'; status.append(c);
      }
    } else status.replaceChildren();
    $('.chat-name', root).textContent = `pseudo : ${myName}`;
    $('.chat-invite', root).hidden = !getSession();
    input.disabled = !r;
    drawLog();
  }

  // ---------- actions ----------
  const toggle = (show = panel.hidden) => {
    panel.hidden = !show; fab.setAttribute('aria-expanded', String(show));
    root.classList.toggle('open', show);
    if (show) { const r = rooms.get(active); if (r) r.unread = 0; drawBadge(); draw(); input.focus(); }
  };
  fab.addEventListener('click', () => toggle());
  $('.chat-x', root).addEventListener('click', () => toggle(false));
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden && root.contains(document.activeElement)) toggle(false); });
  tabs.addEventListener('click', (e) => {
    const leave = e.target.closest('[data-leave]');
    if (leave) { removeRoom(leave.dataset.leave); return; }
    const b = e.target.closest('[data-id]'); if (!b) return;
    active = b.dataset.id; const r = rooms.get(active); if (r) r.unread = 0; drawBadge(); draw();
  });
  status.addEventListener('click', (e) => { if (e.target.closest('.chat-copy')) copyLink(rooms.get(active)); });
  $('.chat-name', root).addEventListener('click', () => {
    const n = prompt('Ton pseudo dans le chat :', myName);
    if (n == null) return;
    myName = cleanName(n); store.set(localStorage, 'axhub.pseudo', myName);
    for (const r of rooms.values()) for (const p of open(r)) try { p.dc.send(JSON.stringify({ t: 'name', name: myName })); } catch {}
    draw();
  });
  const linkOf = (r) => `${location.origin}${location.pathname}#chat=${r.token}~${r.k}`;
  function copyLink(r) {
    if (!r || r.kind !== 'invite') return;
    const url = linkOf(r);
    navigator.clipboard.writeText(url).then(() => toast('Lien copié : valable 7 jours, à n\'envoyer qu\'aux bonnes personnes'), () => prompt('Lien d\'invitation (7 jours) :', url));
  }
  $('.chat-invite', root).addEventListener('click', async () => {
    try {
      const { room } = await api('/api/chat/rooms', { method: 'POST' });
      const r = await addInvite(room, newRoomKey(), true);
      if (!r) return;
      active = r.id; draw(); copyLink(r);
    } catch (err) { toast(err.message); }
  });

  // ---------- démarrage ----------
  for (const inv of store.get(sessionStorage, 'axhub.invites', [])) addInvite(inv.token, inv.k, true);
  async function fromHash() {
    const m = /(?:^#|&)chat=([A-Za-z0-9_.-]+)~([A-Za-z0-9_-]{43})/.exec(location.hash);
    if (!m) return;
    const r = await addInvite(m[1], m[2]);
    if (r) { active = r.id; toggle(true); }
  }
  fromHash();
  addEventListener('hashchange', fromHash);
  draw();

  return {
    /** Clé du salon « général » (donnée par le Worker), ou null à la déconnexion. */
    setVaultKey(key) {
      if (!key) return removeRoom('vault');
      if (rooms.has('vault')) return;
      addRoom({ id: 'vault', kind: 'vault', label: 'général', key });
    },
  };
}
