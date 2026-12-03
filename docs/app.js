import { CATEGORIES, HELP, SORTS, categoryOf, cleanTags, extOf, formatSize, norm, runQuery } from './search.js';
import { DIRECTORY, TOOLS, TOOL_CATS } from './osint.js';
import { initChat } from './chat.js';
import { ZipWriter, readZip } from './zip.js';
import { APPS } from './apps.js';
import { mountBrain } from './brain.js';
import { b64url, decryptStream, encryptRange, importRoomKey as importKey, openFileKey, openMeta, sealMeta, storedSize, unb64url, unlockVault } from './crypto.js';

const API = String(window.VAULT_API || '').replace(/\/+$/, '');
const WINDOW = 30 * 60; // doit matcher le Worker
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const local = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

// ---------- fond : constellation rouge réactive ----------
// Souris : les points proches s'attirent et se relient au curseur. Clic : onde. Envoi en cours : tout accélère.
const canvas = $('#rain');
const g = canvas.getContext('2d');
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const rain = { pts: [], marks: [], mouse: { x: -1e4, y: -1e4 }, ripples: [], energy: 0, floor: 0 };

function resize() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const n = Math.min(150, Math.floor((innerWidth * innerHeight) / 10000));
  rain.pts = Array.from({ length: n }, () => ({
    x: Math.random() * innerWidth, y: Math.random() * innerHeight,
    vx: (Math.random() - 0.5) * 0.35, vy: (Math.random() - 0.5) * 0.35, r: Math.random() * 1.6 + 0.4,
  }));
  rain.marks = Array.from({ length: 10 }, () => ({ x: Math.random() * innerWidth, y: Math.random() * innerHeight, s: Math.random() * 5 + 3 }));
}

function frame() {
  const { pts, mouse } = rain;
  g.clearRect(0, 0, innerWidth, innerHeight);
  const speed = 1 + Math.max(rain.energy, rain.floor) * 2;
  for (const p of pts) {
    const dx = mouse.x - p.x, dy = mouse.y - p.y, d = Math.hypot(dx, dy);
    if (d < 180 && d > 1) { p.x += (dx / d) * 0.25; p.y += (dy / d) * 0.25; }
    p.x += p.vx * speed; p.y += p.vy * speed;
    if (p.x < -10) p.x = innerWidth + 10; if (p.x > innerWidth + 10) p.x = -10;
    if (p.y < -10) p.y = innerHeight + 10; if (p.y > innerHeight + 10) p.y = -10;
  }
  g.lineWidth = 1;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    for (let j = i + 1; j < pts.length; j++) {
      const b = pts[j], d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d < 120) { g.strokeStyle = `rgba(255,255,255,${(1 - d / 120) * 0.07})`; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); }
    }
    const dm = Math.hypot(a.x - mouse.x, a.y - mouse.y);
    if (dm < 190) { g.strokeStyle = `rgba(255,255,255,${(1 - dm / 190) * 0.22})`; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(mouse.x, mouse.y); g.stroke(); }
  }
  for (const p of pts) { g.fillStyle = 'rgba(255,255,255,.32)'; g.beginPath(); g.arc(p.x, p.y, p.r, 0, Math.PI * 2); g.fill(); }
  // petits repères « + » comme sur un radar
  g.strokeStyle = 'rgba(255,255,255,.12)';
  for (const m of rain.marks) { g.beginPath(); g.moveTo(m.x - m.s, m.y); g.lineTo(m.x + m.s, m.y); g.moveTo(m.x, m.y - m.s); g.lineTo(m.x, m.y + m.s); g.stroke(); }
  rain.ripples = rain.ripples.filter((rp) => rp.r < rp.max);
  for (const rp of rain.ripples) {
    rp.r += 14;
    g.strokeStyle = `rgba(255,255,255,${(1 - rp.r / rp.max) * 0.25})`; g.lineWidth = 2;
    g.beginPath(); g.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2); g.stroke(); g.lineWidth = 1;
  }
  rain.energy *= 0.94;
}

function pulse(x, y) {
  if (reduced) return;
  rain.ripples.push({ x, y, r: 0, max: Math.max(innerWidth, innerHeight) * 0.5 });
  for (const p of rain.pts) { const d = Math.hypot(p.x - x, p.y - y) || 1; if (d < 220) { p.x += ((p.x - x) / d) * 30; p.y += ((p.y - y) / d) * 30; } }
}
const kick = (n = 0.6) => { rain.energy = Math.min(rain.energy + n, 4); };

resize();
addEventListener('resize', resize);
addEventListener('pointermove', (e) => {
  rain.mouse.x = e.clientX; rain.mouse.y = e.clientY;
}, { passive: true });
document.documentElement.addEventListener('pointerleave', () => { rain.mouse.x = rain.mouse.y = -1e4; });
if (reduced) frame();
else {
  addEventListener('pointerdown', (e) => pulse(e.clientX, e.clientY), { passive: true });
  addEventListener('keydown', () => kick(0.35));
  let last = 0;
  const loop = (t) => { if (t - last > 33) { frame(); last = t; } requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
}

// ---------- l'œil ----------
// Vraies paupières (forme recalculée à chaque image), iris en couches, reflets fixes.
// Il suit la souris avec inertie, fait de petites saccades quand on ne bouge plus, cligne au hasard,
// se concentre pendant la saisie du pass, se plisse sur une erreur et s'ouvre grand à la connexion.
const SVGNS = 'http://www.w3.org/2000/svg';
const eyeSvg = $('.eye');
const eye = {
  x: 0, y: 0, tx: 0, ty: 0, open: 1, topen: 1, dil: 1, tdil: 1, squint: 0, blinkT: -1,
  lastMove: performance.now(), idleAt: 0,
};
const E = (sel) => eyeSvg.querySelector(sel);
const CX = 220, CY = 220, L = 60, R = 380; // coins de l'œil
const YL = CY + 7, YR = CY - 3;                // coin intérieur un peu plus bas : forme plus naturelle

/** Points de contrôle des paupières selon l'ouverture (0 fermé, 1 ouvert). */
function lids(open) {
  const up = 112 * open, low = 74 * Math.max(open, 0.06);
  return {
    up, low,
    upper: [[L, YL], [L + 78, CY - up * 1.06], [R - 112, CY - up], [R, YR]],
    lower: [[R, YR], [R - 96, CY + low], [L + 92, CY + low * 0.96], [L, YL]],
  };
}
const lidPoints = (open) => lids(open);
const P2 = (p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
function shapePath(open) {
  const { upper: u, lower: w } = lids(open);
  return `M${P2(u[0])} C ${P2(u[1])}, ${P2(u[2])}, ${P2(u[3])} C ${P2(w[1])}, ${P2(w[2])}, ${P2(w[3])} Z`;
}
const upperPath = (open, dy = 0) => { const u = lids(open).upper.map(([x, y]) => [x, y + dy]); return `M${P2(u[0])} C ${P2(u[1])}, ${P2(u[2])}, ${P2(u[3])}`; };
const lowerPath = (open) => { const w = lids(open).lower; return `M${P2(w[0])} C ${P2(w[1])}, ${P2(w[2])}, ${P2(w[3])}`; };
/** Trait de paupière plein, épais au milieu et effilé vers les coins. */
function lidBand(open, th) {
  const u = lids(open).upper;
  const o1 = [u[1][0], u[1][1] - th], o2 = [u[2][0], u[2][1] - th * 1.15];
  return `M${P2(u[0])} C ${P2(o1)}, ${P2(o2)}, ${P2(u[3])} C ${P2(u[2])}, ${P2(u[1])}, ${P2(u[0])} Z`;
}
/** Point de la paupière supérieure à t∈[0,1] (pour les cils, s'il y en a). */
function upperAt(open, t) {
  const p = lids(open).upper, m = 1 - t;
  const x = m * m * m * p[0][0] + 3 * m * m * t * p[1][0] + 3 * m * t * t * p[2][0] + t * t * t * p[3][0];
  const y = m * m * m * p[0][1] + 3 * m * m * t * p[1][1] + 3 * m * t * t * p[2][1] + t * t * t * p[3][1];
  const dx = 3 * m * m * (p[1][0] - p[0][0]) + 6 * m * t * (p[2][0] - p[1][0]) + 3 * t * t * (p[3][0] - p[2][0]);
  const dy = 3 * m * m * (p[1][1] - p[0][1]) + 6 * m * t * (p[2][1] - p[1][1]) + 3 * t * t * (p[3][1] - p[2][1]);
  return { x, y, dx, dy };
}

// Décor généré une fois : graduations du HUD, fibres et cryptes de l'iris, collerette ondulée.
{
  let ticks = '';
  for (let i = 0; i < 120; i++) {
    const a = (i / 120) * Math.PI * 2, long = i % 10 === 0, r1 = 192, r2 = long ? 182 : 188;
    ticks += `<line x1="${(CX + Math.cos(a) * r1).toFixed(1)}" y1="${(CY + Math.sin(a) * r1).toFixed(1)}" x2="${(CX + Math.cos(a) * r2).toFixed(1)}" y2="${(CY + Math.sin(a) * r2).toFixed(1)}" stroke="#fff" stroke-opacity="${long ? 0.45 : 0.14}" stroke-width="1"/>`;
  }
  if (E('.e-ticks')) E('.e-ticks').innerHTML = ticks;
  let f = '';
  const rnd = (a, b) => a + Math.random() * (b - a);
  for (let i = 0; i < 260; i++) {
    const a = (i / 260) * Math.PI * 2 + rnd(-0.02, 0.02), r1 = rnd(25, 31), r2 = rnd(44, 69);
    const bend = rnd(-0.08, 0.08);
    const mx = Math.cos(a + bend) * (r1 + r2) / 2, my = Math.sin(a + bend) * (r1 + r2) / 2;
    f += `<path d="M${(Math.cos(a) * r1).toFixed(1)} ${(Math.sin(a) * r1).toFixed(1)} Q${mx.toFixed(1)} ${my.toFixed(1)} ${(Math.cos(a) * r2).toFixed(1)} ${(Math.sin(a) * r2).toFixed(1)}" stroke="${i % 4 ? '#fff' : '#9a9aa3'}" stroke-opacity="${rnd(0.05, 0.22).toFixed(2)}" stroke-width="${rnd(0.35, 0.9).toFixed(2)}" fill="none"/>`;
  }
  for (let i = 0; i < 14; i++) {
    const a = rnd(0, Math.PI * 2), r = rnd(40, 60);
    void r;
  }
  E('.e-fibers').innerHTML = f;
  let c = '';
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * Math.PI * 2, r = 33 + Math.sin(i * 1.7) * 2 + Math.random() * 1.2;
    c += `${i ? 'L' : 'M'}${(Math.cos(a) * r).toFixed(1)} ${(Math.sin(a) * r).toFixed(1)}`;
  }
  E('.e-collarette').setAttribute('d', c + 'Z');
}
// Cils : courbés vers l'extérieur, plus longs et plus inclinés vers le coin externe (à droite).
const lashes = Array.from({ length: 11 }, (_, i) => {
  const l = document.createElementNS(SVGNS, 'path');
  E('.e-lashes').appendChild(l);
  const u = i / 10;
  return { el: l, t: 0.16 + u * 0.78, len: 10 + u * 16 + Math.sin(u * Math.PI) * 6, sweep: 0.15 + u * 0.95, w: 1.4 + u * 1.4 };
});

function drawEye() {
  const o = Math.max(0, eye.open * (1 - eye.squint * 0.38) - Math.max(0, eye.y) * 0.002);
  const d = shapePath(Math.max(o, 0.02));
  for (const el of eyeSvg.querySelectorAll('.e-shape')) el.setAttribute('d', d);
  E('.e-socket').setAttribute('d', shapePath(1.12)); // orbite, un peu plus grande que l'œil
  E('.e-crease').setAttribute('d', upperPath(Math.max(o, 0.3) * 1.02 + 0.1, -26));
  E('.e-lidband').setAttribute('d', lidBand(Math.max(o, 0.02), 3 + 5 * Math.min(1, o)));
  E('.e-rim-up').setAttribute('d', upperPath(Math.max(o, 0.02)));
  E('.e-rim-glow').setAttribute('d', upperPath(Math.max(o, 0.02)));
  E('.e-rim-low').setAttribute('d', lowerPath(Math.max(o, 0.02)));
  E('.e-lidshadow').setAttribute('y', CY - lidPoints(o).up * 0.8 - 6);
  for (const lh of lashes) {
    const p = upperAt(Math.max(o, 0.02), lh.t);
    const n = Math.hypot(p.dx, p.dy) || 1;
    const nx = p.dy / n, ny = -p.dx / n; // normale vers l'extérieur
    // direction : normale, penchée vers le coin externe ; extrémité recourbée vers le haut
    const dx = nx + lh.sweep * 0.9, dy = ny - lh.sweep * 0.15, dn = Math.hypot(dx, dy);
    const ux = dx / dn, uy = dy / dn;
    const cx1 = p.x + nx * lh.len * 0.55, cy1 = p.y + ny * lh.len * 0.55;
    const ex = p.x + ux * lh.len, ey = p.y + uy * lh.len - lh.len * 0.12;
    lh.el.setAttribute('d', `M${p.x.toFixed(1)} ${p.y.toFixed(1)} Q${cx1.toFixed(1)} ${cy1.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`);
    lh.el.setAttribute('stroke-width', (lh.w * Math.min(1, o * 1.5)).toFixed(2));
  }
  const sq = 1 - Math.abs(eye.x) / 420;
  E('.e-iris').setAttribute('transform', `translate(${(CX + eye.x).toFixed(2)} ${(CY + eye.y).toFixed(2)}) scale(${sq.toFixed(3)} 1)`);
  E('.e-pupil').setAttribute('r', (24 * eye.dil).toFixed(2));
}

function eyeFrame(now) {
  const r = eyeSvg.getBoundingClientRect();
  if (r.width && r.bottom > 0 && r.top < innerHeight) {
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const idle = now - eye.lastMove > 2500 || rain.mouse.x < -1e3;
    if (idle) {
      // petites saccades : un nouveau point toutes les 0,8 à 2,5 s
      if (now > eye.idleAt) { eye.tx = (Math.random() - 0.5) * 70; eye.ty = (Math.random() - 0.5) * 26; eye.idleAt = now + 800 + Math.random() * 1700; }
    } else {
      const dx = rain.mouse.x - cx, dy = rain.mouse.y - cy, dist = Math.hypot(dx, dy) || 1;
      const reach = Math.min(1, dist / (r.width * 0.9));
      eye.tx = (dx / dist) * 66 * reach; eye.ty = (dy / dist) * 34 * reach;
    }
    const k = idle ? 0.35 : 0.16; // saccade = rapide
    eye.x += (eye.tx - eye.x) * k; eye.y += (eye.ty - eye.y) * k;
    eye.dil += (eye.tdil - eye.dil) * 0.1;
    // clignement : fermeture rapide, réouverture plus lente
    if (eye.blinkT >= 0) {
      const t = (now - eye.blinkT) / 220;
      eye.open = t < 0.4 ? 1 - t / 0.4 : t < 1 ? (t - 0.4) / 0.6 : 1;
      if (t >= 1) eye.blinkT = -1;
      eye.open *= eye.topen;
    } else eye.open += (eye.topen - eye.open) * 0.2;
    drawEye();
  }
  requestAnimationFrame(eyeFrame);
}
addEventListener('pointermove', () => { eye.lastMove = performance.now(); }, { passive: true });
drawEye();
requestAnimationFrame(eyeFrame);

function blink() {
  if (!reduced && !document.hidden) {
    eye.blinkT = performance.now();
    if (Math.random() < 0.2) setTimeout(() => { eye.blinkT = performance.now(); }, 260); // double clignement
  }
  setTimeout(blink, 2200 + Math.random() * 4800);
}
setTimeout(blink, 1500);

function eyeMood(mood) {
  eyeSvg.classList.remove('angry', 'happy', 'scan');
  void eyeSvg.getBoundingClientRect();
  if (mood) eyeSvg.classList.add(mood);
  if (mood === 'angry') { eye.squint = 1; eye.tdil = 0.55; setTimeout(() => { eyeSvg.classList.remove('angry'); eye.squint = 0; eye.tdil = 1; }, 1300); }
  if (mood === 'happy') { eye.topen = 1.12; eye.tdil = 1.55; setTimeout(() => { eyeSvg.classList.remove('happy'); eye.topen = 1; eye.tdil = 1; }, 1500); }
}
addEventListener('pointerdown', (e) => { if (e.target.closest('.hero-right')) { eyeMood('scan'); eye.blinkT = performance.now(); } });

// Petits yeux (logo, bulle de chat) : l'iris suit la souris.
function miniEyes() {
  for (const m of document.querySelectorAll('.mini-eye')) {
    const r = m.getBoundingClientRect();
    if (!r.width) continue;
    const dx = rain.mouse.x - (r.left + r.width / 2), dy = rain.mouse.y - (r.top + r.height / 2), d = Math.hypot(dx, dy) || 1;
    const k = rain.mouse.x < -1e3 ? 0 : Math.min(1, d / 200);
    m.querySelector('.me-iris').setAttribute('transform', `translate(${(18 + (dx / d) * 8 * k).toFixed(2)} ${(12 + (dy / d) * 3.6 * k).toFixed(2)})`);
  }
}
addEventListener('pointermove', miniEyes, { passive: true });
miniEyes();

// ---------- session ----------
// « Rester connecté » : la session vit dans localStorage (partagée entre onglets), sinon dans
// sessionStorage (oubliée à la fermeture de l'onglet). Le jeton est renouvelé tout seul tant que
// le site est ouvert, jusqu'à 24 h après la saisie du code.
const KEY = 'vault';
const store = {
  get() {
    for (const s of [() => sessionStorage, () => localStorage]) {
      try { const v = JSON.parse(s().getItem(KEY) || 'null'); if (v?.token) return v; } catch {}
    }
    return null;
  },
  set(v) {
    try { sessionStorage.removeItem(KEY); } catch {}
    try { localStorage.removeItem(KEY); } catch {}
    if (!v) return;
    try { (v.remember ? localStorage : sessionStorage).setItem(KEY, JSON.stringify(v)); } catch {}
  },
};
let session = store.get();
if (session && session.exp * 1000 < Date.now()) { session = null; store.set(null); }

const NET_ERR = !API
  ? 'Adresse du serveur absente : docs/config.js doit contenir l\'URL du Worker.'
  : 'Serveur injoignable. Vérifie ta connexion ; si ça dure, le Worker est hors ligne, l\'URL de docs/config.js est fausse, ou ALLOWED_ORIGIN (wrangler.toml) ne correspond pas à l\'adresse de ce site.';

async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(API + path, {
      ...opts,
      headers: { ...(typeof opts.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...(session ? { Authorization: `Bearer ${session.token}` } : {}) },
    });
  } catch { throw new Error(NET_ERR); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session && !opts.noLogout) logout(data.error && !/^Session expirée$/.test(data.error) ? data.error : 'Session terminée (pass expiré ou supprimé, ou délai dépassé) — reconnecte-toi.');
  if (!res.ok) throw new Error(data.error || `Erreur ${res.status}`);
  return data;
}

function saveSession(s, remember) {
  session = { token: s.token, exp: s.exp, max: s.max || s.exp, remember: !!remember };
  store.set(session);
}

// Renouvellement : 20 min avant l'expiration du jeton, si l'onglet est visible.
let renewing = null;
function renew() {
  if (!session || renewing || document.hidden) return;
  const left = session.exp - Math.floor(Date.now() / 1000);
  if (left > 20 * 60 || session.exp >= session.max) return;
  const token = session.token;
  renewing = api('/api/session', { method: 'POST', noLogout: true })
    .then((s) => { if (session?.token === token) saveSession(s, session.remember); })
    .catch((err) => { if (/expir|terme/i.test(err.message) && session?.token === token && session.exp * 1000 < Date.now()) logout(err.message); })
    .finally(() => { renewing = null; });
}

// Un autre onglet s'est connecté, a renouvelé ou s'est déconnecté.
addEventListener('storage', (e) => {
  if (e.key !== KEY) return;
  const next = store.get();
  if (!next && session?.remember) logout();
  else if (next && (!session || next.token !== session.token)) { const was = !!session; session = next; if (!was) enter(); }
  // (la phrase secrète, elle, n'est jamais partagée entre onglets)
});

const fmtClock = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.max(0, s % 60)).padStart(2, '0')}`;
const fmtDate = (d) => new Date(d).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: '2-digit' });

function toast(msg) {
  const t = $('#toast');
  // l'aperçu est dans la « top layer » : le toast doit être dedans pour rester visible
  const host = document.querySelector('#preview[open]') || document.body;
  if (t.parentElement !== host) host.appendChild(t);
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 2600);
}

setInterval(tick, 1000);
function tick() {
  const now = Math.floor(Date.now() / 1000);
  $('#rotate').textContent = fmtClock(WINDOW - (now % WINDOW));
  if (session) {
    const left = session.exp - now;
    if (left <= 0) logout('Session terminée (pass expiré ou supprimé, ou délai dépassé) — reconnecte-toi.');
    else {
      renew();
      const total = Math.max(left, (session.max || session.exp) - now);
      $('#session-left').textContent = total >= 3600 ? `${Math.floor(total / 3600)} h ${String(Math.floor((total % 3600) / 60)).padStart(2, '0')}` : fmtClock(total);
      $('#session-left').title = session.exp < (session.max || 0) ? 'Prolongée automatiquement tant que le site est ouvert' : '';
    }
  }
}

function show(which) {
  for (const id of ['login', 'app']) $(`#${id}`).hidden = which !== id;
  $('#gate').hidden = which === 'app';
  document.body.classList.toggle('in', which === 'app');
  if (which === 'login' && matchMedia('(min-width: 900px)').matches) setTimeout(() => $('#pw').focus({ preventScroll: true }), 0);
}

function logout(msg) {
  const was = session;
  session = null; store.set(null);
  resetData();
  setMsg(msg ? `> ${msg}` : was ? '> déconnecté.' : '', !!msg);
  show('login');
}

// Oublie tout ce qui a été déchiffré (déconnexion).
function resetData() {
  chatVault(null);
  me = null; files = []; rawJson = ''; keyCache.clear(); queue.length = 0;
  fiches = []; ficheCache.clear(); fcur = null; fdirty = false;
  if (pv.open) closePreview();
  $('#list').innerHTML = ''; $('#queue').innerHTML = ''; $('#legacy').hidden = true;
}

// ---------- login : clé de compte (AXK-…) ou pass (30 symboles) ----------
const PASS_LEN = 30;
const PASS_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!#$%&+=?@^';
const ACCOUNT_RE = /^AXK-[A-Za-z2-9]{28}$/;
const pw = $('#pw');
const remember = $('#remember');
remember.checked = local.get('vault.remember', false);
remember.addEventListener('change', () => local.set('vault.remember', remember.checked));

function setMsg(text, err = false) { const m = $('#login-msg'); m.className = err ? 'msg err' : 'msg'; m.textContent = text; }
const cleanCode = (s) => String(s).replace(/[\s`]/g, '');
const isPass = (c) => c.length === PASS_LEN && [...c].every((x) => PASS_ALPHABET.includes(x));
const keyKind = (c) => (ACCOUNT_RE.test(c) ? 'compte' : isPass(c) ? 'pass' : null);

/** Extrait la clé d'un texte collé (message du bot entier, bloc de code…). */
function codeFromPaste(text) {
  const t = String(text);
  const acc = t.match(/AXK-[A-Za-z2-9]{28}/);
  if (acc) return acc[0];
  for (const m of t.matchAll(/`+\s*([^`]+?)\s*`+/g)) if (keyKind(cleanCode(m[1]))) return cleanCode(m[1]);
  const words = t.split(/\s+/).filter((w) => keyKind(w));
  return words.length ? words[words.length - 1] : cleanCode(t);
}

function onCodeInput() {
  const code = cleanCode(pw.value), kind = keyKind(code);
  eye.tdil = kind ? 1.35 : code.length ? 0.75 : 1; // se concentre pendant la saisie
  $('#pw-count').textContent = kind === 'compte' ? 'clé de compte ✓' : kind === 'pass' ? 'pass ✓' : code.startsWith('AXK-') ? `${code.length}/32` : 'AXK-…';
  $('#pw-count').classList.toggle('ok', !!kind);
  $('#login-form').classList.toggle('ready', !!kind);
  if (/impossible|incomplète/.test($('#login-msg').textContent)) setMsg('');
  // envoi automatique dès que la clé est complète
  if (kind && code !== lastTried && !loggingIn) $('#login-form').requestSubmit();
}

let lastTried = '', loggingIn = false;
pw.addEventListener('input', onCodeInput);
pw.addEventListener('paste', (e) => {
  const text = e.clipboardData?.getData('text');
  if (!text) return;
  e.preventDefault();
  pw.value = codeFromPaste(text);
  onCodeInput();
});
$('#pw-eye').addEventListener('click', () => {
  const hide = pw.type === 'text';
  pw.type = hide ? 'password' : 'text';
  $('#pw-eye').textContent = hide ? 'afficher' : 'masquer';
  pw.focus();
});

// Appareil : un identifiant aléatoire gardé dans ce navigateur (MP « nouvel appareil » s'il est inconnu).
let device = local.get('vault.dev', '');
if (!/^[0-9a-f]{32}$/.test(device)) { device = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join(''); local.set('vault.dev', device); }
function deviceLabel() {
  const ua = navigator.userAgent;
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'navigateur';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'système inconnu';
  return `${br} sur ${os}`;
}
// Parrainage : ?ref=… dans l'adresse, gardé jusqu'à la création du compte
{
  const ref = new URLSearchParams(location.search).get('ref');
  if (/^a[0-9a-f]{8}$/.test(ref || '')) { local.set('vault.ref', ref); history.replaceState(null, '', location.pathname + location.hash); }
}

/** A2F : attend le clic « C'est moi » dans les MP du bot (3 min max). */
async function waitA2F(id) {
  const until = Date.now() + 185e3;
  while (Date.now() < until) {
    const left = Math.ceil((until - Date.now()) / 1000);
    setMsg(`> 🛡 confirme la connexion dans tes MP Discord (bouton « C'est moi »)… ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`);
    await new Promise((r) => setTimeout(r, 2000));
    const r = await api('/api/login/wait', { method: 'POST', body: JSON.stringify({ id, device }) });
    if (r.status === 'ok') return r.session;
    if (r.status === 'no') throw new Error('Connexion refusée depuis Discord');
    if (r.status === 'expired') break;
  }
  throw new Error('Pas de confirmation reçue à temps : réessaie (le bot doit pouvoir t\'envoyer des MP)');
}

async function loginWith(code) {
  const btn = $('#login-form button[type=submit]');
  lastTried = code;
  loggingIn = true; btn.disabled = true; setMsg('> vérification…');
  try {
    let s = await api('/api/login', { method: 'POST', body: JSON.stringify({ password: code, device, label: deviceLabel() }) });
    if (s.pending) s = await waitA2F(s.pending);
    saveSession(s, remember.checked);
    pw.value = ''; setMsg(''); onCodeInput();
    $('#signup-box').hidden = true; $('#login-form').hidden = false;
    eyeMood('happy');
    enter();
  } catch (err) {
    setMsg(`> ${err.message}`, true);
    shake($('#login-form')); eyeMood('angry');
    pw.select();
  } finally { loggingIn = false; btn.disabled = false; }
}

$('#login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (loggingIn) return;
  const code = cleanCode(pw.value);
  if (!keyKind(code)) { setMsg('> clé incomplète : une clé de compte ressemble à AXK- suivi de 28 lettres et chiffres', true); pw.focus(); return; }
  loginWith(code);
});

// ---------- créer un compte ----------
let newKey = '';
$('#signup').addEventListener('click', async (e) => {
  const b = e.currentTarget;
  b.disabled = true; setMsg('> création du compte…');
  try {
    const r = await api('/api/account', { method: 'POST', body: JSON.stringify({ ref: local.get('vault.ref', null) }) });
    newKey = r.key;
    $('#signup-key').textContent = r.key;
    $('#login-form').hidden = true; $('#signup-box').hidden = false; setMsg('');
    eyeMood('happy');
  } catch (err) { setMsg(`> ${err.message}`, true); } finally { b.disabled = false; }
});
$('#signup-copy').addEventListener('click', async (e) => {
  try { await navigator.clipboard.writeText(newKey); e.currentTarget.textContent = 'copié ✓'; } catch { getSelection().selectAllChildren($('#signup-key')); }
});
$('#signup-go').addEventListener('click', () => { $('#login-form').hidden = false; $('#signup-box').hidden = true; if (newKey) loginWith(newKey); });

function shake(el) { el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); }

// ---------- compte ----------
// Ce que le pass permet (niveau, expiration, espace, recherches OSINT), renvoyé par /api/me.
let me = null;
const keyCache = new Map(); // id → { fk, key, m, meta }

const fmtLeftDays = (exp) => {
  const s = exp - Math.floor(Date.now() / 1000);
  if (s <= 0) return 'expiré';
  if (s < 3600) return `${Math.ceil(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} j`;
};

async function loadMe() {
  me = await api('/api/me');
  chatVault(await importKey(me.chatKey));
  $('#tab-btn-admin').hidden = !me.owner;
  drawBellCount(me.unread || 0);
  drawMe();
}

function drawMe() {
  if (!me) return;
  const a = $('#acct');
  a.className = `acct tier-${me.tier}`;
  a.replaceChildren();
  if (me.account?.name) { const n = document.createElement('i'); n.className = 'acct-name'; n.textContent = me.account.name; a.append(n); }
  const b = document.createElement('b'); b.textContent = me.label; a.append(b);
  if (me.expires) { const s = document.createElement('span'); s.textContent = `expire dans ${fmtLeftDays(me.expires)}`; s.title = new Date(me.expires * 1000).toLocaleString('fr-FR'); a.append(s); }
  else if (!me.owner) { const s = document.createElement('span'); s.textContent = me.nopass ? 'gratuit' : 'à vie'; a.append(s); }
  const q = $('#quota');
  q.hidden = !me.quota;
  if (me.quota) {
    const pct = Math.min(100, (me.used / me.quota) * 100);
    $('#quota-bar').style.width = `${pct}%`;
    $('#quota-bar').classList.toggle('full', pct > 90);
    $('#quota-txt').textContent = `${formatSize(me.used)} / ${formatSize(me.quota)}`;
  }
  // cartes du haut
  const who = me.account?.name ? `Bonjour, ${me.account.name}` : me.owner ? 'Bonjour, owner' : 'Bonjour';
  $('#hello').textContent = me.owner ? `${who} · owner` : me.nopass ? `${who} · Basique (gratuit)` : `${who} · ${me.label}${me.expires ? ` · encore ${fmtLeftDays(me.expires)}` : ' · à vie'}`;
  if (me.quota === 0) { $('#kpi-space').textContent = '—'; $('#kpi-space-s').textContent = 'pas de forfait actif'; $('#kpi-space-bar').style.width = '0'; }
  else if (me.quota == null) { $('#kpi-space').textContent = '∞'; $('#kpi-space-s').textContent = 'sans limite (owner)'; $('#kpi-space-bar').style.width = '0'; }
  else {
    $('#kpi-space').textContent = `${Math.round((me.used / me.quota) * 100)} %`;
    $('#kpi-space-s').textContent = `${formatSize(me.used)} sur ${formatSize(me.quota)}`;
    $('#kpi-space-bar').style.width = `${Math.min(100, (me.used / me.quota) * 100)}%`;
  }
  drawOsintUsage();
  if (!$('#tab-account').hidden) drawAccount();
}

// ---------- onglets ----------
const TABS = { home: 'Accueil', fiches: 'Fiches', files: 'Fichiers', osint: 'Outils', data: 'Data', apps: 'Applications', account: 'Mon compte', admin: 'Admin' };
function setTab(name) {
  if (!TABS[name] || (name === 'admin' && !me?.owner)) name = 'home';
  if (name !== 'fiches' && fdirty && !$('#tab-fiches').hidden && !confirm('La fiche ouverte a des modifications non enregistrées. Quitter quand même ?')) return;
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  for (const t of Object.keys(TABS)) $(`#tab-${t}`).hidden = name !== t;
  $('#page-title').textContent = TABS[name];
  document.querySelector('.kpis').hidden = !['home', 'files'].includes(name);
  if (name === 'osint') { initOsint(); drawOsintUsage(); loadWatches(); }
  if (name === 'admin') loadAdmin();
  if (name === 'apps') drawApps();
  if (name === 'data') setDView(dview);
  if (name === 'fiches') { drawFicheList(); drawFicheEditor(); if (fview === 'map') drawMap(); }
  if (name === 'home') { drawRecent(); setTimeout(() => $('#omni').focus(), 0); }
  if (name === 'account') drawAccount();
  local.set('vault.tab', name);
}
document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));

// ---------- fichiers : état ----------
let files = [];
// Filtres en clair, traduits en requête pour le moteur de recherche (même syntaxe que le bot).
const SIZE_F = [['<10mo', '< 10 Mo'], ['10mo..100mo', '10 – 100 Mo'], ['100mo..1go', '100 Mo – 1 Go'], ['>1go', '> 1 Go']];
const DATE_F = [['date:today', "aujourd'hui"], ['after:7d', '7 jours'], ['after:30d', '30 jours'], ['after:1y', '12 mois'], ['before:1y', "+ d'un an"]];
const f = { scope: '', type: '', size: '', date: '', tags: [], ...local.get('vault.filters', {}) };
const saveFilters = () => local.set('vault.filters', f);

const sortSel = $('#sort');
sortSel.innerHTML = Object.entries(SORTS).map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
sortSel.value = SORTS[local.get('vault.sort', 'date-desc')] ? local.get('vault.sort', 'date-desc') : 'date-desc';

$('#help').innerHTML = `<p>Tu peux taper ces filtres directement dans la barre de recherche, en plus des boutons :</p>
  <dl>${HELP.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
  <p class="muted">Exemples (cliquer pour essayer) : ${['rapport type:doc after:30d sort:size-desc', 'ext:mp4|mkv size:>500mo -tag:vu', 'tag:none sort:size-desc', '/^IMG_\\d+/ date:2026']
    .map((q) => `<button class="ex link" data-q="${esc(q)}">${esc(q)}</button>`).join(' · ')}</p>`;

async function enter() {
  if (!session) return;
  show('app'); tick();
  try { await loadMe(); } catch (err) { if (session) toast(err.message); }
  setTab(local.get('vault.tab', 'home'));
  await refresh();
}

// La liste arrive chiffrée : nom/type/tags/taille de chaque fichier sont déchiffrés ici, avec la clé
// du fichier que le Worker donne seulement aux personnes autorisées (propriétaire, ou fichier publié).
let rawJson = '';
async function decryptList(raw) {
  return Promise.all(raw.map(async (r) => {
    if (r.legacy) return { ...r };
    if (r.enc === 2) return { id: r.id, created: r.created, name: `ancien-chiffré-${r.id}`, type: '', tags: [], size: r.size, stored: r.size, enc2: true, k: r.k, n: r.n, m: r.m, mine: true };
    const base = { id: r.id, created: r.created, stored: r.size, enc: true, pub: !!r.pub, mine: !!r.mine, shared: !!r.shared, o: r.o, sh: r.sh || [] };
    try {
      let c = keyCache.get(r.id);
      if (!c || c.fk !== r.fk) { c = { fk: r.fk, key: await importKey(r.fk) }; keyCache.set(r.id, c); }
      if (c.m !== r.m) { c.meta = await openMeta(c.key, r.m); c.m = r.m; }
      const m = c.meta;
      return {
        ...base, created: m.created || r.created, name: String(m.name || 'sans nom'), type: String(m.type || ''),
        tags: Array.isArray(m.tags) ? m.tags : [], size: Number(m.size) || 0, key: c.key, n: r.n, meta: m,
      };
    } catch {
      return { ...base, name: `illisible-${r.id}`, type: '', tags: [], size: r.size, broken: true };
    }
  }));
}

/** Recharge la liste ; renvoie false si rien n'a changé côté serveur. */
async function loadFiles(force = false) {
  const raw = await api('/api/files');
  const json = JSON.stringify(raw);
  if (!force && json === rawJson) return false;
  const next = await decryptList(raw);
  if (!session) return false; // déconnecté pendant le déchiffrement
  // publication en attente de confirmation par GitHub : on garde la valeur choisie (60 s max)
  for (const x of next) {
    const p = pendingPub.get(x.id);
    if (!p) continue;
    if (x.pub === p.pub || Date.now() > p.until) pendingPub.delete(x.id); else x.pub = p.pub;
  }
  rawJson = json; files = next;
  return true;
}

async function refresh() {
  try { await loadFiles(true); render(); await loadFiches(); }
  catch (err) { if (session) $('#list').innerHTML = `<p class="empty">&gt; ${esc(err.message)}</p>`; }
}

function highlight(name, words) {
  let out = esc(name);
  for (const w of words.filter((x) => x.length > 1)) {
    const re = new RegExp(`(${esc(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
    out = out.replace(re, '<mark>$1</mark>');
  }
  return out;
}

/** Requête complète : texte tapé + filtres cliqués, sauf `skip` (pour compter les résultats de chaque bouton). */
function query(skip) {
  const parts = [$('#search').value];
  if (f.type && skip !== 'type') parts.push(`type:${f.type}`);
  if (f.size && skip !== 'size') parts.push(`size:${f.size}`);
  if (f.date && skip !== 'date') parts.push(f.date);
  if (f.tags.length && skip !== 'tags') parts.push(`tag:${f.tags.join('|')}`);
  return parts.join(' ');
}
// « voir » : tout / mes fichiers / publiés
const SCOPES = [['', 'tout'], ['mine', 'mes fichiers'], ['pub', 'publiés']];
const plainFiles = () => files.filter((x) => x.type !== 'application/x-axhub-fiche');
const scoped = () => { const fl = plainFiles(); return f.scope === 'mine' ? fl.filter((x) => x.mine) : f.scope === 'pub' ? fl.filter((x) => x.pub) : fl; };
const count = (q) => runQuery(scoped(), q).results.length;

function chips(el, items, isOn, key) {
  el.innerHTML = items.map(([v, label, n]) =>
    `<button class="chip" data-f="${key}" data-v="${esc(v)}" aria-pressed="${isOn(v)}"${!n && !isOn(v) ? ' data-empty' : ''}>${esc(label)} <span>${n}</span></button>`).join('');
}

function render() {
  const pool = scoped();
  const { results, errors, words, sorted } = runQuery(pool, query(), sortSel.value);
  pvList = results;
  const pf = plainFiles();
  chips($('#f-scope'), SCOPES.map(([v, l]) => [v, l, (v === 'mine' ? pf.filter((x) => x.mine) : v === 'pub' ? pf.filter((x) => x.pub) : pf).length]), (v) => f.scope === v, 'scope');

  // boutons de filtre avec le nombre de résultats qu'ils donneraient
  const byType = {};
  for (const x of runQuery(pool, query('type')).results) { const c = categoryOf(x); byType[c] = (byType[c] || 0) + 1; }
  chips($('#f-type'), Object.entries(CATEGORIES).filter(([k]) => byType[k] || f.type === k).map(([k, c]) => [k, c.label, byType[k] || 0]), (v) => f.type === v, 'type');
  const noSize = query('size'), noDate = query('date');
  chips($('#f-size'), SIZE_F.map(([v, l]) => [v, l, count(`${noSize} size:${v}`)]), (v) => f.size === v, 'size');
  chips($('#f-date'), DATE_F.map(([v, l]) => [v, l, count(`${noDate} ${v}`)]), (v) => f.date === v, 'date');
  const tagCount = {};
  for (const x of pool) for (const t of x.tags || []) tagCount[t] = (tagCount[t] || 0) + 1;
  const tags = Object.keys(tagCount).sort((a, b) => tagCount[b] - tagCount[a] || a.localeCompare(b)).slice(0, 24);
  for (const t of f.tags) if (!tags.includes(t)) tags.push(t);
  $('#g-tags').hidden = !tags.length;
  const noTags = query('tags');
  chips($('#f-tags'), tags.map((t) => [t, `#${t}`, count(`${noTags} tag:${t}`)]), (v) => f.tags.includes(v), 'tags');

  const legacy = files.filter((x) => x.legacy || x.enc2);
  $('#legacy').hidden = !legacy.length;
  $('#legacy-pass').hidden = !files.some((x) => x.enc2);
  $('#legacy-n').textContent = `${legacy.length} fichier${legacy.length > 1 ? 's' : ''} (${formatSize(legacy.reduce((a, x) => a + x.size, 0))})`;
  const total = pf.reduce((a, x) => a + x.size, 0);
  $('#stat-count').textContent = pf.length;
  $('#stat-size').textContent = `${formatSize(total)} au total`;
  const mine = pf.filter((x) => x.mine);
  $('#kpi-mine').textContent = mine.length;
  $('#kpi-pub').textContent = `${mine.filter((x) => x.pub).length} publiés · ${pf.filter((x) => x.pub).length} visibles par tous`;
  const shownSize = results.reduce((a, x) => a + x.size, 0);
  const active = $('#search').value.trim() || f.type || f.size || f.date || f.tags.length;
  $('#reset').hidden = !active;
  $('#info').innerHTML = (errors.length ? `<span class="err">⚠ ${esc(errors.join(' · '))}</span> ` : '') +
    `<b>${results.length}</b> fichier${results.length > 1 ? 's' : ''} sur ${pool.length} · ${formatSize(shownSize)}${sorted ? ' · tri tapé dans la recherche' : ''}`;

  const [sk, sd] = sortSel.value.split('-');
  for (const b of document.querySelectorAll('.thead [data-col]')) b.dataset.dir = !sorted && b.dataset.col === sk ? sd : '';

  $('#list').innerHTML = results.length
    ? results.map((x, i) => `
      <div class="row" data-style="animation-delay:${Math.min(i, 20) * 15}ms">
        <button class="row-name" data-act="open" data-id="${x.id}" title="Aperçu de ${esc(x.name)}"><i class="cat">${CATEGORIES[categoryOf(x)].tag}</i>${x.legacy ? '<i class="warn" title="En clair sur GitHub : à convertir">⚠</i>' : x.enc2 ? '<i class="warn" title="Ancien chiffrement (phrase secrète) : à convertir">🔑</i>' : x.broken ? '<i class="warn" title="Illisible">✕</i>' : ''}${x.pub ? '<i class="pubmark" title="Publié : visible par tous les connectés">🌐</i>' : ''}${highlight(x.name, words)}</button>
        <span class="row-tags">${(x.tags || []).map((t) => `<button class="tag" data-tag="${esc(t)}">#${esc(t)}</button>`).join('')}</span>
        <span class="row-meta">${formatSize(x.size)}</span>
        <span class="row-meta date" title="${esc(new Date(x.created).toLocaleString('fr-FR'))}">${fmtDate(x.created)}</span>
        <button class="row-id" data-act="id" data-id="${x.id}" title="Copier l'ID (pour /remove dans Discord)">${x.id}</button>
        <span class="row-actions">
          <button class="icon" data-act="dl" data-id="${x.id}" title="Télécharger" aria-label="Télécharger ${esc(x.name)}">↓</button>
          ${x.legacy && me?.owner ? `<button class="icon" data-act="link" data-id="${x.id}" title="Copier un lien de partage (24 h)" aria-label="Lien de partage">⧉</button>` : ''}
          ${x.enc && !x.broken && (x.mine || me?.owner) ? `<button class="icon${x.pub ? ' on' : ''}" data-act="pub" data-id="${x.id}" title="${x.pub ? 'Publié : cliquer pour le rendre privé' : 'Privé : cliquer pour le publier (visible par tous les connectés)'}" aria-label="Publier" aria-pressed="${x.pub}">🌐</button>` : ''}
          ${x.mine || me?.owner ? `<button class="icon del" data-act="del" data-id="${x.id}" title="Supprimer" aria-label="Supprimer ${esc(x.name)}">✕</button>` : ''}
        </span>
      </div>`).join('')
    : `<p class="empty">&gt; ${pool.length ? 'aucun fichier ne correspond — essaie « tout effacer »' : f.scope === 'pub' ? 'personne n\'a encore rien publié' : 'rien ici — dépose ton premier fichier'}</p>`;
}

// ---------- fichiers : contrôles ----------
let searchT;
$('#search').addEventListener('input', () => { clearTimeout(searchT); searchT = setTimeout(render, 80); });
sortSel.addEventListener('change', () => { local.set('vault.sort', sortSel.value); render(); });
document.querySelector('.filters').addEventListener('click', (e) => {
  const b = e.target.closest('[data-f]'); if (!b) return;
  const { f: key, v } = b.dataset;
  if (key === 'tags') f.tags = f.tags.includes(v) ? f.tags.filter((t) => t !== v) : [...f.tags, v];
  else f[key] = f[key] === v ? '' : v;
  saveFilters(); render();
});
$('#reset').addEventListener('click', () => {
  $('#search').value = ''; Object.assign(f, { type: '', size: '', date: '', tags: [] }); saveFilters(); render();
});
document.querySelectorAll('.thead [data-col]').forEach((b) => b.addEventListener('click', () => {
  const col = b.dataset.col;
  const [k, d] = sortSel.value.split('-');
  const def = col === 'name' ? 'asc' : 'desc';
  sortSel.value = `${col}-${k === col ? (d === 'asc' ? 'desc' : 'asc') : def}`;
  local.set('vault.sort', sortSel.value); render();
}));
$('#help-btn').addEventListener('click', () => {
  const h = $('#help'); h.hidden = !h.hidden; $('#help-btn').setAttribute('aria-expanded', String(!h.hidden));
});
$('#help').addEventListener('click', (e) => {
  const b = e.target.closest('[data-q]'); if (!b) return;
  $('#search').value = b.dataset.q; render();
});
addEventListener('keydown', (e) => {
  if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !$('#tab-files').hidden && session) { e.preventDefault(); $('#search').focus(); }
  if (e.key === 'Escape' && document.activeElement === $('#search')) { $('#search').value = ''; render(); }
});

$('#list').addEventListener('click', async (e) => {
  const tag = e.target.closest('[data-tag]');
  if (tag) { if (!f.tags.includes(tag.dataset.tag)) f.tags = [...f.tags, tag.dataset.tag]; saveFilters(); render(); return; }
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const x = files.find((y) => String(y.id) === b.dataset.id);
  if (!x) return;
  try {
    switch (b.dataset.act) {
      case 'id':
        await navigator.clipboard.writeText(String(x.id)).then(() => toast(`ID copié`), () => prompt('ID :', x.id));
        break;
      case 'open': openPreview(x.id); break;
      case 'dl': download(x); break;
      case 'link': await copyLink(x); break;
      case 'pub': {
        const next = !x.pub;
        await api(`/api/files/${x.id}`, { method: 'PATCH', body: JSON.stringify({ pub: next }) });
        toast(next ? 'Publié : visible par tous les connectés' : 'Fichier redevenu privé');
        setPubLocal(x.id, next);
        break;
      }
      case 'del':
        if (!confirm(`Supprimer définitivement « ${x.name} » ?`)) break;
        await api(`/api/files/${x.id}`, { method: 'DELETE' });
        toast('Supprimé'); await refresh(); loadMe().catch(() => {});
        break;
    }
  } catch (err) { toast(err.message); }
});

const fileUrl = (x, inline) => `${API}/api/files/${x.id}/download?${inline ? 'inline&' : ''}t=${encodeURIComponent(session.token)}${x.akey ? `&k=${encodeURIComponent(x.akey)}` : ''}`;
function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
function download(x) {
  if (x.broken) return toast('Fichier illisible');
  if (x.enc2) return toast('Ancien fichier chiffré : convertis-le d\'abord (bandeau en haut)');
  if (x.enc) return downloadEncrypted(x).catch((err) => toast(err.message));
  const a = document.createElement('a');
  a.href = fileUrl(x, false); a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
}
async function copyLink(x) {
  if (x.enc) throw new Error('Fichier chiffré : un lien ne donnerait que des octets illisibles. Télécharge-le ici.');
  const { url } = await api(`/api/files/${x.id}/link`, { method: 'POST' });
  await navigator.clipboard.writeText(url).then(() => toast('Lien copié — valable 24 h'), () => prompt('Lien (24 h) :', url));
}

// ---------- aperçu ----------
const PREVIEW = {
  image: 'png jpg jpeg gif webp avif bmp svg ico',
  video: 'mp4 m4v webm mov mkv ogv',
  audio: 'mp3 wav flac aac ogg opus m4a',
  pdf: 'pdf',
  text: 'txt md csv tsv json jsonl ndjson xml yaml yml log ini toml sql js mjs ts jsx tsx py java c cpp h hpp cs go rs rb php html css scss sh ps1 bat lua kt swift dart r tex srt vtt',
};
const TEXT_LIMIT = 256 * 1024;
function previewKind(x) {
  const e = extOf(x.name);
  for (const [k, list] of Object.entries(PREVIEW)) if (list.split(' ').includes(e)) return k;
  return (x.type || '').startsWith('text/') ? 'text' : null;
}

const pv = $('#preview');
let pvId = null;
let pvList = []; // résultats affichés, pour ← / →

function pvMeta(x) {
  $('#pv-title').textContent = x.name;
  $('#pv-meta').innerHTML = `<span>${esc(CATEGORIES[categoryOf(x)].label)}</span><span>${formatSize(x.size)}</span>
    <span>${esc(new Date(x.created).toLocaleString('fr-FR'))}</span>
    <button class="row-id" data-pv-id="${x.id}" title="Copier l'ID">ID ${x.id}</button>
    ${(x.tags || []).map((t) => `<span class="tag">#${esc(t)}</span>`).join('')}
    ${x.pub ? '<span class="pubmark">🌐 publié</span>' : ''}
    ${x.enc && !x.broken && (x.mine || me?.owner) ? '<button class="link" data-pv-edit>renommer · tags</button>' : ''}
    ${x.legacy ? '<span class="warn">⚠ en clair sur GitHub</span>' : ''}`;
  $('#pv-link').hidden = !(x.legacy && me?.owner);
  const i = pvList.findIndex((y) => y.id === x.id);
  $('#pv-prev').disabled = i <= 0;
  $('#pv-next').disabled = i < 0 || i >= pvList.length - 1;
}

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', ogv: 'video/ogg',
  mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', m4a: 'audio/mp4', pdf: 'application/pdf' };
const ENC_PREVIEW_MAX = 300 * 1024 * 1024;
let pvUrl = null; // URL blob: d'un aperçu déchiffré, révoquée à la fermeture

async function openPreview(id) {
  const x = files.find((y) => y.id === id);
  if (!x) return;
  if (x.meta?.archive) return openArchive(x).catch((err) => toast(err.message));
  pvId = id;
  pvMeta(x);
  const body = $('#pv-body');
  if (pvUrl) { URL.revokeObjectURL(pvUrl); pvUrl = null; }
  const kind = previewKind(x);
  const fallback = (msg) => `<div class="pv-none"><p>${msg}</p><button class="btn" data-pv-dl>[ télécharger ]</button></div>`;
  let url = kind ? fileUrl(x, true) : '';
  if (x.broken || x.enc2) { body.innerHTML = fallback(x.enc2 ? 'Ancien chiffrement : convertis ce fichier (bandeau en haut).' : 'Fichier illisible.'); if (!pv.open) pv.showModal(); return; }
  if (x.enc && kind) {
    if (x.size > ENC_PREVIEW_MAX) { body.innerHTML = fallback(`Fichier chiffré de ${formatSize(x.size)} : trop lourd pour un aperçu, télécharge-le.`); if (!pv.open) pv.showModal(); return; }
    body.innerHTML = '<p class="muted blink">&gt; déchiffrement…</p>';
    if (!pv.open) pv.showModal();
    try {
      const blob = await decryptToBlob(x, kind === 'text' ? TEXT_LIMIT : Infinity, (p) => { if (pvId === id) body.innerHTML = `<p class="muted blink">&gt; déchiffrement… ${p}%</p>`; });
      if (pvId !== id) return;
      if (kind === 'text') {
        body.innerHTML = `<pre>${esc(new TextDecoder().decode(new Uint8Array(await blob.arrayBuffer()).slice(0, TEXT_LIMIT)))}</pre>${x.size > TEXT_LIMIT ? `<p class="muted">Aperçu limité aux ${formatSize(TEXT_LIMIT)} premiers — télécharge pour voir tout.</p>` : ''}`;
        return;
      }
      pvUrl = url = URL.createObjectURL(new Blob([blob], { type: MIME[extOf(x.name)] || '' }));
    } catch (err) { if (pvId === id) body.innerHTML = fallback(`Déchiffrement impossible : ${esc(err.message)}`); return; }
  }
  if (kind === 'image') body.innerHTML = `<img src="${esc(url)}" alt="${esc(x.name)}">`;
  else if (kind === 'video') body.innerHTML = `<video src="${esc(url)}" controls autoplay playsinline preload="metadata"></video>`;
  else if (kind === 'audio') body.innerHTML = `<audio src="${esc(url)}" controls autoplay></audio>`;
  else if (kind === 'pdf') body.innerHTML = `<iframe src="${esc(url)}" title="${esc(x.name)}"></iframe>`;
  else if (kind === 'text') {
    body.innerHTML = '<p class="muted blink">&gt; chargement…</p>';
    try {
      const res = await fetch(url).catch(() => { throw new Error(NET_ERR); });
      if (!res.ok) throw new Error(`Erreur ${res.status}`);
      const reader = res.body.getReader();
      const chunks = []; let n = 0;
      while (n < TEXT_LIMIT) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); n += value.length; }
      reader.cancel().catch(() => {});
      const text = new TextDecoder().decode(new Uint8Array(await new Blob(chunks).arrayBuffer()).slice(0, TEXT_LIMIT));
      if (pvId !== id) return;
      body.innerHTML = `<pre>${esc(text)}</pre>${x.size > TEXT_LIMIT ? `<p class="muted">Aperçu limité aux ${formatSize(TEXT_LIMIT)} premiers — télécharge pour voir tout.</p>` : ''}`;
    } catch (err) { if (pvId === id) body.innerHTML = fallback(`Aperçu impossible : ${esc(err.message)}`); }
  } else body.innerHTML = fallback('Pas d\'aperçu pour ce type de fichier.');
  // vidéo/audio dans un format que le navigateur ne lit pas (ex : certains .mkv)
  body.querySelector('video, audio')?.addEventListener('error', () => { if (pvId === id) body.innerHTML = fallback('Ton navigateur ne sait pas lire ce format.'); });
  if (!pv.open) pv.showModal();
}

function closePreview() { pvId = null; $('#pv-body').innerHTML = ''; if (pvUrl) { URL.revokeObjectURL(pvUrl); pvUrl = null; } if (pv.open) pv.close(); }
const step = (d) => { const i = pvList.findIndex((y) => y.id === pvId); const n = pvList[i + d]; if (n) openPreview(n.id); };

$('#pv-close').addEventListener('click', closePreview);
// Échap : coupe vidéo/audio. Ignoré si l'aperçu a été rouvert entre-temps (l'événement arrive en différé).
pv.addEventListener('close', () => { if (!pv.open) { pvId = null; $('#pv-body').innerHTML = ''; if (pvUrl) { URL.revokeObjectURL(pvUrl); pvUrl = null; } } });
pv.addEventListener('click', (e) => { if (e.target === pv) closePreview(); }); // clic sur le fond
$('#pv-prev').addEventListener('click', () => step(-1));
$('#pv-next').addEventListener('click', () => step(1));
pv.addEventListener('keydown', (e) => {
  if (/INPUT|TEXTAREA|VIDEO|AUDIO/.test(e.target.tagName)) return;
  if (e.key === 'ArrowLeft') step(-1);
  if (e.key === 'ArrowRight') step(1);
});
$('#pv-dl').addEventListener('click', () => { const x = files.find((y) => y.id === pvId); if (x) download(x); });
$('#pv-link').addEventListener('click', () => { const x = files.find((y) => y.id === pvId); if (x) copyLink(x).catch((err) => toast(err.message)); });
pv.addEventListener('click', (e) => {
  if (e.target.closest('[data-pv-dl]')) $('#pv-dl').click();
  if (e.target.closest('[data-pv-edit]')) editMeta(files.find((y) => y.id === pvId));
  if (e.target.closest('[data-pv-migrate]')) { const x = files.find((y) => y.id === pvId); if (x) { closePreview(); migrate([x]); } }
  const idb = e.target.closest('[data-pv-id]');
  if (idb) navigator.clipboard.writeText(idb.dataset.pvId).then(() => toast('ID copié'), () => {});
});

// ---------- mise à jour en direct ----------
// Le site relit la liste toutes les 5 s (onglet visible) : un /remove, /renommer ou /tags du bot apparaît tout seul.
const POLL_MS = 5000;
async function poll() {
  if (!session || !me || document.hidden || $('#app').hidden) return;
  try {
    const before = new Map(files.map((y) => [y.id, y]));
    const changedList = await loadFiles();
    $('#live').classList.remove('off');
    if (!changedList) return;
    const after = new Map(files.map((y) => [y.id, y]));
    const sig = (y) => JSON.stringify([y.name, y.tags, y.size]);
    const added = files.filter((y) => !before.has(y.id)).length;
    const removed = [...before.keys()].filter((id) => !after.has(id)).length;
    const changed = files.filter((y) => before.has(y.id) && sig(before.get(y.id)) !== sig(y)).length;
    render(); loadFiches();
    const msg = [added && `${added} ajouté${added > 1 ? 's' : ''}`, removed && `${removed} supprimé${removed > 1 ? 's' : ''}`, changed && `${changed} modifié${changed > 1 ? 's' : ''}`].filter(Boolean).join(' · ');
    if (msg) toast(`Mis à jour : ${msg}`);
    const r = $('#live').getBoundingClientRect(); pulse(r.left + r.width / 2, r.top + r.height / 2);
    if (pvId !== null) {
      const x = after.get(pvId);
      if (!x) { closePreview(); toast('Ce fichier vient d\'être supprimé'); } else pvMeta(x);
    }
  } catch { $('#live').classList.add('off'); }
}
setInterval(poll, POLL_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });

// ---------- upload (toujours chiffré) ----------
const drop = $('#drop');
const input = $('#file-input');
$('#upload-tags').value = local.get('vault.uploadTags', '');
$('#upload-tags').addEventListener('change', (e) => local.set('vault.uploadTags', e.target.value));
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
input.addEventListener('change', () => { enqueue([...input.files]); input.value = ''; });
['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, () => drop.classList.remove('over')));
drop.addEventListener('drop', (e) => { e.preventDefault(); enqueue([...e.dataTransfer.files]); });
addEventListener('beforeunload', (e) => { if (active) e.preventDefault(); });

let active = 0;
const queue = [];

function jobEl(name, icon = '🔒') {
  const el = document.createElement('div');
  el.className = 'job';
  el.innerHTML = `<div class="job-top"><span class="job-name"><i class="lock">${icon}</i>${esc(name)}</span><span class="job-pct">en attente</span></div><div class="job-bar"><i></i></div>`;
  $('#queue').appendChild(el);
  return el;
}
function jobFail(el, msg) {
  el.classList.add('err'); el.querySelector('.job-pct').textContent = msg; el.title = 'Cliquer pour fermer';
  el.addEventListener('click', () => el.remove(), { once: true });
}

function enqueue(list) {
  if (!me) return;
  const tags = cleanTags($('#upload-tags').value);
  for (const file of list) queue.push({ file, el: jobEl(file.name), tags });
  pump();
}

function pump() {
  while (active < 2 && queue.length) {
    const job = queue.shift();
    active++;
    rain.floor = 0.9; // la pluie accélère tant qu'un envoi est en cours
    upload(job).catch((err) => jobFail(job.el, err.message)).finally(() => { active--; if (!active) rain.floor = 0; pump(); });
  }
}

/**
 * Chiffre et envoie un fichier. Le Worker donne la clé du fichier (dérivée de sa clé secrète) ;
 * GitHub ne reçoit que des métadonnées chiffrées (m) et des morceaux chiffrés.
 */
async function upload({ file, el, tags, extra = {}, name = file.name }) {
  const pct = el.querySelector('.job-pct');
  const bar = el.querySelector('.job-bar i');
  let id;
  try {
    const total = storedSize(file.size);
    const set = (done) => { const p = Math.floor((done / total) * 100); pct.textContent = `${p}% · ${formatSize(done)} / ${formatSize(total)}`; bar.style.width = `${p}%`; };
    const meta = await api('/api/files', { method: 'POST', body: JSON.stringify({ v: 3, size: total }) });
    id = meta.id;
    const key = await importKey(meta.fk), n = meta.n;
    for (let i = 0; i < meta.parts; i++) {
      const base = i * meta.chunkSize, end = Math.min(base + meta.chunkSize, total);
      pct.textContent = `chiffrement ${i + 1}/${meta.parts}…`;
      const blob = await encryptRange(file, key, n, base, end);
      for (let attempt = 1; ; attempt++) {
        try { await putPart(id, i, blob, (x) => set(base + x)); break; }
        catch (err) { if (attempt >= 3 || !session) throw err; await new Promise((r) => setTimeout(r, 1500 * attempt)); }
      }
    }
    pct.textContent = 'finalisation…';
    const m = await sealMeta(key, { name, type: file.type || '', tags, size: file.size, ...extra });
    await api(`/api/files/${id}/complete`, { method: 'POST', body: JSON.stringify({ m }) });
    bar.style.width = '100%'; pct.textContent = 'chiffré et stocké ✓';
    const r = drop.getBoundingClientRect();
    pulse(r.left + r.width / 2, r.top + r.height / 2); kick(1.5);
    setTimeout(() => el.remove(), 2500);
    refresh(); loadMe().catch(() => {});
    return id;
  } catch (err) {
    if (id && session) api(`/api/files/${id}`, { method: 'DELETE' }).catch(() => {});
    throw err;
  }
}

function putPart(id, i, blob, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `${API}/api/files/${id}/parts/${i}`);
    xhr.setRequestHeader('Authorization', `Bearer ${session.token}`);
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      if (xhr.status === 401) { logout('Session terminée (pass expiré ou supprimé, ou délai dépassé) — reconnecte-toi.'); return reject(new Error('Session expirée')); }
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let msg = `Erreur ${xhr.status}`; try { msg = JSON.parse(xhr.responseText).error || msg; } catch {}
      reject(new Error(msg));
    };
    xhr.onerror = () => reject(new Error('Réseau coupé (ou serveur injoignable)'));
    xhr.send(blob);
  });
}

// ---------- déchiffrement ----------
async function fetchStored(x) {
  const res = await fetch(fileUrl(x, false)).catch(() => { throw new Error(NET_ERR); });
  if (res.status === 401) { logout('Session terminée (pass expiré ou supprimé, ou délai dépassé) — reconnecte-toi.'); throw new Error('Session expirée'); }
  if (!res.ok) throw new Error(`Erreur ${res.status}`);
  return res;
}

/** Déchiffre x (ou ses `limit` premiers octets) dans un Blob. */
async function decryptToBlob(x, limit = Infinity, onPct = () => {}) {
  const res = await fetchStored(x);
  const out = []; let n = 0;
  const STOP = {};
  try {
    await decryptStream(res.body, x.key, x.n, x.size, (b) => { out.push(b); n += b.length; if (n >= limit) throw STOP; },
      (read) => onPct(Math.floor((read / x.stored) * 100)));
  } catch (e) { if (e !== STOP) throw e; }
  return new Blob(out);
}

/** Téléchargement : déchiffré à la volée, écrit directement sur le disque si le navigateur le permet. */
async function downloadEncrypted(x) {
  let writable = null;
  // gros fichier + Chrome/Edge : écriture en flux, sans tout garder en mémoire
  if (window.showSaveFilePicker && x.size > 200 * 1024 * 1024) {
    const h = await showSaveFilePicker({ suggestedName: x.name }).catch(() => null);
    if (!h) return;
    writable = await h.createWritable();
  }
  const el = jobEl(x.name, '🔓');
  const pct = el.querySelector('.job-pct'), bar = el.querySelector('.job-bar i');
  try {
    const res = await fetchStored(x);
    const out = [];
    await decryptStream(res.body, x.key, x.n, x.size, (b) => (writable ? writable.write(b) : out.push(b)), (read) => {
      const p = Math.floor((read / x.stored) * 100);
      pct.textContent = `déchiffrement ${p}% · ${formatSize(read)} / ${formatSize(x.stored)}`; bar.style.width = `${p}%`;
    });
    if (writable) await writable.close(); else saveBlob(new Blob(out, { type: x.type || 'application/octet-stream' }), x.name);
    pct.textContent = 'déchiffré ✓'; bar.style.width = '100%';
    setTimeout(() => el.remove(), 2500);
  } catch (err) {
    if (writable) await writable.abort().catch(() => {});
    jobFail(el, err.message);
  }
}

// ---------- renommer / tags (rechiffrés dans le navigateur) ----------
function editMeta(x) {
  if (!x?.enc || x.broken) return;
  const box = $('#pv-meta');
  box.innerHTML = `<form class="pv-edit">
      <input name="name" value="${esc(x.name)}" aria-label="Nom" spellcheck="false" maxlength="255" required>
      <input name="tags" value="${esc(x.tags.join(', '))}" aria-label="Tags" placeholder="tags, séparés par des virgules" spellcheck="false">
      <button class="btn small primary">enregistrer</button>
      <button type="button" class="btn small" data-cancel>annuler</button>
    </form>`;
  const form = box.querySelector('form');
  form.name.focus(); form.name.select();
  form.querySelector('[data-cancel]').addEventListener('click', () => pvMeta(x));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = form.name.value.trim().slice(0, 255);
    if (!name) return;
    const btn = form.querySelector('.primary'); btn.disabled = true;
    try {
      const meta = { ...x.meta, name, tags: cleanTags(form.tags.value) };
      await api(`/api/files/${x.id}`, { method: 'PATCH', body: JSON.stringify({ m: await sealMeta(x.key, meta) }) });
      await loadFiles(true); render();
      const nx = files.find((y) => y.id === x.id);
      if (nx && pvId === x.id) { pvMeta(nx); $('#pv-title').textContent = nx.name; }
      toast('Enregistré (chiffré)');
    } catch (err) { toast(err.message); btn.disabled = false; }
  });
}

// ---------- conversion des anciens fichiers (owners) ----------
// En clair, ou chiffrés avec l'ancienne phrase secrète : on récupère l'original, on le renvoie avec le
// nouveau chiffrement (même nom, tags et date), puis on supprime l'original.
let migrating = false;

async function readAll(res, total, onPct) {
  const reader = res.body.getReader();
  const chunks = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); n += value.length; onPct(Math.floor((n / total) * 100));
  }
  return { chunks, n };
}

async function migrate(list) {
  if (migrating || !list.length) return;
  let oldKey = null;
  if (list.some((x) => x.enc2)) {
    const pass = $('#legacy-pass').value;
    if (!pass) { toast('Entre ton ancienne phrase secrète pour convertir les fichiers 🔑'); $('#legacy-pass').focus(); return; }
    const { cfg } = await api('/api/vault');
    const keys = cfg && (await unlockVault(pass, cfg));
    if (!keys) { toast('Ancienne phrase secrète incorrecte'); return; }
    oldKey = keys.key;
  }
  if (!confirm(`Convertir ${list.length} fichier${list.length > 1 ? 's' : ''} ? Chaque original sera supprimé de GitHub une fois sa nouvelle copie enregistrée.`)) return;
  migrating = true; active++; rain.floor = 0.9;
  let ok = 0;
  try {
    for (const x of list) {
      if (!session) break;
      const el = jobEl(x.name, '⚠→🔒');
      const pct = el.querySelector('.job-pct'), bar = el.querySelector('.job-bar i');
      const prog = (p) => { pct.textContent = `récupération ${p}%`; bar.style.width = `${p}%`; };
      try {
        let file;
        if (x.enc2) {
          const key = await openFileKey(oldKey, x.k);
          const meta = await openMeta(key, x.m);
          el.querySelector('.job-name').lastChild.textContent = meta.name;
          const res = await fetchStored(x);
          const out = [];
          await decryptStream(res.body, key, x.n, meta.size, (b) => out.push(b), (read) => prog(Math.floor((read / x.stored) * 100)));
          file = new File(out, meta.name, { type: meta.type || '' });
          await upload({ file, el, tags: meta.tags || [], extra: { created: meta.created || x.created } });
        } else {
          const res = await fetchStored(x);
          const { chunks, n } = await readAll(res, x.size, prog);
          if (n !== x.size) throw new Error('Téléchargement incomplet');
          file = new File(chunks, x.name, { type: x.type || '' });
          await upload({ file, el, tags: x.tags || [], extra: { created: x.created } });
        }
        await api(`/api/files/${x.id}`, { method: 'DELETE' });
        ok++;
      } catch (err) { jobFail(el, `${err.message} — l'original est conservé`); }
    }
  } finally {
    migrating = false; active--; if (!active) rain.floor = 0;
    $('#legacy-pass').value = '';
    await refresh();
    toast(`${ok}/${list.length} fichier${list.length > 1 ? 's' : ''} converti${ok > 1 ? 's' : ''}`);
  }
}
$('#legacy-go').addEventListener('click', () => migrate(files.filter((x) => x.legacy || x.enc2)));

// ---------- OSINT ----------
let osintReady = false;
function drawOsintUsage() {
  const el = $('#osint-usage');
  if (!el || !me) return;
  $('#kpi-osint').textContent = me.osint.limit == null ? `${me.osint.used}` : `${me.osint.used} / ${me.osint.limit}`;
  $('#kpi-osint-s').textContent = me.osint.limit == null ? "aujourd'hui · illimité" : "aujourd'hui";
  el.textContent = me.osint.limit == null ? `recherches illimitées · niveau ${me.label}` : `${me.osint.used} / ${me.osint.limit} recherches aujourd'hui · niveau ${me.label}`;
  el.classList.toggle('err', me.osint.limit != null && me.osint.used >= me.osint.limit);
}
let osintTier = null;
// Ce que les outils peuvent demander au Worker (en-têtes HTTP, CVE…)
const toolCtx = { net: (path) => api(path) };
let toolCat = local.get('vault.toolcat', '');
function drawToolFilter() {
  const q = norm($('#tool-q').value.trim());
  const counts = Object.fromEntries(TOOL_CATS.map(([k]) => [k, TOOLS.filter((t) => t.cat === k).length]));
  $('#tool-cats').innerHTML = [['', 'Tout', TOOLS.length], ...TOOL_CATS.map(([k, l]) => [k, l, counts[k]])]
    .map(([k, l, n]) => `<button role="tab" data-tcat="${k}" aria-selected="${toolCat === k}">${esc(l)} <span>${n}</span></button>`).join('');
  let shown = 0;
  for (const f of document.querySelectorAll('#tools .tool')) {
    const t = TOOLS.find((x) => x.id === f.dataset.tool);
    const ok = (!toolCat || t.cat === toolCat) && (!q || norm(`${t.title} ${t.desc} ${t.id}`).includes(q));
    f.hidden = !ok; if (ok) shown++;
  }
  $('#tools-empty').hidden = shown > 0;
}
function initOsint() {
  // les outils sont redessinés si le niveau a changé (autre compte connecté)
  if (osintTier === (me?.tier ?? '')) return;
  osintTier = me?.tier ?? '';
  const first = !osintReady;
  osintReady = true;

  // Selon le niveau du pass : les premiers outils seulement (Basique), ou tous.
  const allowed = (i) => me?.tools == null || i < me.tools;
  const CAT_ICO = {
    reseau: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 2.5 14.4 0 17M12 3.5c-2.5 2.6-2.5 14.4 0 17"/></svg>',
    cyber: '<svg viewBox="0 0 24 24"><path d="M12 3l7 3v5c0 4.6-3 8.4-7 10-4-1.6-7-5.4-7-10V6z"/><path d="M9 12l2 2 4-4"/></svg>',
    osint: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg>',
    util: '<svg viewBox="0 0 24 24"><path d="M14.5 6.5l3 3M4 20l3.5-.8L19 7.7a2.1 2.1 0 0 0-3-3L4.8 16.2z"/></svg>',
  };
  const catLabel = Object.fromEntries(TOOL_CATS);
  $('#tool-count').textContent = `· ${TOOLS.length} outils`;
  $('#tools').innerHTML = TOOLS.map((t, i) => `
    <form class="tool${allowed(i) ? '' : ' locked'}" data-tool="${t.id}" data-cat="${t.cat}">
      <div class="tool-top"><span class="tool-ico">${CAT_ICO[t.cat] || ''}</span><span class="tool-cat">${esc(catLabel[t.cat] || '')}</span>${t.local ? '<span class="tool-local" title="Tourne dans ton navigateur : rien n\'est envoyé, et ne compte pas dans tes recherches">local</span>' : ''}${allowed(i) ? '' : '<span class="lockpill">🔒 Pro</span>'}</div>
      <h3>${esc(t.title)}</h3>
      <p class="muted">${esc(t.desc)}</p>
      <div class="tool-inputs">${t.inputs.map((inp) => {
        if (inp.type === 'select') return `<select name="${inp.name}">${inp.options.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select>`;
        if (inp.type === 'textarea') return `<textarea name="${inp.name}" rows="3" placeholder="${esc(inp.placeholder)}" spellcheck="false"></textarea>`;
        if (inp.type === 'file') return `<input type="file" name="${inp.name}" ${inp.accept ? `accept="${inp.accept}"` : ''}>`;
        return `<input name="${inp.name}" placeholder="${esc(inp.placeholder)}" spellcheck="false" autocomplete="off">`;
      }).join('')}</div>
      <button class="btn small primary"${allowed(i) ? '' : ' disabled title="Réservé aux niveaux Pro et Ultime : /acheter sur le bot"'}>Lancer</button>
      <div class="out" aria-live="polite"></div>
    </form>`).join('');

  drawToolFilter();
  if (!first) return;
  $('#tool-cats').addEventListener('click', (e) => { const b = e.target.closest('[data-tcat]'); if (!b) return; toolCat = b.dataset.tcat; local.set('vault.toolcat', toolCat); drawToolFilter(); });
  $('#tool-q').addEventListener('input', () => drawToolFilter());
  $('#tools').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const tool = TOOLS.find((t) => t.id === form.dataset.tool);
    const out = form.querySelector('.out');
    const vals = {};
    for (const inp of tool.inputs) {
      const el = form.elements[inp.name];
      vals[inp.name] = inp.type === 'file' ? el.files[0] : el.value.trim();
    }
    if (tool.inputs.length === 1 && !vals[tool.inputs[0].name]) return;
    if (form.classList.contains('locked')) return;
    out.innerHTML = '<p class="muted blink">&gt; requête en cours…</p>';
    try {
      // chaque recherche est comptée par le serveur (limite par jour selon le niveau), sauf les outils locaux
      if (!tool.local) { const u = await api('/api/usage/osint', { method: 'POST' }); if (me) { me.osint.used = u.used; drawOsintUsage(); } }
      out.innerHTML = await tool.run(vals, toolCtx);
    }
    catch (err) { out.innerHTML = `<p class="err">&gt; ${esc(err.message)}</p>`; }
  });

  const total = DIRECTORY.reduce((a, [, l]) => a + l.length, 0);
  $('#dir-count').textContent = `(${total} outils)`;
  const renderDir = () => {
    const q = $('#dir-search').value.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const match = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').includes(q);
    $('#directory').innerHTML = DIRECTORY.map(([cat, list]) => {
      const items = list.filter(([n, u, d]) => !q || match(`${cat} ${n} ${d} ${u}`));
      if (!items.length) return '';
      return `<section class="dir-cat"><h3>${esc(cat)} <span>${items.length}</span></h3><ul>${items.map(([n, u, d]) => `
        <li><a href="${esc(u)}" target="_blank" rel="noopener noreferrer"><b>${esc(n)}</b><span>${esc(d)}</span><i>${esc(new URL(u).host.replace(/^www\./, ''))}</i></a></li>`).join('')}</ul></section>`;
    }).join('') || '<p class="empty">&gt; aucun outil</p>';
  };
  $('#dir-search').addEventListener('input', renderDir);
  renderDir();
}

// ---------- fiches ----------
// Une fiche = un petit fichier JSON chiffré comme les autres (type FICHE_MIME), donc privée par défaut,
// publiable, comptée dans l'espace. Modifier = envoyer la nouvelle version puis supprimer l'ancienne ;
// les liens pointent vers l'uid de la fiche, qui ne change jamais.
const FICHE_MIME = 'application/x-axhub-fiche';
const FTYPES = {
  personne: { label: 'Personne', color: '#ff3048', glyph: '●', fields: ['Nom complet', 'Alias / pseudos', 'Emails', 'Téléphones', 'Ville', 'Pays', 'Profession', 'Employeur'],
    extra: ['Site web', 'Langues', 'Formation', 'Centres d\'intérêt', 'Véhicule', 'Description physique', 'Adresse IP connue', 'Proches'] },
  organisation: { label: 'Organisation', color: '#ff8a3d', glyph: '■', fields: ['Raison sociale', 'Forme juridique', 'SIREN / n° légal', 'Site web', 'Adresse', 'Secteur', 'Dirigeants'],
    extra: ['Date de création', 'Effectif', 'Chiffre d\'affaires', 'Maison mère', 'Filiales', 'Emails', 'Téléphones'] },
  pseudo: { label: 'Pseudo', color: '#b46bff', glyph: '@', fields: ['Plateformes', 'Première apparition', 'Dernière activité', 'Langue'],
    extra: ['Avatar / photo', 'Bio', 'Email associé', 'Fuseau horaire', 'Style d\'écriture'] },
  email: { label: 'Email', color: '#3bb8ff', glyph: '✉', fields: ['Domaine', 'Fournisseur', 'Fuites connues', 'Comptes liés'],
    extra: ['Gravatar', 'Première apparition', 'Propriétaire supposé', 'Validité'] },
  telephone: { label: 'Téléphone', color: '#3bff8a', glyph: '☎', fields: ['Opérateur', 'Pays', 'Type (mobile / fixe)', 'Comptes liés'],
    extra: ['Messageries (WhatsApp, Telegram…)', 'Propriétaire supposé', 'Annuaire'] },
  domaine: { label: 'Domaine / site', color: '#ffd23b', glyph: '◇', fields: ['Registrar', 'Création', 'Expiration', 'Hébergeur / IP', 'Serveurs DNS', 'Sous-domaines'],
    extra: ['Technologies', 'Certificat TLS', 'Emails trouvés', 'Propriétaire', 'Analytics / trackers'] },
  lieu: { label: 'Lieu', color: '#2ee6c8', glyph: '⌖', fields: ['Adresse', 'Ville', 'Pays', 'Coordonnées'],
    extra: ['Type de lieu', 'Horaires', 'Propriétaire', 'Photos / Street View'] },
  autre: { label: 'Autre', color: '#a98b90', glyph: '◆', fields: [], extra: ['Description', 'Date', 'Lieu', 'Référence'] },
};
const FSTATUS = [['en-cours', 'En cours'], ['a-verifier', 'À vérifier'], ['confirmee', 'Confirmée'], ['close', 'Close']];
/** Complète une fiche ancienne avec les nouvelles rubriques. */
function normFiche(d) {
  d.fields ||= []; d.tags ||= []; d.sources ||= []; d.links ||= [];
  d.accounts ||= []; d.events ||= []; d.files ||= []; d.status ||= 'en-cours'; d.relatives ||= [];
  return d;
}
let fiches = [];          // fiches lisibles : { rid, uid, mine, pub, data }
const ficheCache = new Map(); // rid → data
let fcur = null;          // fiche ouverte (copie de travail)
let fdirty = false;
let fview = 'list';
const fid = () => [...crypto.getRandomValues(new Uint8Array(9))].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 14);
const ftype = (t) => FTYPES[t] || FTYPES.autre;
const isFiche = (x) => x.type === FICHE_MIME;

async function loadFiches() {
  const list = files.filter((x) => isFiche(x) && !x.broken);
  const out = await Promise.all(list.map(async (x) => {
    let data = ficheCache.get(x.id);
    if (!data) {
      try {
        data = JSON.parse(new TextDecoder().decode(await (await decryptToBlob(x)).arrayBuffer()));
        ficheCache.set(x.id, data);
      } catch (err) {
        // illisible (réseau, serveur…) : on l'affiche avec la raison plutôt que de la faire disparaître
        return { rid: x.id, uid: `illisible-${x.id}`, mine: false, own: false, pub: !!x.pub, created: x.created, broken: String(err.message || err),
          data: normFiche({ v: 1, uid: `illisible-${x.id}`, type: 'autre', title: x.meta?.name?.replace(/\.fiche$/, '') || `Fiche ${x.id}`, subtitle: '', fields: [], notes: '', updated: 0 }) };
      }
    }
    return { rid: x.id, uid: data.uid, mine: x.mine || x.shared || !!me?.owner, own: x.mine, shared: x.shared, o: x.o, sh: x.sh || [], pub: !!x.pub, created: x.created, data };
  }));
  // une seule version par uid (la plus récente) si une sauvegarde a été interrompue
  const byUid = new Map();
  for (const f of out.filter(Boolean)) { const o = byUid.get(f.uid); if (!o || (f.data.updated || 0) > (o.data.updated || 0)) byUid.set(f.uid, f); }
  fiches = [...byUid.values()].sort((a, b) => (b.data.updated || 0) - (a.data.updated || 0));
  for (const id of ficheCache.keys()) if (!files.some((x) => x.id === id)) ficheCache.delete(id);
  drawFicheList(); drawRecent();
  if (!$('#tab-data').hidden && dview === 'stats') drawStats();
  if (fview === 'map' && !$('#tab-fiches').hidden) drawMap();
  $('#mod-fiches').textContent = `${fiches.length} fiche${fiches.length > 1 ? 's' : ''} · carte des liens`;
}

const ficheText = (d) => norm([d.title, d.subtitle, ftype(d.type).label, ...(d.fields || []).flatMap((f) => [f.k, f.v]), ...(d.tags || []), d.notes, ...(d.sources || []), ...(d.accounts || []).flatMap((a) => [a.p, a.u]), ...(d.events || []).map((e) => e.t), ...(d.relatives || []).flatMap((r) => [r.role, r.name, r.note])].join(' '));

function drawFicheList() {
  const q = norm($('#fiche-q').value.trim()), t = $('#fiche-type-f').value;
  const list = fiches.filter((f) => (!t || f.data.type === t) && (!q || q.split(/\s+/).every((w) => ficheText(f.data).includes(w))));
  $('#fiche-list').innerHTML = list.length ? list.map((f) => {
    const ty = ftype(f.data.type);
    const sub = f.data.subtitle || (f.data.fields || []).find((x) => x.v)?.v || '';
    return `<button class="fiche-item${fcur?.uid === f.uid ? ' on' : ''}" data-fiche="${esc(f.uid)}">
      <span class="fi-ava" data-style="--c:${ty.color}">${f.data.photo ? `<img src="${esc(f.data.photo)}" alt="">` : esc(initials(f.data))}</span>
      <span class="fi-txt"><b>${f.broken ? '⚠ ' : ''}${esc(f.data.title || 'Sans titre')}</b><span>${f.broken ? `illisible pour l'instant : ${esc(f.broken)}` : `${esc(ty.label)}${sub ? ` · ${esc(sub)}` : ''}`}</span></span>
      <span class="fi-meta">${f.pub ? '🌐' : ''}${(f.data.links || []).length ? `<i>${(f.data.links || []).length}↔</i>` : ''}</span>
    </button>`;
  }).join('') : `<p class="empty">${fiches.length ? 'Aucune fiche ne correspond.' : 'Aucune fiche pour l\'instant. Crée la première avec « + Nouvelle fiche ».'}</p>`;
}
const initials = (d) => (d.title || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';

function newFiche(seed = {}) {
  const type = seed.type || 'personne';
  return {
    v: 1, uid: fid(), type, title: seed.title || '', subtitle: '',
    fields: [...ftype(type).fields.map((k) => ({ k, v: '' })), ...(seed.fields || [])].filter((f, i, a) => !(f.v === '' && a.some((g) => g.k === f.k && g.v))),
    tags: [], notes: '', sources: [], links: [], accounts: [], events: [], files: [], status: 'en-cours', photo: '',
    created: Date.now(), updated: Date.now(),
  };
}

function openFiche(uid, data = null) {
  const bf = !data && fiches.find((x) => x.uid === uid && x.broken);
  if (bf) { toast(`Fiche illisible pour l'instant (${bf.broken}). Recharge la page dans un moment.`); return; }
  if (fdirty && !confirm('Des modifications ne sont pas enregistrées. Les abandonner ?')) return;
  const f = data ? null : fiches.find((x) => x.uid === uid);
  fcur = data ? structuredClone(data) : f ? structuredClone(f.data) : null;
  if (fcur) normFiche(fcur);
  fdirty = false;
  if (fview === 'map') setFView('list');
  drawFicheEditor(); drawFicheList();
}

let fbrain = local.get('vault.brain', true), brainInst = null;
function drawFicheEditor() {
  const box = $('#fiche-edit');
  brainInst?.destroy(); brainInst = null;
  if (!fcur) {
    box.innerHTML = `<div class="fe-empty"><span>◆</span><h3>Choisis une fiche</h3><p class="muted">ou crée-en une nouvelle. Une fiche rassemble tout ce que tu sais sur une personne, une organisation, un pseudo, un domaine… et ses liens avec les autres fiches.</p><button class="btn small primary" data-fe="new">+ Nouvelle fiche</button></div>`;
    return;
  }
  normFiche(fcur);
  const meta = fiches.find((x) => x.uid === fcur.uid);
  const ro = meta && !meta.mine; // fiche publiée par quelqu'un d'autre : lecture seule
  const ty = ftype(fcur.type);
  const dis = ro ? 'disabled' : '';
  const others = fiches.filter((x) => x.uid !== fcur.uid);
  const myFiles = files.filter((x) => x.mine && !isFiche(x) && !x.broken);
  const card = (title, inner, extra = '') => `<section class="fe-card${extra}"><h4>${title}</h4>${inner}</section>`;
  const filled = fcur.fields.filter((f) => f.v.trim()).length;
  box.innerHTML = `
    <div class="fe-head">
      <label class="fe-photo${ro ? ' ro' : ''}" title="${ro ? '' : 'Changer la photo'}" data-style="--c:${ty.color}">
        ${fcur.photo ? `<img src="${esc(fcur.photo)}" alt="">` : `<span>${esc(initials(fcur))}</span>`}
        ${ro ? '' : '<input type="file" accept="image/*" data-photo hidden><i>photo</i>'}
      </label>
      <div class="fe-titles">
        <input class="fe-title" data-k="title" value="${esc(fcur.title)}" placeholder="Nom de la fiche" ${dis} aria-label="Titre">
        <input class="fe-sub" data-k="subtitle" value="${esc(fcur.subtitle || '')}" placeholder="résumé en une ligne (rôle, alias, contexte…)" ${dis} aria-label="Sous-titre">
        <div class="fe-status" role="radiogroup" aria-label="Statut">${FSTATUS.map(([k, l]) => `<button role="radio" aria-checked="${fcur.status === k}" data-status="${k}" ${dis}>${l}</button>`).join('')}</div>
      </div>
      <div class="fe-actions">
        ${ro ? '<span class="fe-ro">lecture seule · publiée par un autre membre</span>' : `
        <button class="btn small primary" data-fe="save" ${fdirty ? '' : 'disabled'}>Enregistrer</button>
        ${meta ? `<button class="btn small" data-fe="pub" title="${meta.pub ? 'Rendre privée' : 'Publier : visible par tous les connectés'}">${meta.pub ? '🌐 publiée' : '🔒 privée'}</button>` : ''}`}
        <button class="btn small${fbrain ? ' on' : ''}" data-fe="brain" aria-pressed="${fbrain}" title="Vue cerveau : la fiche en graphe interactif">◉ Cerveau</button>
        <button class="btn small" data-fe="search" title="Lancer la recherche centrale sur cette fiche">⌕ Rechercher</button>
        <button class="btn small" data-fe="export" title="Exporter (Markdown)">⇩</button>
        <button class="btn small" data-fe="pdf" title="Rapport PDF (impression)">PDF</button>
        ${!ro && meta ? '<button class="btn small danger" data-fe="del" title="Supprimer la fiche">✕</button>' : ''}
      </div>
    </div>
    <div class="fe-types" role="radiogroup" aria-label="Type">${Object.entries(FTYPES).map(([k, t]) => `<button role="radio" aria-checked="${fcur.type === k}" data-ftype="${k}" data-style="--c:${t.color}" ${dis}>${t.glyph} ${t.label}</button>`).join('')}</div>
    ${fbrain ? '<div class="brain" id="fe-brain"></div>' : ''}
    <div class="fe-grid">
      ${card(`Informations <span class="muted">${filled} renseigné${filled > 1 ? 's' : ''} · ✓ = confirmé, ? = à vérifier</span>`, `
        ${fcur.fields.map((f, i) => `<div class="fe-row fe-frow"><input data-fk="${i}" value="${esc(f.k)}" placeholder="champ" ${dis} aria-label="Nom du champ"><input data-fv="${i}" value="${esc(f.v)}" placeholder="—" ${dis} aria-label="${esc(f.k || 'valeur')}"><button class="conf c-${f.c || 'none'}" data-fconf="${i}" ${dis} title="${f.c === 'ok' ? 'confirmé' : f.c === 'doute' ? 'à vérifier' : 'fiabilité non indiquée'} (cliquer pour changer)">${f.c === 'ok' ? '✓' : f.c === 'doute' ? '?' : '·'}</button>${ro ? '' : `<button class="icon" data-fdel="${i}" aria-label="Retirer ce champ">×</button>`}</div>`).join('')}
        ${ro ? '' : `<div class="fe-addrow"><button class="link" data-fe="addfield">+ ajouter un champ</button>${ftype(fcur.type).extra.filter((k) => !fcur.fields.some((f) => f.k === k)).slice(0, 8).map((k) => `<button class="chip" data-addk="${esc(k)}">+ ${esc(k)}</button>`).join('')}</div>`}`, ' fe-wide')}
      ${card('Notes', `
        <textarea data-k="notes" rows="8" placeholder="Ce que tu sais, hypothèses, contexte…" ${dis}>${esc(fcur.notes || '')}</textarea>
        <h4>Tags</h4>
        <input data-k="tags" value="${esc((fcur.tags || []).join(', '))}" placeholder="ex : enquête-x, prioritaire" ${dis}>`)}
      ${card('Proches &amp; relations', `
        ${fcur.relatives.map((r, i) => {
          const o = r.to && fiches.find((x) => x.uid === r.to);
          return ro
            ? `<div class="fe-rel-row"><span class="rel-role">${esc(r.role || 'proche')}</span><span class="rel-name">${o ? `<button class="link" data-fiche="${esc(r.to)}">${esc(r.name || o.data.title)}</button>` : esc(r.name || '—')}</span>${r.note ? `<span class="fe-rel">${esc(r.note)}</span>` : ''}</div>`
            : `<div class="fe-rel-row edit">
                <input data-relrole="${i}" value="${esc(r.role)}" placeholder="lien (mère, ami…)" list="kin-list" aria-label="Lien">
                <input data-relname="${i}" value="${esc(r.name)}" placeholder="nom" aria-label="Nom">
                <select data-relto="${i}" aria-label="Fiche reliée"><option value="">— pas de fiche —</option>${fiches.filter((x) => x.uid !== fcur.uid && !x.broken).map((x) => `<option value="${esc(x.uid)}" ${x.uid === r.to ? 'selected' : ''}>${esc(x.data.title || 'Sans titre')}</option>`).join('')}</select>
                <input data-relnote="${i}" value="${esc(r.note)}" placeholder="note (contexte, source…)" aria-label="Note">
                ${o ? `<button class="icon" data-fiche="${esc(r.to)}" title="Ouvrir la fiche">↗</button>` : '<span></span>'}
                <button class="icon" data-reldel="${i}" aria-label="Retirer">×</button>
              </div>`;
        }).join('') || '<p class="muted">Aucun proche.</p>'}
        ${ro ? '' : '<button class="link" data-fe="addrel">+ ajouter un proche</button>'}`, ' fe-wide fe-rels')}
      ${card('Comptes en ligne', `
        ${fcur.accounts.map((a, i) => `<div class="fe-row fe-acc">${ro ? `<span class="fe-plat">${esc(a.p)}</span><a href="${esc(safeUrl(a.u))}" target="_blank" rel="noopener noreferrer">${esc(a.u)}</a>` : `<input data-accp="${i}" value="${esc(a.p)}" placeholder="plateforme" list="plat-list" aria-label="Plateforme"><input data-accu="${i}" value="${esc(a.u)}" placeholder="pseudo ou lien" aria-label="Compte"><button class="icon" data-accdel="${i}" aria-label="Retirer">×</button>`}</div>`).join('') || '<p class="muted">Aucun compte.</p>'}
        ${ro ? '' : '<button class="link" data-fe="addacc">+ ajouter un compte</button>'}`)}
      ${card('Chronologie', `
        <div class="fe-timeline">${[...fcur.events].map((ev, i) => ({ ...ev, i })).sort((a, b) => String(a.d).localeCompare(String(b.d))).map((ev) => `<div class="fe-ev">${ro ? `<span class="ev-d">${esc(ev.d || '?')}</span><span>${esc(ev.t)}</span>` : `<input type="date" data-evd="${ev.i}" value="${esc(ev.d)}" aria-label="Date"><input data-evt="${ev.i}" value="${esc(ev.t)}" placeholder="ce qui s'est passé" aria-label="Événement"><button class="icon" data-evdel="${ev.i}" aria-label="Retirer">×</button>`}</div>`).join('') || '<p class="muted">Aucun événement.</p>'}</div>
        ${ro ? '' : '<button class="link" data-fe="addev">+ ajouter un événement</button>'}`)}
      ${friseHtml(fcur) ? card('Frise', friseHtml(fcur), ' fe-wide') : ''}
      ${meta ? card('Équipe &amp; historique', teamHtml(meta, ro), ' fe-wide') : ''}
      ${card('Sources &amp; archives', `
        ${fcur.sources.map((u, i) => isArcKey(u)
          ? `<div class="fe-row fe-src"><span class="src-arch"><code>${esc(u)}</code></span><button class="btn small" data-openarc="${esc(u)}">ouvrir l'archive</button>${ro ? '' : `<button class="icon" data-srcdel="${i}" aria-label="Retirer">×</button>`}</div>`
          : `<div class="fe-row fe-src">${ro ? `<a href="${esc(safeUrl(u))}" target="_blank" rel="noopener noreferrer">${esc(u)}</a>` : `<input data-src="${i}" value="${esc(u)}" placeholder="https://…" aria-label="Source"><a class="icon" href="${esc(safeUrl(u))}" target="_blank" rel="noopener noreferrer" title="Ouvrir">↗</a>${u && /^https?:\/\//.test(u) ? `<button class="icon" data-srcarc="${i}" title="Archiver cette page">⤓</button>` : ''}<button class="icon" data-srcdel="${i}" aria-label="Retirer">×</button>`}</div>`).join('') || '<p class="muted">Aucune source.</p>'}
        ${ro ? '' : '<div class="fe-addrow"><button class="link" data-fe="addsrc">+ ajouter une source</button><button class="link" data-fe="archive">⤓ archiver une page (copie gardée même si le site disparaît)</button><button class="link" data-fe="addkey">+ coller une clé d\'archive</button></div>'}`)}
      ${card('Fichiers liés', `
        ${fcur.files.map((id, i) => { const x = files.find((y) => y.id === id); return `<div class="fe-link">${x ? `<span class="cat">${CATEGORIES[categoryOf(x)].tag}</span><button class="link" data-openfile="${id}">${esc(x.name)}</button><span class="fe-rel">${formatSize(x.size)}</span>` : '<span class="fe-rel">fichier introuvable ou non partagé</span>'}${ro ? '' : `<button class="icon" data-filedel="${i}" aria-label="Retirer">×</button>`}</div>`; }).join('') || '<p class="muted">Aucun fichier lié.</p>'}
        ${ro || !myFiles.length ? '' : `<div class="fe-addlink"><select data-filenew aria-label="Fichier à lier">${myFiles.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select><button class="btn small" data-fe="addfile">lier</button></div>`}`)}
      ${card('Liens <span class="muted">(carte des liens)</span>', `
        <div class="fe-links">${fcur.links.map((l, i) => {
          const o = fiches.find((x) => x.uid === l.to);
          return `<div class="fe-link"><span class="fi-ava sm" data-style="--c:${ftype(o?.data.type).color}">${esc(o ? initials(o.data) : '?')}</span><button class="link" data-fiche="${esc(l.to)}">${esc(o?.data.title || 'fiche introuvable')}</button><span class="fe-rel">${esc(l.rel || 'lié à')}</span>${ro ? '' : `<button class="icon" data-ldel="${i}" aria-label="Retirer le lien">×</button>`}</div>`;
        }).join('') || '<p class="muted">Aucun lien.</p>'}</div>
        ${ro || !others.length ? '' : `<div class="fe-addlink"><select data-lnew aria-label="Fiche à lier">${others.map((o) => `<option value="${esc(o.uid)}">${esc(o.data.title || 'Sans titre')} · ${esc(ftype(o.data.type).label)}</option>`).join('')}</select><input data-lrel placeholder="relation (ex : collègue, alias de…)" aria-label="Relation" list="rel-list"><button class="btn small" data-fe="addlink">lier</button></div>`}
        ${backlinks()}`)}
    </div>
    <datalist id="plat-list">${['Instagram', 'X / Twitter', 'Facebook', 'TikTok', 'LinkedIn', 'Snapchat', 'Discord', 'Telegram', 'Reddit', 'YouTube', 'GitHub', 'Twitch', 'Steam', 'WhatsApp', 'Signal'].map((p) => `<option value="${p}">`).join('')}</datalist>
    <datalist id="kin-list">${['mère', 'père', 'frère', 'sœur', 'fils', 'fille', 'conjoint(e)', 'compagnon / compagne', 'ex', 'grand-parent', 'oncle / tante', 'cousin(e)', 'ami(e)', 'meilleur(e) ami(e)', 'colocataire', 'collègue', 'supérieur', 'associé(e)', 'voisin(e)', 'connaissance'].map((p) => `<option value="${p}">`).join('')}</datalist>
    <datalist id="rel-list">${['alias de', 'collègue', 'employé de', 'dirigeant de', 'membre de', 'ami', 'famille', 'propriétaire de', 'utilise', 'contacté par'].map((p) => `<option value="${p}">`).join('')}</datalist>
    <p class="fe-foot muted" data-foot>${meta ? `créée le ${new Date(fcur.created).toLocaleDateString('fr-FR')} · modifiée le ${new Date(fcur.updated).toLocaleString('fr-FR')}` : 'nouvelle fiche, pas encore enregistrée'} · Ctrl+S pour enregistrer</p>`;
  if (meta) fillTeamNames(meta);
  if (fbrain) {
    brainInst = mountBrain($('#fe-brain'), fcur, {
      fiches, files, ftype, initials, isArcKey,
      onAction(n) {
        if (n.act === 'copy') navigator.clipboard.writeText(n.value).then(() => toast(`Copié : ${n.value}`), () => toast(n.value));
        else if (n.act === 'open') window.open(safeUrl(n.value), '_blank', 'noopener,noreferrer');
        else if (n.act === 'fiche') openFiche(n.value);
        else if (n.act === 'archive') openArchive(n.value).catch((err) => toast(err.message));
        else if (n.act === 'file') openPreview(Number(n.value));
      },
    });
  }
}
const safeUrl = (u) => (/^https?:\/\//i.test(u) ? u : `https://${u}`);
function backlinks() {
  const back = fiches.filter((x) => (x.data.links || []).some((l) => l.to === fcur.uid));
  if (!back.length) return '';
  return `<h4 class="fe-back">Citée par</h4>${back.map((b) => `<div class="fe-link"><span class="fi-ava sm" data-style="--c:${ftype(b.data.type).color}">${esc(initials(b.data))}</span><button class="link" data-fiche="${esc(b.uid)}">${esc(b.data.title || 'Sans titre')}</button><span class="fe-rel">${esc((b.data.links.find((l) => l.to === fcur.uid) || {}).rel || 'lié à')}</span></div>`).join('')}`;
}

function markDirty() { fdirty = true; const b = $('#fiche-edit [data-fe=save]'); if (b) b.disabled = false; }
$('#fiche-edit').addEventListener('input', (e) => {
  if (!fcur) return;
  const t = e.target;
  if (t.dataset.k === 'tags') fcur.tags = cleanTags(t.value);
  else if (t.dataset.k) fcur[t.dataset.k] = t.value;
  else if (t.dataset.fk != null) fcur.fields[+t.dataset.fk].k = t.value;
  else if (t.dataset.fv != null) fcur.fields[+t.dataset.fv].v = t.value;
  else if (t.dataset.src != null) fcur.sources[+t.dataset.src] = t.value.trim();
  else if (t.dataset.accp != null) fcur.accounts[+t.dataset.accp].p = t.value;
  else if (t.dataset.accu != null) fcur.accounts[+t.dataset.accu].u = t.value.trim();
  else if (t.dataset.relrole != null) fcur.relatives[+t.dataset.relrole].role = t.value;
  else if (t.dataset.relname != null) fcur.relatives[+t.dataset.relname].name = t.value;
  else if (t.dataset.relnote != null) fcur.relatives[+t.dataset.relnote].note = t.value;
  else if (t.dataset.evd != null) fcur.events[+t.dataset.evd].d = t.value;
  else if (t.dataset.evt != null) fcur.events[+t.dataset.evt].t = t.value;
  else return;
  if (t.dataset.k === 'title' && !fcur.photo) { const a = $('#fiche-edit .fe-photo span'); if (a) a.textContent = initials(fcur); }
  markDirty();
});
$('#fiche-edit').addEventListener('change', async (e) => {
  const sel = e.target.closest('[data-relto]');
  if (sel) {
    const r = fcur.relatives[+sel.dataset.relto]; r.to = sel.value;
    const o = fiches.find((x) => x.uid === sel.value);
    if (o && !r.name.trim()) r.name = o.data.title || '';
    markDirty(); return drawFicheEditor();
  }
  const inp = e.target.closest('[data-photo]'); if (!inp || !inp.files[0]) return;
  try { fcur.photo = await photoDataUrl(inp.files[0]); markDirty(); drawFicheEditor(); } catch (err) { toast(err.message); }
});
/** Photo réduite (400 px max, JPEG) : elle est stockée dans la fiche, chiffrée avec elle. */
async function photoDataUrl(file) {
  if (!file.type.startsWith('image/')) throw new Error('Choisis une image');
  const img = await createImageBitmap(file);
  const k = Math.min(1, 400 / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}
$('#fiche-edit').addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b || b.disabled) return;
  if (b.dataset.fiche) return openFiche(b.dataset.fiche);
  if (b.dataset.openarc) return openArchive(b.dataset.openarc).catch((err) => toast(err.message));
  if (b.dataset.openfile) return openPreview(Number(b.dataset.openfile));
  if (b.dataset.status) { fcur.status = b.dataset.status; markDirty(); return drawFicheEditor(); }
  if (b.dataset.fconf != null) { const f = fcur.fields[+b.dataset.fconf]; f.c = f.c === 'ok' ? 'doute' : f.c === 'doute' ? '' : 'ok'; markDirty(); return drawFicheEditor(); }
  if (b.dataset.addk) { fcur.fields.push({ k: b.dataset.addk, v: '' }); markDirty(); drawFicheEditor(); $(`#fiche-edit [data-fv="${fcur.fields.length - 1}"]`)?.focus(); return; }
  if (b.dataset.teamdel != null) return teamDel(b.dataset.teamdel);
  if (b.dataset.reldel != null) { fcur.relatives.splice(+b.dataset.reldel, 1); markDirty(); return drawFicheEditor(); }
  if (b.dataset.accdel != null) { fcur.accounts.splice(+b.dataset.accdel, 1); markDirty(); return drawFicheEditor(); }
  if (b.dataset.evdel != null) { fcur.events.splice(+b.dataset.evdel, 1); markDirty(); return drawFicheEditor(); }
  if (b.dataset.filedel != null) { fcur.files.splice(+b.dataset.filedel, 1); markDirty(); return drawFicheEditor(); }
  if (b.dataset.srcarc != null) return archiveIntoFiche(fcur.sources[+b.dataset.srcarc]);
  if (b.dataset.ftype) {
    // nouveau type : on retire les champs vides de l'ancien modèle, on ajoute ceux du nouveau
    const oldT = ftype(fcur.type).fields;
    fcur.type = b.dataset.ftype;
    fcur.fields = fcur.fields.filter((f) => f.v.trim() || !oldT.includes(f.k));
    for (const k of ftype(fcur.type).fields) if (!fcur.fields.some((f) => f.k === k)) fcur.fields.push({ k, v: '' });
    markDirty(); return drawFicheEditor();
  }
  if (b.dataset.fdel != null) { fcur.fields.splice(+b.dataset.fdel, 1); markDirty(); return drawFicheEditor(); }
  if (b.dataset.srcdel != null) { fcur.sources.splice(+b.dataset.srcdel, 1); markDirty(); return drawFicheEditor(); }
  if (b.dataset.ldel != null) { fcur.links.splice(+b.dataset.ldel, 1); markDirty(); return drawFicheEditor(); }
  switch (b.dataset.fe) {
    case 'new': return openFiche(null, newFiche());
    case 'addfield': fcur.fields.push({ k: '', v: '' }); markDirty(); drawFicheEditor(); $(`#fiche-edit [data-fk="${fcur.fields.length - 1}"]`)?.focus(); return;
    case 'addsrc': fcur.sources.push(''); markDirty(); drawFicheEditor(); $(`#fiche-edit [data-src="${fcur.sources.length - 1}"]`)?.focus(); return;
    case 'addrel': fcur.relatives.push({ role: '', name: '', to: '', note: '' }); markDirty(); drawFicheEditor(); $(`#fiche-edit [data-relrole="${fcur.relatives.length - 1}"]`)?.focus(); return;
    case 'addacc': fcur.accounts.push({ p: '', u: '' }); markDirty(); drawFicheEditor(); $(`#fiche-edit [data-accp="${fcur.accounts.length - 1}"]`)?.focus(); return;
    case 'addev': fcur.events.push({ d: new Date().toISOString().slice(0, 10), t: '' }); markDirty(); drawFicheEditor(); $(`#fiche-edit [data-evt="${fcur.events.length - 1}"]`)?.focus(); return;
    case 'addfile': { const id = Number($('#fiche-edit [data-filenew]').value); if (!fcur.files.includes(id)) { fcur.files.push(id); markDirty(); } return drawFicheEditor(); }
    case 'archive': { const u = prompt('Adresse de la page à archiver :'); if (u) archiveIntoFiche(u.trim()); return; }
    case 'addkey': {
      const k = (prompt('Clé d\'archive (ARC-…) :') || '').trim();
      if (!k) return;
      if (!isArcKey(k)) return toast('Ce n\'est pas une clé d\'archive valide');
      if (!fcur.sources.includes(k)) { fcur.sources.push(k); markDirty(); }
      return drawFicheEditor();
    }
    case 'addlink': {
      const to = $('#fiche-edit [data-lnew]').value, rel = $('#fiche-edit [data-lrel]').value.trim().slice(0, 60);
      if (!to || fcur.links.some((l) => l.to === to)) return toast('Déjà liée');
      fcur.links.push({ to, rel }); markDirty(); return drawFicheEditor();
    }
    case 'brain': fbrain = !fbrain; local.set('vault.brain', fbrain); return drawFicheEditor();
    case 'save': return saveFiche();
    case 'pub': return pubFiche();
    case 'del': return delFiche();
    case 'export': return exportFiche();
    case 'pdf': return reportFiche();
    case 'teamadd': return teamAdd();
    case 'search': {
      const q = (fcur.fields.find((f) => /mail/i.test(f.k) && f.v)?.v || fcur.fields.find((f) => /pseudo/i.test(f.k) && f.v)?.v || fcur.title || '').split(/[,;]/)[0].trim();
      if (!q) return toast('Remplis d\'abord un nom, un email ou un pseudo');
      setTab('home'); $('#omni').value = q; return omniSearch();
    }
  }
});
addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 's' && !$('#tab-fiches').hidden && fcur && fdirty) { e.preventDefault(); saveFiche(); }
});
addEventListener('beforeunload', (e) => { if (fdirty) e.preventDefault(); });

/** Archive une page et range sa clé dans les sources de la fiche ouverte. */
async function archiveIntoFiche(u) {
  if (!u || !/^https?:\/\//i.test(u)) return toast('Adresse invalide (https://…)');
  toast('Archivage de la page…');
  try {
    const a = await archivePage(u, (t) => toast(`Archivage : ${t}`));
    if (!fcur) return;
    const i = fcur.sources.indexOf(u);
    if (!fcur.sources.includes(a.key)) fcur.sources.splice(i >= 0 ? i + 1 : fcur.sources.length, 0, a.key);
    markDirty(); drawFicheEditor();
    toast('Page archivée : clé ajoutée aux sources (pense à enregistrer)');
  } catch (err) { toast(`Archivage impossible : ${err.message}`); }
}

let fsaving = false;
async function saveFiche() {
  if (!fcur || fsaving) return;
  if (!fcur.title.trim()) { toast('Donne un nom à la fiche'); $('#fiche-edit .fe-title')?.focus(); return; }
  fsaving = true;
  const btn = $('#fiche-edit [data-fe=save]'); if (btn) { btn.disabled = true; btn.textContent = 'chiffrement…'; }
  const prev = fiches.find((x) => x.uid === fcur.uid);
  try {
    fcur.fields = fcur.fields.filter((f) => f.k.trim() || f.v.trim());
    fcur.sources = fcur.sources.filter(Boolean);
    fcur.accounts = fcur.accounts.filter((a) => a.p.trim() || a.u.trim());
    fcur.events = fcur.events.filter((ev) => ev.t.trim());
    fcur.relatives = fcur.relatives.filter((r) => r.name.trim() || r.to);
    fcur.updated = Date.now();
    const what = ficheDiff(prev ? ficheCache.get(prev.rid) : null, fcur);
    fcur.history = [{ at: fcur.updated, by: me?.account?.name || (me?.owner ? 'owner' : 'moi'), what }, ...(fcur.history || [])].slice(0, 100);
    const data = structuredClone(fcur);
    const file = new File([JSON.stringify(data)], `${data.title.trim().slice(0, 80)}.fiche`, { type: FICHE_MIME });
    const el = document.createElement('div');
    el.innerHTML = '<span class="job-pct"></span><span class="job-bar"><i></i></span>';
    const id = await upload({ file, el, tags: data.tags || [], extra: { fiche: { uid: data.uid, type: data.type } } });
    ficheCache.set(id, data);
    // équipe : la nouvelle version garde les mêmes membres (l'auteur de l'ancienne version en fait partie)
    const team = prev ? teamOf(prev).filter((x) => !(me?.account && x === me.account.id)) : [];
    if (prev?.pub || team.length) await api(`/api/files/${id}`, { method: 'PATCH', body: JSON.stringify({ ...(prev?.pub ? { pub: true } : {}), ...(team.length ? { sh: team } : {}) }) });
    if (prev) await api(`/api/files/${prev.rid}`, { method: 'DELETE' }).catch(() => {});
    fdirty = false;
    await refresh();
    toast('Fiche enregistrée (chiffrée)');
  } catch (err) { toast(`Échec : ${err.message}`); if (btn) { btn.disabled = false; btn.textContent = 'Enregistrer'; } }
  finally { fsaving = false; drawFicheEditor(); }
}
async function pubFiche() {
  const m = fiches.find((x) => x.uid === fcur?.uid); if (!m) return;
  if (fdirty) return toast('Enregistre d\'abord tes modifications');
  const next = !m.pub;
  await api(`/api/files/${m.rid}`, { method: 'PATCH', body: JSON.stringify({ pub: next, kind: 'fiche' }) });
  setPubLocal(m.rid, next);
  toast(next ? 'Fiche publiée : visible par tous les connectés' : 'Fiche redevenue privée');
  drawFicheEditor();
}
/**
 * Applique tout de suite un changement de publication à l'écran : GitHub peut renvoyer l'ancienne
 * liste pendant quelques secondes. On revérifie ensuite auprès du serveur.
 */
const pendingPub = new Map(); // rid → { pub, until }
function setPubLocal(rid, pub) {
  pendingPub.set(rid, { pub, until: Date.now() + 60_000 });
  const x = files.find((y) => y.id === rid); if (x) x.pub = pub;
  const f = fiches.find((y) => y.rid === rid); if (f) f.pub = pub;
  rawJson = ''; // la prochaine lecture du serveur sera appliquée même si elle paraît identique
  render(); drawFicheList(); drawRecent();
  for (const ms of [2500, 8000]) setTimeout(() => { if (session) refresh().then(() => { if (fcur && !$('#tab-fiches').hidden) drawFicheEditor(); }); }, ms);
}
async function delFiche() {
  const m = fiches.find((x) => x.uid === fcur?.uid); if (!m) return;
  if (!confirm(`Supprimer définitivement la fiche « ${fcur.title} » ?`)) return;
  await api(`/api/files/${m.rid}`, { method: 'DELETE' });
  fcur = null; fdirty = false; toast('Fiche supprimée');
  await refresh(); drawFicheEditor();
}
// ---------- équipe, historique, frise, rapport ----------
const isAcc = (x) => /^a[0-9a-f]{8}$/.test(x || '');
/** Membres d'une fiche : son auteur (si c'est un compte) + les membres ajoutés. */
const teamOf = (m) => [...new Set([m.o, ...(m.sh || [])].filter(isAcc))];
const teamNames = new Map();
async function fillTeamNames(meta) {
  const ids = teamOf(meta).filter((x) => !teamNames.has(x));
  if (ids.length) Object.entries(await api('/api/users/names', { method: 'POST', body: JSON.stringify({ ids }) }).catch(() => ({}))).forEach(([k, v]) => teamNames.set(k, v));
  for (const el of document.querySelectorAll('#fiche-edit [data-tname]')) el.textContent = teamNames.get(el.dataset.tname) || el.dataset.tname;
}
function teamHtml(meta, ro) {
  const team = teamOf(meta);
  const hist = fcur.history || [];
  return `<div class="team">
      <div class="team-list">${team.length > 1 ? team.map((id) => `<span class="team-m"><b data-tname="${esc(id)}">${esc(teamNames.get(id) || '…')}</b>${!ro && id !== meta.o ? `<button class="icon" data-teamdel="${esc(id)}" aria-label="Retirer de l'équipe">×</button>` : ''}</span>`).join('') : '<span class="muted">Personne d\'autre : fiche à toi seul (ajoute un membre ci-dessous).</span>'}</div>
      ${ro || !me?.account ? '' : `<div class="team-add"><input data-teamname placeholder="pseudo Discord d'un membre" aria-label="Pseudo du membre" spellcheck="false"><button class="btn small" data-fe="teamadd">ajouter à l'équipe</button></div>
      <p class="muted">Les membres de l'équipe lisent et modifient cette fiche (même privée). Chaque enregistrement est noté ci-dessous.</p>`}
    </div>
    <ol class="hist">${hist.slice(0, 15).map((h) => `<li><time>${new Date(h.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</time><b>${esc(h.by)}</b><span>${esc(h.what)}</span></li>`).join('') || '<li class="muted">Pas encore d\'historique (il commence au prochain enregistrement).</li>'}</ol>`;
}
async function teamAdd() {
  const meta = fiches.find((x) => x.uid === fcur?.uid); if (!meta) return;
  const name = $('#fiche-edit [data-teamname]').value.trim(); if (!name) return;
  try {
    const u = await api(`/api/users/find?name=${encodeURIComponent(name)}`);
    if (teamOf(meta).includes(u.id)) return toast('Déjà dans l\'équipe');
    const sh = [...new Set([...(meta.sh || []), u.id])];
    await api(`/api/files/${meta.rid}`, { method: 'PATCH', body: JSON.stringify({ sh }) });
    meta.sh = sh; teamNames.set(u.id, u.name);
    const f = files.find((x) => x.id === meta.rid); if (f) f.sh = sh;
    toast(`${u.name} peut maintenant lire et modifier cette fiche`); drawFicheEditor();
  } catch (err) { toast(err.message); }
}
async function teamDel(id) {
  const meta = fiches.find((x) => x.uid === fcur?.uid); if (!meta) return;
  const sh = (meta.sh || []).filter((x) => x !== id);
  try {
    await api(`/api/files/${meta.rid}`, { method: 'PATCH', body: JSON.stringify({ sh }) });
    meta.sh = sh; const f = files.find((x) => x.id === meta.rid); if (f) f.sh = sh;
    toast('Retiré de l\'équipe'); drawFicheEditor();
  } catch (err) { toast(err.message); }
}
/** Résumé d'un enregistrement : ce qui a changé depuis la version précédente. */
function ficheDiff(a, b) {
  if (!a) return 'création de la fiche';
  const out = [];
  if (a.title !== b.title) out.push(`titre « ${b.title} »`);
  if ((a.subtitle || '') !== (b.subtitle || '')) out.push('résumé');
  if (a.status !== b.status) out.push(`statut ${FSTATUS.find(([k]) => k === b.status)?.[1] || b.status}`);
  if (a.type !== b.type) out.push(`type ${ftype(b.type).label}`);
  const fa = new Map((a.fields || []).map((f) => [f.k, f.v])), fb = new Map((b.fields || []).map((f) => [f.k, f.v]));
  const ch = [...new Set([...fa.keys(), ...fb.keys()])].filter((k) => k && fa.get(k) !== fb.get(k));
  if (ch.length) out.push(`champs : ${ch.slice(0, 5).join(', ')}${ch.length > 5 ? '…' : ''}`);
  for (const [k, l] of [['notes', 'notes'], ['tags', 'tags'], ['relatives', 'proches'], ['accounts', 'comptes'], ['events', 'chronologie'], ['sources', 'sources'], ['files', 'fichiers liés'], ['links', 'liens'], ['photo', 'photo']]) {
    if (JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null)) out.push(l);
  }
  return out.join(' · ') || 'aucun changement visible';
}
/** Date lisible dans un texte : 2021-03-04, 04/03/2021, 2021-03, 2021. */
function parseDate(v) {
  const t = String(v || '').trim();
  let m;
  if ((m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(t))) return { d: new Date(Date.UTC(+m[1], +m[2] - 1, +(m[3] || 1))), label: t.slice(0, m[3] ? 10 : 7) };
  if ((m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})/.exec(t))) return { d: new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])), label: `${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[3]}` };
  if ((m = /^(1[89]\d{2}|20\d{2})$/.exec(t))) return { d: new Date(Date.UTC(+m[1], 0, 1)), label: m[1] };
  return null;
}
/** Frise : événements de la chronologie + champs datés (naissance, création…), sur une ligne de temps. */
function friseHtml(f) {
  const pts = [];
  for (const ev of f.events || []) { const p = parseDate(ev.d); if (p && ev.t) pts.push({ ...p, t: ev.t, k: 'ev' }); }
  for (const fl of f.fields || []) { const p = parseDate(fl.v); if (p && fl.k) pts.push({ ...p, t: fl.k, k: 'field' }); }
  if (pts.length < 2) return '';
  pts.sort((a, b) => a.d - b.d);
  const t0 = +pts[0].d, t1 = +pts[pts.length - 1].d, span = t1 - t0 || 1;
  const y0 = pts[0].d.getUTCFullYear(), y1 = pts[pts.length - 1].d.getUTCFullYear();
  const step = Math.max(1, Math.ceil((y1 - y0 + 1) / 8));
  const years = [];
  for (let y = y0; y <= y1 + 1; y += step) { const x = (Date.UTC(y, 0, 1) - t0) / span; if (x >= 0 && x <= 1) years.push([y, x]); }
  return `<div class="frise" role="list">
    <div class="frise-line"></div>
    ${years.map(([y, x]) => `<span class="frise-y" data-style="left:${(x * 100).toFixed(2)}%">${y}</span>`).join('')}
    ${pts.map((p, i) => { const x = (p.d - t0) / span; return `<div class="frise-pt ${p.k} ${i % 2 ? 'down' : 'up'}${x < 0.15 ? ' edge-l' : x > 0.85 ? ' edge-r' : ''}" role="listitem" data-style="left:${(x * 100).toFixed(2)}%"><i></i><span><b>${esc(p.label)}</b>${esc(p.t)}</span></div>`; }).join('')}
  </div>`;
}
/** Rapport PDF : une page propre, imprimée par le navigateur (« Enregistrer en PDF »). */
function reportFiche() {
  if (!fcur) return;
  const f = fcur, ty = ftype(f.type);
  const brain = $('#fe-brain canvas');
  const img = brain ? (() => { try { return brain.toDataURL('image/png'); } catch { return ''; } })() : '';
  const sec = (t, inner) => (inner ? `<section><h2>${t}</h2>${inner}</section>` : '');
  const rows = (list) => (list.length ? `<table>${list.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>` : '');
  const links = f.links.map((l) => [l.rel || 'lié à', fiches.find((x) => x.uid === l.to)?.data.title || 'fiche']);
  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${esc(f.title)} · rapport World Intelligence</title>
    <style>
      *{box-sizing:border-box} body{font:12pt/1.45 -apple-system,Segoe UI,Roboto,sans-serif;color:#111;margin:0;padding:28px 34px}
      header{display:flex;gap:18px;align-items:center;border-bottom:2px solid #111;padding-bottom:14px;margin-bottom:10px}
      header img{width:84px;height:84px;object-fit:cover;border-radius:10px} .badge{display:inline-block;padding:2px 8px;border:1px solid #999;border-radius:99px;font-size:9pt;margin-right:6px}
      h1{margin:0;font-size:22pt} .sub{color:#555;margin:2px 0 6px} h2{font-size:12pt;text-transform:uppercase;letter-spacing:.06em;border-bottom:1px solid #ccc;padding-bottom:3px;margin:18px 0 8px}
      table{width:100%;border-collapse:collapse} th{text-align:left;width:32%;color:#555;font-weight:600;vertical-align:top} th,td{padding:4px 6px;border-bottom:1px solid #eee;overflow-wrap:anywhere}
      .notes{white-space:pre-wrap} .brain{width:100%;max-height:420px;object-fit:contain;border:1px solid #ddd;border-radius:8px}
      footer{margin-top:24px;color:#777;font-size:9pt;border-top:1px solid #ccc;padding-top:6px} section{break-inside:avoid}
      @page{margin:14mm}
    </style></head><body>
    <header>${f.photo ? `<img src="${esc(f.photo)}" alt="">` : ''}<div><h1>${esc(f.title)}</h1>${f.subtitle ? `<p class="sub">${esc(f.subtitle)}</p>` : ''}
      <span class="badge">${esc(ty.label)}</span><span class="badge">${esc(FSTATUS.find(([k]) => k === f.status)?.[1] || '')}</span>${(f.tags || []).map((t) => `<span class="badge">#${esc(t)}</span>`).join('')}</div></header>
    ${sec('Informations', rows(f.fields.filter((x) => x.v.trim()).map((x) => [x.k, x.v])))}
    ${sec('Proches &amp; relations', rows(f.relatives.map((r) => [r.role || 'proche', [r.name || fiches.find((x) => x.uid === r.to)?.data.title, r.note].filter(Boolean).join(' — ')])))}
    ${sec('Comptes en ligne', rows(f.accounts.map((a) => [a.p, a.u])))}
    ${sec('Chronologie', rows([...f.events].sort((a, b) => String(a.d).localeCompare(String(b.d))).map((e) => [e.d || '?', e.t])))}
    ${sec('Liens', rows(links))}
    ${sec('Notes', f.notes ? `<p class="notes">${esc(f.notes)}</p>` : '')}
    ${sec('Sources &amp; archives', rows(f.sources.map((u, i) => [`#${i + 1}`, u])))}
    ${img ? sec('Carte (cerveau)', `<img class="brain" src="${img}" alt="">`) : ''}
    ${sec('Historique', rows((f.history || []).slice(0, 20).map((h) => [`${new Date(h.at).toLocaleString('fr-FR')} · ${h.by}`, h.what])))}
    <footer>Rapport généré le ${new Date().toLocaleString('fr-FR')} · World Intelligence · document confidentiel</footer>
    </body></html>`;
  const w = window.open('vue.html', '_blank');
  if (!w) return toast('Autorise les fenêtres pop-up pour générer le rapport');
  toVue(w, { mode: 'print', html });
}

function exportFiche() {
  const d = fcur, ty = ftype(d.type);
  const md = [`# ${d.title || 'Sans titre'}`, d.subtitle ? `_${d.subtitle}_` : '', `Type : ${ty.label}`, '',
    `Statut : ${(FSTATUS.find(([k]) => k === d.status) || [, 'En cours'])[1]}`, '',
    '## Informations', ...d.fields.filter((f) => f.v).map((f) => `- **${f.k}** : ${f.v}${f.c === 'ok' ? ' ✓' : f.c === 'doute' ? ' (à vérifier)' : ''}`), '',
    d.relatives?.length ? `## Proches & relations\n${d.relatives.map((r) => `- ${r.role || 'proche'} : ${r.name || fiches.find((x) => x.uid === r.to)?.data.title || '?'}${r.note ? ` (${r.note})` : ''}`).join('\n')}\n` : '',
    d.accounts?.length ? `## Comptes en ligne\n${d.accounts.map((a) => `- ${a.p} : ${a.u}`).join('\n')}\n` : '',
    d.events?.length ? `## Chronologie\n${[...d.events].sort((a, b) => String(a.d).localeCompare(String(b.d))).map((e) => `- ${e.d || '?'} : ${e.t}`).join('\n')}\n` : '',
    d.notes ? `## Notes\n\n${d.notes}\n` : '', d.tags?.length ? `Tags : ${d.tags.map((t) => `#${t}`).join(' ')}\n` : '',
    d.sources?.length ? `## Sources\n${d.sources.map((s) => `- ${s}`).join('\n')}\n` : '',
    d.links?.length ? `## Liens\n${d.links.map((l) => `- ${l.rel || 'lié à'} : ${fiches.find((x) => x.uid === l.to)?.data.title || l.to}`).join('\n')}\n` : '',
    `\n_Exporté de World Intelligence le ${new Date().toLocaleString('fr-FR')}_`].filter((x) => x !== '').join('\n');
  saveBlob(new Blob([md], { type: 'text/markdown' }), `${(d.title || 'fiche').replace(/[\\/:*?"<>|]/g, '_')}.md`);
}

$('#fiche-type-f').innerHTML = `<option value="">tous les types</option>${Object.entries(FTYPES).map(([k, t]) => `<option value="${k}">${t.label}</option>`).join('')}`;
$('#fiche-q').addEventListener('input', () => drawFicheList());
$('#fiche-type-f').addEventListener('change', () => { drawFicheList(); if (fview === 'map') drawMap(); });
$('#fiche-list').addEventListener('click', (e) => { const b = e.target.closest('[data-fiche]'); if (b) openFiche(b.dataset.fiche); });
$('#fiche-new').addEventListener('click', () => openFiche(null, newFiche()));
document.querySelectorAll('[data-fview]').forEach((b) => b.addEventListener('click', () => setFView(b.dataset.fview)));
function setFView(v) {
  fview = v;
  for (const b of document.querySelectorAll('[data-fview]')) b.setAttribute('aria-selected', String(b.dataset.fview === v));
  $('#fiches-list-view').hidden = v !== 'list';
  $('#fiche-map').hidden = v !== 'map';
  if (v === 'map') drawMap();
}

// ---------- clé d'export / import des fiches ----------
// Format : AXH1.<clé AES 32 o>.<iv 12 o>.<données> (base64url). Données = JSON gzippé puis chiffré
// en AES-256-GCM avec une clé aléatoire contenue dans la clé d'export elle-même.
async function pipeBytes(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
async function makeExportKey() {
  const mine = fiches.filter((f) => f.own);
  if (!mine.length) throw new Error('Tu n\'as aucune fiche à exporter.');
  const json = new TextEncoder().encode(JSON.stringify({ v: 1, at: Date.now(), fiches: mine.map((f) => f.data) }));
  const zip = await pipeBytes(json, new CompressionStream('gzip'));
  const raw = crypto.getRandomValues(new Uint8Array(32)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, zip));
  return { key: `AXH1.${b64url(raw)}.${b64url(iv)}.${b64url(ct)}`, count: mine.length };
}
async function readExportKey(text) {
  const m = /AXH1\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]+)/.exec(String(text).replace(/\s+/g, ''));
  if (!m) throw new Error('Ce n\'est pas une clé d\'export World Intelligence complète.');
  try {
    const key = await crypto.subtle.importKey('raw', unb64url(m[1]), 'AES-GCM', false, ['decrypt']);
    const zip = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64url(m[2]) }, key, unb64url(m[3])));
    const data = JSON.parse(new TextDecoder().decode(await pipeBytes(zip, new DecompressionStream('gzip'))));
    if (data?.v !== 1 || !Array.isArray(data.fiches)) throw new Error();
    return data;
  } catch { throw new Error('Clé abîmée ou incomplète : recopie-la en entier.'); }
}
async function uploadFicheData(data) {
  const file = new File([JSON.stringify(data)], `${String(data.title || 'fiche').trim().slice(0, 80)}.fiche`, { type: FICHE_MIME });
  const el = document.createElement('div');
  el.innerHTML = '<span class="job-pct"></span><span class="job-bar"><i></i></span>';
  const id = await upload({ file, el, tags: data.tags || [], extra: { fiche: { uid: data.uid, type: data.type } } });
  ficheCache.set(id, data);
  return id;
}
$('#tr-make').addEventListener('click', async () => {
  const b = $('#tr-make'); b.disabled = true;
  try {
    const { key, count } = await makeExportKey();
    $('#tr-key').value = key; $('#tr-key').hidden = false; $('#tr-key-actions').hidden = false;
    $('#tr-size').textContent = `${count} fiche${count > 1 ? 's' : ''} · ${formatSize(key.length)}`;
    $('#tr-key').select();
  } catch (err) { toast(err.message); } finally { b.disabled = false; }
});
$('#tr-copy').addEventListener('click', () => navigator.clipboard.writeText($('#tr-key').value).then(() => toast('Clé copiée'), () => { $('#tr-key').select(); toast('Copie impossible : sélectionne et copie à la main'); }));
$('#tr-save').addEventListener('click', () => saveBlob(new Blob([$('#tr-key').value], { type: 'text/plain' }), `worldintel-fiches-${new Date().toISOString().slice(0, 10)}.txt`));
$('#tr-import').addEventListener('click', async () => {
  const out = $('#tr-out'), b = $('#tr-import');
  out.className = 'msg'; b.disabled = true;
  try {
    const data = await readExportKey($('#tr-in').value);
    let added = 0, skipped = 0;
    for (const [i, d] of data.fiches.entries()) {
      out.textContent = `> import ${i + 1}/${data.fiches.length}…`;
      if (!d?.uid || fiches.some((f) => f.uid === d.uid && f.own)) { skipped++; continue; }
      await uploadFicheData({ ...d, updated: Date.now() });
      added++;
    }
    await refresh();
    out.textContent = `> ${added} fiche${added > 1 ? 's' : ''} importée${added > 1 ? 's' : ''}${skipped ? ` · ${skipped} déjà présente${skipped > 1 ? 's' : ''}` : ''}.`;
    $('#tr-in').value = '';
  } catch (err) { out.className = 'msg err'; out.textContent = `> ${err.message}`; } finally { b.disabled = false; }
});

// ---------- sauvegarde complète en .zip ----------
// Contenu : fichiers/… (déchiffrés, vrais noms), fiches/….json, et axhub.json (index : tags, dates, publication).
const safeName = (n) => String(n || 'sans-nom').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 150);
function zipProgress(step, done, total) {
  $('#zip-prog').hidden = false;
  $('#zip-step').textContent = step;
  const p = total ? Math.floor((done / total) * 100) : 0;
  $('#zip-pct').textContent = total ? `${done} / ${total}` : '';
  $('#zip-bar').style.width = `${p}%`;
}
$('#zip-make').addEventListener('click', async () => {
  const b = $('#zip-make'), out = $('#zip-out');
  b.disabled = true; out.className = 'msg'; out.textContent = '';
  try {
    const mineFiles = files.filter((x) => x.mine && !isFiche(x) && !x.broken && !x.enc2);
    const mineFiches = fiches.filter((f) => f.own);
    const total = mineFiles.reduce((a, x) => a + x.size, 0);
    if (!mineFiles.length && !mineFiches.length) throw new Error('Rien à exporter pour l\'instant.');
    if (total > 1.8 * 1024 ** 3 && !confirm(`Tes fichiers font ${formatSize(total)} : l'archive sera préparée en mémoire et peut être lente, voire échouer sur un petit appareil. Continuer ?`)) return;
    const zip = new ZipWriter(), manifest = { v: 1, app: 'AXHUB', exported: new Date().toISOString(), files: [], fiches: [] };
    let n = 0;
    for (const x of mineFiles) {
      zipProgress(`fichier : ${x.name}`, n++, mineFiles.length + mineFiches.length);
      const blob = x.enc ? await decryptToBlob(x) : await (await fetchStored(x)).blob();
      const path = await zip.add(`fichiers/${safeName(x.name)}`, blob, x.created);
      manifest.files.push({ path, name: x.name, type: x.type || '', tags: x.tags || [], created: x.created, pub: !!x.pub });
    }
    for (const f of mineFiches) {
      zipProgress(`fiche : ${f.data.title}`, n++, mineFiles.length + mineFiches.length);
      const path = await zip.add(`fiches/${safeName(f.data.title || 'fiche')}.json`, new TextEncoder().encode(JSON.stringify(f.data, null, 2)), f.data.updated || f.created);
      manifest.fiches.push({ path, uid: f.data.uid, pub: !!f.pub });
    }
    await zip.add('axhub.json', new TextEncoder().encode(JSON.stringify(manifest, null, 2)));
    zipProgress('archive prête', 1, 1);
    saveBlob(zip.blob(), `worldintel-sauvegarde-${new Date().toISOString().slice(0, 10)}.zip`);
    out.textContent = `> ${mineFiles.length} fichier${mineFiles.length > 1 ? 's' : ''} et ${mineFiches.length} fiche${mineFiches.length > 1 ? 's' : ''} exportés.`;
  } catch (err) { $('#zip-prog').hidden = true; out.className = 'msg err'; out.textContent = `> ${err.message}`; }
  finally { b.disabled = false; }
});
$('#zip-file').addEventListener('change', () => {
  const f = $('#zip-file').files[0];
  $('#zip-name').textContent = f ? `${f.name} · ${formatSize(f.size)}` : 'choisir un fichier .zip';
  $('#zip-import').disabled = !f;
});
$('#zip-import').addEventListener('click', async () => {
  const f = $('#zip-file').files[0]; if (!f) return;
  const b = $('#zip-import'), out = $('#zip-out');
  b.disabled = true; out.className = 'msg'; out.textContent = '';
  let addedF = 0, addedS = 0, skipped = 0; const failed = [];
  try {
    const entries = (await readZip(f)).filter((e) => !e.dir && !/(^|\/)(__MACOSX\/|\.DS_Store$)/.test(e.name));
    const man = entries.find((e) => e.name === 'axhub.json');
    const manifest = man ? JSON.parse(await (await man.read()).text()) : null;
    const fmeta = new Map((manifest?.files || []).map((m) => [m.path, m]));
    const smeta = new Map((manifest?.fiches || []).map((m) => [m.path, m]));
    const work = entries.filter((e) => e !== man);
    for (const [i, e] of work.entries()) {
      zipProgress(e.name, i, work.length);
      try {
        const blob = await e.read();
        // fiche World Intelligence ?
        if (smeta.has(e.name) || (/^fiches\/.+\.json$/i.test(e.name) && !fmeta.has(e.name))) {
          let data = null;
          try { data = JSON.parse(await blob.text()); } catch {}
          if (data?.v === 1 && data.uid && Array.isArray(data.fields)) {
            if (fiches.some((x) => x.uid === data.uid && x.own)) { skipped++; continue; }
            const id = await uploadFicheData({ ...data, updated: Date.now() });
            if (smeta.get(e.name)?.pub) await api(`/api/files/${id}`, { method: 'PATCH', body: JSON.stringify({ pub: true }) });
            addedS++; continue;
          }
        }
        const m = fmeta.get(e.name);
        const name = m?.name || e.name.split('/').pop();
        if (files.some((x) => x.mine && !isFiche(x) && x.name === name && x.size === blob.size)) { skipped++; continue; }
        const file = new File([blob], name, { type: m?.type || '' });
        const id = await upload({ file, el: jobEl(name), tags: m?.tags || [], extra: m?.created ? { created: m.created } : {} });
        if (m?.pub) await api(`/api/files/${id}`, { method: 'PATCH', body: JSON.stringify({ pub: true }) });
        addedF++;
      } catch (err) { failed.push(`${e.name} (${err.message})`); if (/Espace plein/.test(err.message)) break; }
    }
    zipProgress('terminé', 1, 1);
    await refresh();
    out.className = failed.length ? 'msg err' : 'msg';
    out.textContent = `> ${addedF} fichier${addedF > 1 ? 's' : ''} et ${addedS} fiche${addedS > 1 ? 's' : ''} importés${skipped ? ` · ${skipped} déjà présent${skipped > 1 ? 's' : ''}` : ''}${failed.length ? ` · échec : ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? '…' : ''}` : ''}.`;
  } catch (err) { $('#zip-prog').hidden = true; out.className = 'msg err'; out.textContent = `> ${err.message}`; }
  finally { b.disabled = false; }
});

// ---------- archives de pages web ----------
// La page est récupérée par le Worker, nettoyée ici (aucun script ne survit), feuilles de style et images
// intégrées dans le fichier, puis chiffrée et rangée dans le coffre comme un fichier. Clé ARC-… pour la rouvrir.
const ARC_RE = /^ARC-\d+-[A-Za-z0-9_-]{18}$/;
const isArcKey = (s) => ARC_RE.test(String(s || '').trim());
async function assetDataUrl(u) {
  const r = await fetch(`${API}/api/archive/asset?u=${encodeURIComponent(u)}`, { headers: { Authorization: `Bearer ${session.token}` } });
  if (!r.ok) throw new Error(String(r.status));
  const blob = await r.blob();
  return new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
}
async function assetText(u) {
  const r = await fetch(`${API}/api/archive/asset?u=${encodeURIComponent(u)}`, { headers: { Authorization: `Bearer ${session.token}` } });
  if (!r.ok) throw new Error(String(r.status));
  return r.text();
}
// Pages archivées et rapports : affichés par vue.html, une page à part dont la CSP autorise les styles en ligne
// (le site principal les interdit). vue.html prévient quand elle est prête, on lui envoie alors le HTML.
const vueWaiting = new Map();
function toVue(win, msg) { vueWaiting.set(win, msg); }
addEventListener('message', (e) => {
  if (e.origin !== location.origin || !e.data?.vueReady) return;
  const msg = vueWaiting.get(e.source);
  if (msg) { vueWaiting.delete(e.source); e.source.postMessage(msg, location.origin); }
});

/** Construit une copie autonome de la page. onStep(texte) pour la progression. */
async function snapshotPage(url, onStep = () => {}) {
  onStep('récupération de la page…');
  const page = await api('/api/archive/fetch', { method: 'POST', body: JSON.stringify({ url }) });
  const base = page.url;
  const doc = new DOMParser().parseFromString(page.html, 'text/html');
  const abs = (u) => { try { return new URL(u, base).href; } catch { return null; } };
  // rien d'exécutable : scripts, cadres, objets, redirections, gestionnaires d'événements, liens javascript:
  doc.querySelectorAll('script, noscript, iframe, frame, frameset, object, embed, applet, link[rel~="preload"], link[rel~="modulepreload"], link[rel~="prefetch"], meta[http-equiv]').forEach((e) => e.remove());
  for (const el of doc.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      if (/^on/i.test(a.name) || /^\s*javascript:/i.test(a.value)) el.removeAttribute(a.name);
    }
  }
  // feuilles de style intégrées (15 max) ; les url(...) relatives deviennent absolues
  const css = [...doc.querySelectorAll('link[rel~="stylesheet"][href]')].slice(0, 15);
  for (const [i, l] of css.entries()) {
    onStep(`styles ${i + 1}/${css.length}…`);
    const href = abs(l.getAttribute('href'));
    try {
      const text = (await assetText(href)).replace(/url\(\s*(['"]?)(?!data:|https?:|#)([^'")]+)\1\s*\)/g, (_, q, u) => `url("${abs(new URL(u, href).href)}")`);
      const st = doc.createElement('style'); st.textContent = text; l.replaceWith(st);
    } catch { l.setAttribute('href', href); }
  }
  // images intégrées (60 max, 15 Mo en tout)
  const imgs = [...doc.querySelectorAll('img[src], img[data-src]')].slice(0, 60);
  let total = 0;
  for (const [i, im] of imgs.entries()) {
    onStep(`images ${i + 1}/${imgs.length}…`);
    const src = abs(im.getAttribute('src') || im.getAttribute('data-src'));
    im.removeAttribute('srcset'); im.removeAttribute('loading');
    if (!src || src.startsWith('data:') || total > 15 * 1024 * 1024) { if (src) im.setAttribute('src', src); continue; }
    try { const d = await assetDataUrl(src); total += d.length; im.setAttribute('src', d); } catch { im.setAttribute('src', src); }
  }
  doc.querySelectorAll('picture source').forEach((s) => s.remove());
  for (const a of doc.querySelectorAll('a[href]')) { const h = abs(a.getAttribute('href')); if (h) a.setAttribute('href', h); }
  // en-tête : d'où vient la copie
  const head = doc.head || doc.documentElement.insertBefore(doc.createElement('head'), doc.body);
  const baseEl = doc.createElement('base'); baseEl.href = base; head.prepend(baseEl);
  const meta = doc.createElement('meta'); meta.setAttribute('charset', 'utf-8'); head.prepend(meta);
  const bar = doc.createElement('div');
  bar.setAttribute('style', 'all:initial;display:block;position:sticky;top:0;z-index:2147483647;padding:8px 14px;background:#0b0b0d;color:#ededf0;font:13px/1.4 system-ui,sans-serif;border-bottom:1px solid #333');
  bar.textContent = `Archive World Intelligence · ${base} · enregistrée le ${new Date(page.at).toLocaleString('fr-FR')}`;
  doc.body?.prepend(bar);
  const title = (doc.querySelector('title')?.textContent || new URL(base).hostname).trim().replace(/\s+/g, ' ').slice(0, 120);
  return { html: `<!doctype html>\n${doc.documentElement.outerHTML}`, url: base, at: page.at, title };
}

/** Archive une page dans le coffre et renvoie { key, id, title, url }. */
async function archivePage(url, onStep) {
  const snap = await snapshotPage(url, onStep);
  onStep('chiffrement et enregistrement…');
  const file = new File([snap.html], `${safeName(snap.title)}.html`, { type: 'text/html' });
  const el = document.createElement('div');
  el.innerHTML = '<span class="job-pct"></span><span class="job-bar"><i></i></span>';
  const id = await upload({ file, el, tags: ['archive'], extra: { archive: { url: snap.url, at: snap.at, title: snap.title } } });
  const { key } = await api(`/api/files/${id}/key`, { method: 'POST' });
  return { key, id, title: snap.title, url: snap.url, at: snap.at };
}

/** Ouvre une archive : depuis une clé ARC-…, ou depuis un fichier du coffre. */
async function openArchive(src) {
  let x, key = null;
  if (typeof src === 'string') {
    key = src.trim();
    const info = await api(`/api/key/${encodeURIComponent(key)}`);
    const k = await importKey(info.fk);
    const meta = await openMeta(k, info.m);
    x = { id: info.id, name: meta.name, size: meta.size, stored: info.size, key: k, n: info.n, meta, enc: true, akey: key };
  } else x = src;
  const html = await (await decryptToBlob(x)).text();
  const a = x.meta?.archive || {};
  $('#av-title').textContent = a.title || x.name;
  $('#av-meta').innerHTML = `<span>${esc(a.url || '')}</span><span>archivée le ${a.at ? esc(new Date(a.at).toLocaleString('fr-FR')) : '?'}</span><span>${formatSize(x.size)}</span>`;
  const fr = $('#av-frame'); fr.src = `vue.html?n=${Date.now()}`; toVue(fr.contentWindow, { mode: 'archive', html });
  $('#av-orig').href = a.url || '#'; $('#av-orig').hidden = !a.url;
  if (!key && x.mine !== false) { try { key = (await api(`/api/files/${x.id}/key`, { method: 'POST' })).key; } catch {} }
  $('#av-key').textContent = key || ''; $('#av-copy').hidden = !key;
  $('#av-dl').onclick = () => saveBlob(new Blob([html], { type: 'text/html' }), x.name.endsWith('.html') ? x.name : `${x.name}.html`);
  const dlg = $('#arch-view'); if (!dlg.open) dlg.showModal();
}
$('#av-close').addEventListener('click', () => { $('#arch-view').close(); });
$('#arch-view').addEventListener('close', () => { $('#av-frame').src = 'about:blank'; });
$('#av-copy').addEventListener('click', () => navigator.clipboard.writeText($('#av-key').textContent).then(() => toast('Clé copiée'), () => {}));

$('#arch-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#arch-msg'), btn = e.target.querySelector('button'), res = $('#arch-res');
  btn.disabled = true; msg.className = 'msg'; res.hidden = true;
  try {
    const a = await archivePage($('#arch-url').value, (t) => { msg.textContent = `> ${t}`; });
    msg.textContent = '> page archivée ✓';
    const mine = fiches.filter((f) => f.mine);
    res.innerHTML = `<div class="arch-ok"><b>${esc(a.title)}</b><span class="muted">${esc(a.url)}</span>
      <div class="arch-key"><code>${esc(a.key)}</code><button class="btn small" data-ak="copy">copier</button><button class="btn small" data-ak="open">voir</button></div>
      ${mine.length ? `<div class="arch-key"><select data-ak-fiche aria-label="Fiche">${mine.map((f) => `<option value="${esc(f.uid)}">${esc(f.data.title || 'Sans titre')}</option>`).join('')}</select><button class="btn small primary" data-ak="add">ajouter à la fiche</button></div>` : ''}</div>`;
    res.dataset.key = a.key; res.hidden = false;
    $('#arch-url').value = '';
  } catch (err) { msg.className = 'msg err'; msg.textContent = `> ${err.message}`; }
  finally { btn.disabled = false; }
});
$('#arch-res').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-ak]'); if (!b) return;
  const key = $('#arch-res').dataset.key;
  if (b.dataset.ak === 'copy') navigator.clipboard.writeText(key).then(() => toast('Clé copiée'), () => {});
  if (b.dataset.ak === 'open') openArchive(key).catch((err) => toast(err.message));
  if (b.dataset.ak === 'add') {
    const uid = $('#arch-res [data-ak-fiche]').value;
    const f = fiches.find((x) => x.uid === uid); if (!f) return;
    setTab('fiches'); openFiche(uid);
    if (!fcur.sources.includes(key)) fcur.sources.push(key);
    markDirty(); await saveFiche();
  }
});
$('#arch-open-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#arch-open-msg'); msg.className = 'msg'; msg.textContent = '> ouverture…';
  try { await openArchive($('#arch-key').value); msg.textContent = ''; }
  catch (err) { msg.className = 'msg err'; msg.textContent = `> ${err.message}`; }
});

// ---------- carte des liens (graphe à forces, en SVG) ----------
const map = { nodes: [], edges: [], k: 1, tx: 0, ty: 0, raf: 0, drag: null, heat: 1 };
function drawMap() {
  const svg = $('#map-svg');
  const t = $('#fiche-type-f').value;
  const keep = fiches.filter((f) => !t || f.data.type === t);
  const old = new Map(map.nodes.map((n) => [n.uid, n]));
  const W = svg.clientWidth || 900, H = svg.clientHeight || 560;
  map.nodes = keep.map((f, i) => {
    const o = old.get(f.uid);
    const a = (i / Math.max(1, keep.length)) * Math.PI * 2;
    return { uid: f.uid, f, x: o?.x ?? W / 2 + Math.cos(a) * 160, y: o?.y ?? H / 2 + Math.sin(a) * 160, vx: 0, vy: 0 };
  });
  const idx = new Map(map.nodes.map((n, i) => [n.uid, i]));
  map.edges = [];
  for (const n of map.nodes) for (const l of n.f.data.links || []) if (idx.has(l.to)) map.edges.push({ a: idx.get(n.uid), b: idx.get(l.to), rel: l.rel || '' });
  for (const n of map.nodes) for (const r of n.f.data.relatives || []) {
    if (r.to && idx.has(r.to) && !map.edges.some((e) => e.a === idx.get(n.uid) && e.b === idx.get(r.to))) map.edges.push({ a: idx.get(n.uid), b: idx.get(r.to), rel: r.role || 'proche' });
  }
  $('#map-legend').innerHTML = Object.entries(FTYPES).filter(([k]) => keep.some((f) => f.data.type === k)).map(([, ty]) => `<span><i data-style="background:${ty.color}"></i>${ty.label}</span>`).join('');
  svg.innerHTML = keep.length ? `<g class="map-root"><g class="map-edges"></g><g class="map-nodes"></g></g>` : '<text x="50%" y="50%" text-anchor="middle" fill="#a98b90" font-size="14">Aucune fiche à afficher. Crée des fiches et lie-les entre elles.</text>';
  if (!keep.length) return;
  const eg = svg.querySelector('.map-edges'), ng = svg.querySelector('.map-nodes');
  for (const e of map.edges) {
    e.line = document.createElementNS(SVGNS, 'line'); e.line.setAttribute('class', 'map-edge'); eg.appendChild(e.line);
    if (e.rel) { e.text = document.createElementNS(SVGNS, 'text'); e.text.setAttribute('class', 'map-rel'); e.text.textContent = e.rel; eg.appendChild(e.text); }
  }
  for (const n of map.nodes) {
    const ty = ftype(n.f.data.type);
    const g = document.createElementNS(SVGNS, 'g');
    g.setAttribute('class', 'map-node'); g.dataset.uid = n.uid;
    const deg = map.edges.filter((e) => map.nodes[e.a] === n || map.nodes[e.b] === n).length;
    n.r = 18 + Math.min(14, deg * 3);
    g.innerHTML = `<circle class="halo" r="${n.r + 8}" fill="${ty.color}" fill-opacity=".12"/><circle r="${n.r}" fill="#160509" stroke="${ty.color}" stroke-width="2.5"/><text class="ini" text-anchor="middle" dy=".35em" fill="${ty.color}">${esc(initials(n.f.data))}</text><text class="lbl" text-anchor="middle" y="${n.r + 18}">${esc((n.f.data.title || 'Sans titre').slice(0, 28))}</text>`;
    ng.appendChild(g); n.g = g;
  }
  map.heat = 1;
  cancelAnimationFrame(map.raf);
  map.raf = requestAnimationFrame(mapTick);
}
function mapTick() {
  const svg = $('#map-svg');
  if ($('#fiche-map').hidden || !svg.isConnected) return;
  const W = svg.clientWidth || 900, H = svg.clientHeight || 560, N = map.nodes;
  if (map.heat > 0.02) {
    for (let i = 0; i < N.length; i++) for (let j = i + 1; j < N.length; j++) {
      const a = N[i], b = N[j]; let dx = b.x - a.x, dy = b.y - a.y; const d2 = dx * dx + dy * dy + 0.01, d = Math.sqrt(d2);
      const f = 2600 / d2; dx /= d; dy /= d;
      a.vx -= dx * f; a.vy -= dy * f; b.vx += dx * f; b.vy += dy * f;
    }
    for (const e of map.edges) {
      const a = N[e.a], b = N[e.b]; const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1;
      const f = (d - 210) * 0.012; a.vx += (dx / d) * f; a.vy += (dy / d) * f; b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
    }
    for (const n of N) {
      n.vx += (W / 2 - n.x) * 0.0025; n.vy += (H / 2 - n.y) * 0.0025;
      if (map.drag?.n === n) { n.vx = n.vy = 0; continue; }
      n.x += Math.max(-12, Math.min(12, n.vx * map.heat)); n.y += Math.max(-12, Math.min(12, n.vy * map.heat));
      n.vx *= 0.82; n.vy *= 0.82;
    }
    map.heat *= 0.992;
  }
  for (const e of map.edges) {
    const a = N[e.a], b = N[e.b];
    e.line.setAttribute('x1', a.x); e.line.setAttribute('y1', a.y); e.line.setAttribute('x2', b.x); e.line.setAttribute('y2', b.y);
    if (e.text) { e.text.setAttribute('x', (a.x + b.x) / 2); e.text.setAttribute('y', (a.y + b.y) / 2 + 4); }
  }
  for (const n of N) n.g.setAttribute('transform', `translate(${n.x.toFixed(1)} ${n.y.toFixed(1)})`);
  svg.querySelector('.map-root')?.setAttribute('transform', `translate(${map.tx} ${map.ty}) scale(${map.k})`);
  map.raf = requestAnimationFrame(mapTick);
}
{
  const svg = $('#map-svg');
  const pt = (e) => ({ x: (e.offsetX - map.tx) / map.k, y: (e.offsetY - map.ty) / map.k });
  svg.addEventListener('pointerdown', (e) => {
    const g = e.target.closest('.map-node');
    const n = g && map.nodes.find((x) => x.uid === g.dataset.uid);
    map.drag = n ? { n, moved: false } : { pan: true, x: e.offsetX - map.tx, y: e.offsetY - map.ty };
    svg.setPointerCapture(e.pointerId); map.heat = Math.max(map.heat, 0.4);
  });
  svg.addEventListener('pointermove', (e) => {
    if (!map.drag) {
      const g = e.target.closest('.map-node');
      for (const n of map.nodes) n.g.classList.toggle('hl', !!g && (n.uid === g.dataset.uid || map.edges.some((ed) => (map.nodes[ed.a].uid === g.dataset.uid && map.nodes[ed.b] === n) || (map.nodes[ed.b].uid === g.dataset.uid && map.nodes[ed.a] === n))));
      return;
    }
    if (map.drag.pan) { map.tx = e.offsetX - map.drag.x; map.ty = e.offsetY - map.drag.y; return; }
    const p = pt(e); map.drag.n.x = p.x; map.drag.n.y = p.y; map.drag.moved = true; map.heat = Math.max(map.heat, 0.3);
  });
  svg.addEventListener('pointerup', () => {
    const d = map.drag; map.drag = null;
    if (d?.n && !d.moved) openFiche(d.n.uid);
  });
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const k = Math.min(3, Math.max(0.3, map.k * (e.deltaY < 0 ? 1.12 : 0.89)));
    map.tx = e.offsetX - ((e.offsetX - map.tx) / map.k) * k; map.ty = e.offsetY - ((e.offsetY - map.ty) / map.k) * k; map.k = k;
  }, { passive: false });
}

// ---------- recherche centrale ----------
const DETECT = [
  ['cve', /^CVE-\d{4}-\d{4,7}$/i, 'Vulnérabilité'],
  ['email', /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i, 'Email'],
  ['ip', /^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:]+:[0-9a-f:]+$/i, 'Adresse IP'],
  ['url', /^https?:\/\//i, 'URL'],
  ['domaine', /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i, 'Domaine'],
  ['telephone', /^\+?[\d\s().-]{8,}$/, 'Téléphone'],
  ['pseudo', /^@?[\w.-]{2,32}$/, 'Pseudo'],
  ['nom', /\s/, 'Nom / texte'],
];
const detect = (q) => DETECT.find(([, re]) => re.test(q)) || ['nom', null, 'Texte'];
/** Outils proposés selon le type : [id outil, valeurs pré-remplies]. */
function toolsFor(kind, q) {
  const host = (() => { try { return new URL(q).host; } catch { return q; } })();
  const user = q.replace(/^@/, '');
  return {
    email: [['email', { q }], ['user', { q: q.split('@')[0] }], ['dorks', { exact: q }], ['mailsec', { q: q.split('@')[1] }], ['dns', { q: q.split('@')[1] }]],
    ip: [['ip', { q }], ['ptr', { q }], ['whois', { q }]],
    url: [['urlcheck', { q }], ['sechead', { q }], ['http', { q }], ['wayback', { q }], ['whois', { q: host }], ['revimg', { q }]],
    domaine: [['dns', { q }], ['whois', { q }], ['sechead', { q }], ['mailsec', { q }], ['certs', { q }], ['subs', { q }], ['wayback', { q }]],
    telephone: [['phone', { q }], ['dorks', { exact: q.replace(/[\s().-]/g, '') }]],
    pseudo: [['user', { q: user }], ['dorks', { exact: user }]],
    cve: [['cve', { q }]],
    nom: [['dorks', { exact: q }], ['company', { q }], ['user', { q: q.toLowerCase().replace(/\s+/g, '') }]],
  }[kind] || [];
}
$('#omni-ex').innerHTML = ['exemple.com', '8.8.8.8', 'contact@exemple.com', '@pseudo'].map((x) => `<button class="chip" data-ex="${esc(x)}">${esc(x)}</button>`).join('');
$('#omni-ex').addEventListener('click', (e) => { const b = e.target.closest('[data-ex]'); if (b) { $('#omni').value = b.dataset.ex; omniSearch(); } });
$('#omni').addEventListener('input', () => {
  const q = $('#omni').value.trim(), t = $('#omni-type');
  t.hidden = !q; if (q) t.textContent = detect(q)[2];
});
$('#omni-form').addEventListener('submit', (e) => { e.preventDefault(); omniSearch(); });

function omniSearch() {
  const q = $('#omni').value.trim();
  if (!q) return;
  const [kind, , label] = detect(q);
  $('#omni-type').hidden = false; $('#omni-type').textContent = label;
  $('#omni-results').hidden = false;
  const words = norm(q.replace(/^@/, '')).split(/\s+/).filter(Boolean);
  const fm = fiches.filter((f) => words.every((w) => ficheText(f.data).includes(w)));
  $('#res-fiches').innerHTML = fm.slice(0, 8).map((f) => resFiche(f)).join('') || '<p class="muted">Aucune fiche ne correspond.</p>';
  const fl = files.filter((x) => !isFiche(x) && words.every((w) => norm(`${x.name} ${(x.tags || []).join(' ')}`).includes(w)));
  $('#res-files').innerHTML = fl.slice(0, 8).map((x) => resFile(x)).join('') || '<p class="muted">Aucun fichier ne correspond.</p>';
  $('#res-new-fiche').dataset.q = q; $('#res-new-fiche').dataset.kind = kind;
  const allowed = (id) => { const i = TOOLS.findIndex((t) => t.id === id); return me?.tools == null || i < me.tools; };
  $('#res-tools').innerHTML = toolsFor(kind, q).map(([id, vals], i) => {
    const t = TOOLS.find((x) => x.id === id); if (!t) return '';
    const shown = Object.values(vals).join(' ');
    return `<article class="res-tool${allowed(id) ? '' : ' locked'}" data-rt="${i}">
      <div class="rt-head"><b>${esc(t.title)}</b><code>${esc(shown)}</code>${allowed(id) ? `<button class="btn small" data-run="${i}">lancer</button>` : '<span class="lockpill">🔒 Pro</span>'}</div>
      <div class="out" aria-live="polite"></div>
    </article>`;
  }).join('') || '<p class="muted">Pas d\'outil automatique pour ce type : essaie l\'onglet OSINT.</p>';
  $('#res-tools').dataset.kind = kind; $('#res-tools').dataset.q = q;
  drawOsintUsage();
  $('#omni-results').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' });
}
const resFiche = (f) => `<button class="res-item" data-open-fiche="${esc(f.uid)}"><span class="fi-ava sm" data-style="--c:${ftype(f.data.type).color}">${esc(initials(f.data))}</span><span><b>${esc(f.data.title || 'Sans titre')}</b><small>${esc(ftype(f.data.type).label)}${f.pub ? ' · 🌐' : ''}</small></span></button>`;
const resFile = (x) => `<button class="res-item" data-open-file="${x.id}"><span class="cat">${CATEGORIES[categoryOf(x)].tag}</span><span><b>${esc(x.name)}</b><small>${formatSize(x.size)} · ${fmtDate(x.created)}</small></span></button>`;

async function runResTool(i) {
  const art = $(`#res-tools [data-rt="${i}"]`); if (!art || art.classList.contains('locked')) return;
  const [id, vals] = toolsFor($('#res-tools').dataset.kind, $('#res-tools').dataset.q)[i];
  const t = TOOLS.find((x) => x.id === id), out = art.querySelector('.out');
  const full = Object.fromEntries(t.inputs.map((inp) => [inp.name, vals[inp.name] ?? '']));
  out.innerHTML = '<p class="muted blink">&gt; requête en cours…</p>';
  try {
    if (!t.local) { const u = await api('/api/usage/osint', { method: 'POST' }); if (me) { me.osint.used = u.used; drawOsintUsage(); } }
    out.innerHTML = await t.run(full, toolCtx);
  } catch (err) { out.innerHTML = `<p class="err">&gt; ${esc(err.message)}</p>`; }
}
$('#res-tools').addEventListener('click', (e) => { const b = e.target.closest('[data-run]'); if (b) runResTool(+b.dataset.run); });
$('#res-run-all').addEventListener('click', async () => { for (const b of document.querySelectorAll('#res-tools [data-run]')) await runResTool(+b.dataset.run); });
$('#res-new-fiche').addEventListener('click', (e) => {
  const q = e.target.dataset.q, kind = e.target.dataset.kind;
  const type = { email: 'email', ip: 'domaine', url: 'domaine', domaine: 'domaine', telephone: 'telephone', pseudo: 'pseudo' }[kind] || 'personne';
  const seed = newFiche({ type, title: q.replace(/^@/, '') });
  if (kind === 'email') seed.fields.unshift({ k: 'Email', v: q });
  if (kind === 'telephone') seed.fields.unshift({ k: 'Numéro', v: q });
  setTab('fiches'); openFiche(null, seed); fdirty = true; drawFicheEditor();
});
document.querySelector('#tab-home').addEventListener('click', (e) => {
  const f = e.target.closest('[data-open-fiche]'); if (f) { setTab('fiches'); return openFiche(f.dataset.openFiche); }
  const x = e.target.closest('[data-open-file]'); if (x) return openPreview(Number(x.dataset.openFile));
  const t = e.target.closest('[data-goto-tab]'); if (t) return setTab(t.dataset.gotoTab);
  if (e.target.closest('[data-open-chat]')) document.querySelector('.chat-fab')?.click();
});
function drawRecent() {
  $('#recent-fiches').innerHTML = fiches.slice(0, 5).map(resFiche).join('') || '<p class="muted">Pas encore de fiche.</p>';
  const fl = files.filter((x) => !isFiche(x)).sort((a, b) => new Date(b.created) - new Date(a.created));
  $('#recent-files').innerHTML = fl.slice(0, 5).map(resFile).join('') || '<p class="muted">Pas encore de fichier.</p>';
  $('#mod-files').textContent = `${fl.length} fichier${fl.length > 1 ? 's' : ''} chiffré${fl.length > 1 ? 's' : ''}`;
}

// ---------- data ----------
// Graphiques en HTML (barres fines, extrémité arrondie, une seule série = une seule couleur, pas de légende),
// infobulle au survol, et un tableau pour chaque graphique.
let dview = 'stats';
const tip = $('#dv-tip');
document.addEventListener('pointermove', (e) => {
  const t = e.target.closest?.('[data-tip]');
  if (!t) { tip.hidden = true; return; }
  tip.textContent = t.dataset.tip; tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = `${Math.min(innerWidth - w - 8, e.clientX + 14)}px`;
  tip.style.top = `${Math.max(8, e.clientY - h - 12)}px`;
}, { passive: true });

function hbars(el, rows, fmt = (v) => String(v), empty = 'Rien à afficher pour l\'instant.') {
  const max = Math.max(1, ...rows.map((r) => r.value));
  el.innerHTML = rows.length ? rows.map((r) => `
    <div class="hb" data-tip="${esc(`${r.label} : ${fmt(r.value)}`)}">
      <span class="hb-l">${esc(r.label)}</span>
      <span class="hb-track"><i data-style="width:${Math.max(1.5, (r.value / max) * 100).toFixed(1)}%"></i></span>
      <span class="hb-v">${esc(fmt(r.value))}</span>
    </div>`).join('') : `<p class="muted">${empty}</p>`;
}
function cols(el, rows, fmt = (v) => String(v)) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const peak = rows.reduce((a, r, i) => (r.value > rows[a].value ? i : a), 0);
  // 85 % de la hauteur au maximum : la valeur du pic s'affiche au-dessus de sa barre
  el.innerHTML = `<div class="cols-plot">${rows.map((r, i) => {
    const h = r.value ? Math.max(2, (r.value / max) * 85) : 0;
    return `<div class="col" data-tip="${esc(`${r.label} : ${fmt(r.value)}`)}">
      ${i === peak && r.value ? `<span class="col-v" data-style="bottom:calc(${h.toFixed(1)}% + 6px)">${esc(fmt(r.value))}</span>` : ''}
      <i data-style="height:${h.toFixed(1)}%"></i>
    </div>`;
  }).join('')}</div>
    <div class="cols-x">${rows.map((r, i) => `<span>${i % Math.ceil(rows.length / 12) === 0 ? esc(r.short || r.label) : ''}</span>`).join('')}</div>`;
}
const table = (el, head, rows) => { el.innerHTML = `<table class="tbl"><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`; };
const tiles = (el, items) => { el.innerHTML = items.map(([l, v, s]) => `<div class="kpi"><span class="kpi-l">${esc(l)}</span><b>${esc(v)}</b><span class="kpi-s">${esc(s || '')}</span></div>`).join(''); };
const nf = (n) => n.toLocaleString('fr-FR');
const compact = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1).replace('.', ',')} Md` : n >= 1e6 ? `${(n / 1e6).toFixed(1).replace('.', ',')} M` : n >= 1e3 ? `${Math.round(n / 1e3)} k` : String(n));

function setDView(v) {
  dview = v;
  for (const b of document.querySelectorAll('[data-dview]')) b.setAttribute('aria-selected', String(b.dataset.dview === v));
  for (const k of ['stats', 'breaches', 'pwd']) $(`#dv-${k}`).hidden = k !== v;
  if (v === 'stats') drawStats();
  if (v === 'breaches') loadBreaches();
  if (v === 'pwd') setTimeout(() => $('#pwd-in').focus(), 0);
}
document.querySelectorAll('[data-dview]').forEach((b) => b.addEventListener('click', () => setDView(b.dataset.dview)));

function drawStats() {
  const pf = files.filter((x) => !isFiche(x) && !x.broken);
  const mine = pf.filter((x) => x.mine);
  tiles($('#dv-tiles'), [
    ['Fichiers visibles', nf(pf.length), `${formatSize(pf.reduce((a, x) => a + x.size, 0))}`],
    ['Fiches', nf(fiches.length), `${fiches.filter((f) => f.own).length} à toi`],
    ['Liens entre fiches', nf(fiches.reduce((a, f) => a + (f.data.links || []).length, 0)), 'sur la carte'],
    ['Publiés par toi', nf(mine.filter((x) => x.pub).length + fiches.filter((f) => f.own && f.pub).length), 'fichiers + fiches'],
  ]);
  // espace par catégorie
  const byCat = {};
  for (const x of pf) { const c = CATEGORIES[categoryOf(x)].label; byCat[c] = (byCat[c] || 0) + x.size; }
  const space = Object.entries(byCat).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  hbars($('#ch-space'), space, formatSize, 'Aucun fichier pour l\'instant.');
  table($('#tb-space'), ['Type', 'Espace', 'Fichiers'], space.map((r) => [r.label, formatSize(r.value), String(pf.filter((x) => CATEGORIES[categoryOf(x)].label === r.label).length)]));
  // fiches par type
  const byT = {};
  for (const f of fiches) { const l = ftype(f.data.type).label; byT[l] = (byT[l] || 0) + 1; }
  const ft = Object.entries(byT).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  hbars($('#ch-fiches'), ft, nf, 'Aucune fiche pour l\'instant.');
  table($('#tb-fiches'), ['Type', 'Fiches'], ft.map((r) => [r.label, String(r.value)]));
  // ajouts par mois (12 mois glissants)
  const now = new Date(), months = [];
  for (let i = 11; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); months.push({ key: `${d.getFullYear()}-${d.getMonth()}`, label: d.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }), short: d.toLocaleDateString('fr-FR', { month: 'short' }), value: 0 }); }
  const bump = (t) => { const d = new Date(t); const m = months.find((x) => x.key === `${d.getFullYear()}-${d.getMonth()}`); if (m) m.value++; };
  for (const x of pf) bump(x.created);
  for (const f of fiches) bump(f.data.created || f.created);
  cols($('#ch-months'), months, (v) => `${v} ajout${v > 1 ? 's' : ''}`);
  table($('#tb-months'), ['Mois', 'Ajouts'], months.map((m) => [m.label, String(m.value)]));
  // fiches les plus connectées (liens sortants + entrants)
  const deg = new Map(fiches.map((f) => [f.uid, 0]));
  for (const f of fiches) for (const l of f.data.links || []) { deg.set(f.uid, (deg.get(f.uid) || 0) + 1); if (deg.has(l.to)) deg.set(l.to, deg.get(l.to) + 1); }
  const lk = fiches.map((f) => ({ label: f.data.title || 'Sans titre', value: deg.get(f.uid) || 0 })).filter((r) => r.value).sort((a, b) => b.value - a.value).slice(0, 8);
  hbars($('#ch-links'), lk, (v) => `${v} lien${v > 1 ? 's' : ''}`, 'Aucun lien entre fiches pour l\'instant.');
  table($('#tb-links'), ['Fiche', 'Liens'], lk.map((r) => [r.label, String(r.value)]));
  // tags
  const tg = {};
  for (const x of pf) for (const t of x.tags || []) tg[t] = (tg[t] || 0) + 1;
  for (const f of fiches) for (const t of f.data.tags || []) tg[t] = (tg[t] || 0) + 1;
  const tags = Object.entries(tg).map(([label, value]) => ({ label: `#${label}`, value })).sort((a, b) => b.value - a.value).slice(0, 8);
  hbars($('#ch-tags'), tags, nf, 'Aucun tag pour l\'instant.');
  table($('#tb-tags'), ['Tag', 'Utilisations'], tags.map((r) => [r.label, String(r.value)]));
}

// ---------- fuites connues (catalogue public) ----------
let breachesData = null, breachesLoading = null;
async function loadBreaches() {
  if (breachesData) return drawBreaches();
  $('#br-list').innerHTML = '<p class="muted blink">&gt; chargement du catalogue…</p>';
  breachesLoading ||= api('/api/data/breaches').then((d) => { breachesData = d; }).catch((err) => { $('#br-list').innerHTML = `<p class="err">&gt; ${esc(err.message)}</p>`; }).finally(() => { breachesLoading = null; });
  await breachesLoading;
  if (breachesData) drawBreaches();
}
const DC_FR = { 'Email addresses': 'emails', Passwords: 'mots de passe', Usernames: 'pseudos', Names: 'noms', 'Phone numbers': 'téléphones', 'IP addresses': 'adresses IP', 'Physical addresses': 'adresses postales', 'Dates of birth': 'dates de naissance', Genders: 'genres', 'Geographic locations': 'localisations', 'Credit cards': 'cartes bancaires', 'Social media profiles': 'profils sociaux', 'Job titles': 'postes', Employers: 'employeurs', 'Website activity': 'activité sur le site', 'Password hints': 'indices de mot de passe', 'Security questions and answers': 'questions de sécurité', 'Device information': 'appareils', 'Purchases': 'achats', 'Partial credit card data': 'cartes bancaires (partiel)', 'Bank account numbers': 'comptes bancaires', 'Government issued IDs': 'pièces d\'identité' };
const dc = (c) => DC_FR[c] || c.toLowerCase();
function drawBreaches() {
  const q = norm($('#br-q').value.trim()), clean = $('#br-clean').checked, sort = $('#br-sort').value;
  let list = breachesData.filter((b) => (!clean || (b.verified && !b.spam && !b.fabricated)) && (!q || norm(`${b.title} ${b.name} ${b.domain}`).includes(q)));
  list.sort(sort === 'count' ? (a, b) => b.count - a.count : sort === 'name' ? (a, b) => a.title.localeCompare(b.title) : (a, b) => b.date.localeCompare(a.date));
  const total = list.reduce((a, b) => a + b.count, 0);
  const withPwd = list.filter((b) => b.classes.includes('Passwords')).length;
  tiles($('#br-tiles'), [
    ['Fuites', nf(list.length), q ? 'correspondant à la recherche' : 'dans le catalogue'],
    ['Comptes touchés', compact(total), 'cumulés'],
    ['Avec mots de passe', nf(withPwd), list.length ? `${Math.round((withPwd / list.length) * 100)} % des fuites` : ''],
    ['Plus récente', list.length ? new Date([...list].sort((a, b) => b.date.localeCompare(a.date))[0].date).toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' }) : '—', 'date de la fuite'],
  ]);
  const yrs = {};
  for (const b of list) { const y = b.date.slice(0, 4); yrs[y] = (yrs[y] || 0) + 1; }
  const ys = Object.keys(yrs).sort();
  const span = ys.length ? Array.from({ length: +ys.at(-1) - +ys[0] + 1 }, (_, i) => String(+ys[0] + i)) : [];
  cols($('#ch-years'), span.map((y) => ({ label: y, short: `'${y.slice(2)}`, value: yrs[y] || 0 })), (v) => `${v} fuite${v > 1 ? 's' : ''}`);
  $('#br-info').innerHTML = `<b>${nf(list.length)}</b> fuite${list.length > 1 ? 's' : ''}${list.length > 60 ? ' · 60 premières affichées, affine la recherche' : ''}`;
  $('#br-list').innerHTML = list.slice(0, 60).map((b) => `
    <article class="br">
      <div class="br-head"><b>${esc(b.title)}</b>${b.domain ? `<code>${esc(b.domain)}</code>` : ''}<span class="br-count">${compact(b.count)} comptes</span></div>
      <div class="br-meta">fuite du ${new Date(b.date).toLocaleDateString('fr-FR', { dateStyle: 'long' })}${b.verified ? ' · vérifiée' : ' · non vérifiée'}</div>
      <p>${esc(b.desc)}</p>
      <div class="br-classes">${b.classes.map((c) => `<span class="${c === 'Passwords' || /credit|bank|government/i.test(c) ? 'hot' : ''}">${esc(dc(c))}</span>`).join('')}</div>
    </article>`).join('') || '<p class="empty">Aucune fuite connue ne correspond. Bonne nouvelle, si c\'était ton service.</p>';
}
let brT;
$('#br-q').addEventListener('input', () => { clearTimeout(brT); brT = setTimeout(() => breachesData && drawBreaches(), 120); });
$('#br-sort').addEventListener('change', () => breachesData && drawBreaches());
$('#br-clean').addEventListener('change', () => breachesData && drawBreaches());

// ---------- mot de passe compromis ? (k-anonymat) ----------
$('#pwd-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = $('#pwd-in').value, out = $('#pwd-out');
  if (!pw) return;
  out.innerHTML = '<p class="muted blink">&gt; vérification…</p>';
  try {
    const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(pw)))].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    const prefix = hex.slice(0, 5), suffix = hex.slice(5);
    const r = await fetch(`${window.PWNED_API || 'https://api.pwnedpasswords.com'}/range/${prefix}`, { headers: { 'Add-Padding': 'true' } });
    if (!r.ok) throw new Error(`Service indisponible (${r.status})`);
    const line = (await r.text()).split('\n').find((l) => l.split(':')[0].trim() === suffix);
    const n = line ? Number(line.split(':')[1]) : 0;
    out.innerHTML = n
      ? `<div class="pwd-bad"><b>⚠ Compromis</b><p>Ce mot de passe apparaît <b>${nf(n)} fois</b> dans des fuites connues. Ne l'utilise plus nulle part et change-le là où il sert.</p></div>`
      : '<div class="pwd-ok"><b>✓ Introuvable dans les fuites connues</b><p>Bon signe, mais ce n\'est pas une garantie de solidité : préfère une phrase longue et unique par site.</p></div>';
  } catch (err) { out.innerHTML = `<p class="err">&gt; ${esc(err.message)}</p>`; }
  finally { $('#pwd-in').value = ''; }
});

// ---------- applications ----------
function drawApps() {
  const box = $('#apps');
  if (box.childElementCount) return;
  box.innerHTML = APPS.map((a) => `
    <article class="app-card" data-style="--glyph:'${a.glyph}'">
      <div class="app-top"><span class="app-ico" aria-hidden="true">${a.glyph}</span><div><h3>${esc(a.name)}</h3><span class="app-host">${esc(new URL(a.url).host)}</span></div></div>
      <p>${esc(a.desc)}</p>
      <div class="app-tags">${a.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>
      <div class="app-actions">
        ${a.embed ? `<button class="btn small primary" data-app="${a.id}">Ouvrir ici</button>` : ''}
        <a class="btn small" href="${esc(a.url)}" target="_blank" rel="noopener">Nouvel onglet ↗</a>
      </div>
    </article>`).join('');
}
$('#apps').addEventListener('click', (e) => {
  const b = e.target.closest('[data-app]'); if (!b) return;
  const a = APPS.find((x) => x.id === b.dataset.app);
  $('#app-frame-title').textContent = a.name;
  $('#app-frame-out').href = a.url;
  $('#app-frame-el').src = a.url;
  $('#app-frame').hidden = false;
  $('#app-frame').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
});
$('#app-frame-close').addEventListener('click', () => { $('#app-frame').hidden = true; $('#app-frame-el').src = 'about:blank'; });

// ---------- mon compte ----------
function drawAccount() {
  const box = $('#account');
  if (!me) { box.innerHTML = ''; return; }
  const lim = (v, f) => (v == null ? 'illimité' : f(v));
  const pct = me.quota ? Math.min(100, (me.used / me.quota) * 100) : 0;
  const acc = me.account;
  const ident = acc
    ? [['Pseudo', acc.name || 'pas encore relié (/lier sur le bot)'], ['Discord', acc.discord ? 'relié' : 'non relié'], ['Compte', acc.id]]
    : [['Connexion', 'pass seul (ancien accès) : crée un compte et attache ce pass avec /forfait pour garder tes fichiers']];
  const rows = me.owner
    ? [...ident, ['Statut', 'Owner : accès complet, tous les fichiers']]
    : [
      ...ident,
      ['Niveau', me.nopass ? `${me.label} (gratuit) · /acheter puis /forfait pour passer à Pro ou Ultime` : me.label],
      ['Fin du pass', me.nopass ? 'gratuit, sans fin' : me.expires ? `${new Date(me.expires * 1000).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' })} (dans ${fmtLeftDays(me.expires)})` : 'à vie'],
      ['Espace', `${formatSize(me.used)} sur ${formatSize(me.quota)}`],
      ['Recherches OSINT', `${me.osint.used} aujourd'hui · ${lim(me.osint.limit, (v) => `${v} par jour`)}`],
      ['Outils OSINT', me.tools == null ? 'tous' : `${me.tools} sur ${TOOLS.length}`],
    ];
  const sync = acc
    ? `<section class="acc-card acc-wide sync ${acc.discord ? 'ok' : 'warn'}"><h3>${acc.discord ? '☁ Tes données suivent ton compte' : '⚠ Compte pas encore relié à Discord'}</h3>
        <p>${acc.discord
    ? 'Fichiers, fiches, archives et surveillances sont rangés (chiffrés) sur ton compte, pas dans ce navigateur : sur n\'importe quel appareil, ta clé suffit pour tout retrouver. Clé perdue ? <code>/cle</code> sur le bot t\'en redonne une, rien n\'est perdu.'
    : 'Tes données sont bien sur ton compte, mais <b>si tu perds ta clé sans l\'avoir relié, tout est perdu</b> : personne ne peut te la redonner. Relie-le maintenant : <code>/lier</code> sur le bot avec ta clé.'}</p></section>`
    : '<section class="acc-card acc-wide sync warn"><h3>⚠ Connexion avec un pass seul</h3><p>Crée un compte (clé AXK-…) puis attache ce pass avec <code>/forfait</code> : tes fichiers et fiches suivront ton compte et pourront être récupérés avec <code>/cle</code>.</p></section>';
  box.innerHTML = `${sync}
    <section class="acc-card acc-hero tier-${esc(me.tier)}">
      <div><span class="acc-k">${acc?.name ? esc(acc.name) : 'Ton compte'}</span><h2>${esc(me.label)}</h2><p>${me.owner ? 'Tu gères les pass avec /pass sur le bot.' : me.nopass ? 'Gratuit, sans limite de durée. Pro ou Ultime : /forfait sur le bot avec un pass.' : me.expires ? `Valable encore ${fmtLeftDays(me.expires)}.` : 'Valable à vie.'}</p></div>
      ${me.quota ? `<div class="ring" data-style="--p:${pct.toFixed(1)}"><b>${Math.round(pct)} %</b><span>espace</span></div>` : ''}
    </section>
    <section class="acc-card"><h3>Détails</h3><dl class="acc-dl">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></section>
    <section class="acc-card"><h3>Synchronisation avec le bot</h3>
      <p class="muted"><code>/lier</code> : relie ta clé à ton Discord (ton pseudo s'affiche ici) · <code>/forfait</code> : attache un pass acheté, ou passe à un autre forfait · <code>/cle</code> : nouvelle clé si elle est perdue ou volée (l'ancienne est coupée, fichiers et forfait restent) · <code>/compte</code> : ton abonnement.</p>
      <div class="acc-actions"><a class="btn small primary" href="${esc(shop?.discord || '#tarifs')}" ${shop?.discord ? 'target="_blank" rel="noopener"' : ''}>Ouvrir Discord ↗</a><button class="btn small" data-goto-tab="osint">Outils OSINT</button></div>
    </section>
    <section class="acc-card"><h3>Sécurité</h3>
      <p class="muted">Tes fichiers sont chiffrés dans ton navigateur avant l'envoi. Session : ${session?.remember ? 'gardée sur cet appareil (24 h max)' : 'oubliée à la fermeture de l\'onglet'}. Clé perdue ou volée ? <code>/cle</code> sur le bot.</p>
      <div class="acc-actions"><button class="btn small" data-logout>Se déconnecter</button></div>
    </section>
    ${acc ? settingsCard() + referralCard() : ''}`;
}
$('#account').addEventListener('change', async (e) => {
  const t = e.target.closest('[data-set]'); if (!t) return;
  t.disabled = true;
  try {
    me.settings = await api('/api/settings', { method: 'POST', body: JSON.stringify({ [t.dataset.set]: t.checked }) });
    toast(t.dataset.set === 'a2f' ? (t.checked ? '🛡 A2F activée : la prochaine connexion se confirmera dans tes MP Discord' : 'A2F désactivée') : 'Réglage enregistré');
  } catch (err) { t.checked = !t.checked; toast(err.message); }
  finally { t.disabled = false; }
});
$('#account').addEventListener('click', (e) => {
  const cp = e.target.closest('[data-copyref]');
  if (cp) navigator.clipboard.writeText(cp.dataset.copyref).then(() => toast('Lien copié'), () => toast(cp.dataset.copyref));
  if (e.target.closest('[data-logout]')) logout();
  const t = e.target.closest('[data-goto-tab]'); if (t) setTab(t.dataset.gotoTab);
});

// ---------- surveillance (onglet Outils) ----------
let watchKinds = null, watches = [];
const WATCH_PH = { page: 'https://exemple.com/page', dns: 'exemple.com', cert: 'exemple.com', cve: 'mot-clé (ex : wordpress, fortinet)' };
const ago = (t) => {
  if (!t) return 'jamais';
  const s = Math.floor(Date.now() / 1000) - t;
  return s < 60 ? 'à l\'instant' : s < 3600 ? `il y a ${Math.floor(s / 60)} min` : s < 86400 ? `il y a ${Math.floor(s / 3600)} h` : `il y a ${Math.floor(s / 86400)} j`;
};
async function loadWatches() {
  if (!me?.account) { $('#watch-list').innerHTML = '<p class="muted">La surveillance est liée à un compte : crée-en un (clé AXK-…).</p>'; $('#watch-form').hidden = true; return; }
  $('#watch-form').hidden = false;
  try {
    const d = await api('/api/watches');
    watches = d.list;
    if (!watchKinds) {
      watchKinds = d.kinds;
      const sel = $('#watch-form [name=kind]');
      sel.innerHTML = Object.entries(d.kinds).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('');
      sel.addEventListener('change', () => { $('#watch-form [name=target]').placeholder = WATCH_PH[sel.value]; });
    }
    drawWatches();
  } catch (err) { $('#watch-list').innerHTML = `<p class="muted">${esc(err.message)}</p>`; }
}
function drawWatches() {
  const lim = me?.watches;
  $('#watch-count').textContent = `${watches.length}${lim != null ? ` / ${lim}` : ''}`;
  $('#watch-list').innerHTML = watches.length ? watches.map((w) => `<article class="watch-item${w.error ? ' err' : ''}">
      <span class="watch-kind">${esc(watchKinds?.[w.kind] || w.kind)}</span>
      <div class="watch-main"><b>${esc(w.label || w.target)}</b>${w.label ? `<code>${esc(w.target)}</code>` : ''}
        <p class="muted">${w.error ? `⚠ ${esc(w.error)}` : esc(w.summary || '')}</p></div>
      <div class="watch-meta"><span>vérifié ${ago(w.checked)}</span><span class="${w.changed ? 'chg' : ''}">${w.changed ? `changé ${ago(w.changed)}` : 'aucun changement'}</span></div>
      <div class="watch-act"><button class="btn small" data-wcheck="${w.id}">vérifier</button><button class="icon" data-wdel="${w.id}" aria-label="Arrêter de surveiller">×</button></div>
    </article>`).join('') : '<p class="muted watch-empty">Rien de surveillé. Exemples : la page d\'un profil, les DNS d\'un domaine (changement d\'hébergeur, de mails), les nouveaux certificats d\'un domaine (nouveaux sous-domaines), les nouvelles CVE sur un logiciel.</p>';
}
$('#watch-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, btn = f.querySelector('button'), msg = $('#watch-msg');
  btn.disabled = true; msg.className = 'msg'; msg.textContent = '> première vérification…';
  try {
    const w = await api('/api/watches', { method: 'POST', body: JSON.stringify({ kind: f.kind.value, target: f.target.value, label: f.label.value }) });
    watches.unshift(w); drawWatches();
    msg.textContent = w.error ? `> ajouté, mais la première vérification a échoué : ${w.error}` : '> surveillance active : état de référence enregistré';
    f.target.value = ''; f.label.value = '';
  } catch (err) { msg.className = 'msg err'; msg.textContent = `> ${err.message}`; }
  finally { btn.disabled = false; }
});
$('#watch-list').addEventListener('click', async (e) => {
  const c = e.target.closest('[data-wcheck]'), d = e.target.closest('[data-wdel]');
  if (c) {
    c.disabled = true; c.textContent = '…';
    try {
      const w = await api(`/api/watches/${c.dataset.wcheck}/check`, { method: 'POST', body: '{}' });
      watches = watches.map((x) => (x.id === w.id ? w : x)); drawWatches();
      toast(w.change ? `Changement : ${w.change}` : w.error ? `Erreur : ${w.error}` : 'Aucun changement');
    } catch (err) { toast(err.message); c.disabled = false; c.textContent = 'vérifier'; }
  }
  if (d) {
    await api(`/api/watches/${d.dataset.wdel}`, { method: 'DELETE' }).catch((err) => toast(err.message));
    watches = watches.filter((x) => x.id !== d.dataset.wdel); drawWatches();
  }
});

// ---------- panneau owner ----------
const adm = { passes: [], users: [], promos: [], stats: null, offers: null };
const tierName = (k) => ({ basique: 'Basique', pro: 'Pro', ultime: 'Ultime', owner: 'Owner' }[k] || k);
const fdate = (t) => (t ? new Date(t * 1000).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: '2-digit' }) : '—');
async function loadAdmin() {
  if (!me?.owner) return;
  $('#adm-kpis').innerHTML = '<p class="muted">chargement…</p>';
  try {
    [adm.stats, adm.passes, adm.users, adm.promos, adm.offers] = await Promise.all(['stats', 'passes', 'users', 'promos', 'offers'].map((x) => api(`/api/owner/${x}`)));
    drawAdmin();
  } catch (err) { $('#adm-kpis').innerHTML = `<p class="muted">${esc(err.message)}</p>`; }
}
function drawAdmin() {
  const st = adm.stats;
  const by = Object.fromEntries(st.byTier.map((x) => [x.tier, x.n]));
  const k = (l, v, sub = '') => `<div class="kpi"><span class="kpi-l">${l}</span><b>${v}</b><span class="kpi-s">${sub}</span></div>`;
  $('#adm-kpis').innerHTML = k('Comptes', st.users, `${st.linked} reliés au bot · +${st.newUsers7} en 7 j`)
    + k('Pass actifs', st.passesActive, ['pro', 'ultime', 'basique'].map((t) => `${tierName(t)} ${by[t] || 0}`).join(' · '))
    + k('Pass créés (30 j)', st.passes30, `${st.a2f} comptes en A2F`)
    + k('Fichiers', st.files, `${formatSize(st.bytes)} · ${st.pub} publiés · ${st.watches} surveillances`);
  drawAdmPasses(); drawAdmUsers(); drawAdmPromos(); drawAdmShop();
}
const userName = (id) => adm.users.find((u) => u.id === id)?.name || id;
function drawAdmPasses() {
  const q = $('#adm-pass-q').value.trim().toLowerCase();
  const rows = adm.passes.filter((p) => !q || [p.id, p.note, p.tier, p.status, p.account && userName(p.account)].join(' ').toLowerCase().includes(q));
  $('#adm-passes').innerHTML = rows.length ? `<table><thead><tr><th>id</th><th>niveau</th><th>statut</th><th>fin</th><th>compte</th><th>note</th><th></th></tr></thead><tbody>${rows.map((p) => `<tr>
    <td><code>${esc(p.id)}</code></td>
    <td><select data-ptier="${p.id}" aria-label="Niveau">${['basique', 'pro', 'ultime'].map((t) => `<option value="${t}" ${p.tier === t ? 'selected' : ''}>${tierName(t)}</option>`).join('')}</select></td>
    <td><span class="st st-${p.active ? 'ok' : 'off'}">${esc(p.status)}</span></td>
    <td>${p.expires ? `${fdate(p.expires)}` : 'à vie'}</td>
    <td>${p.account ? esc(userName(p.account)) : '<span class="muted">—</span>'}</td>
    <td class="wrap">${esc(p.note || '')}</td>
    <td class="acts"><select data-pext="${p.id}" aria-label="Prolonger"><option value="">prolonger…</option><option value="1j">+1 jour</option><option value="7j">+1 semaine</option><option value="30j">+1 mois</option><option value="vie">à vie</option></select><button class="icon del" data-pdel="${p.id}" aria-label="Supprimer le pass">✕</button></td>
  </tr>`).join('')}</tbody></table>` : '<p class="muted">Aucun pass.</p>';
}
function drawAdmUsers() {
  const q = $('#adm-user-q').value.trim().toLowerCase();
  const rows = adm.users.filter((u) => !q || `${u.name} ${u.id}`.toLowerCase().includes(q));
  $('#adm-users').innerHTML = rows.length ? `<table><thead><tr><th>pseudo</th><th>id</th><th>niveau</th><th>Discord</th><th>A2F</th><th>filleuls</th><th>créé</th><th></th></tr></thead><tbody>${rows.map((u) => `<tr>
    <td><b>${esc(u.name || '—')}</b></td><td><code>${esc(u.id)}</code></td>
    <td>${tierName(u.tierKey)}${u.pass && !u.pass.active ? ` <span class="muted">(pass ${esc(u.pass.status)})</span>` : ''}</td>
    <td>${u.discord ? '✓' : '—'}</td><td>${u.a2f ? '🛡' : '—'}</td><td>${u.refsOk || 0}</td><td>${fdate(u.created)}</td>
    <td class="acts">${u.owner ? '' : `<button class="icon del" data-udel="${u.id}" aria-label="Supprimer le compte">✕</button>`}</td>
  </tr>`).join('')}</tbody></table>` : '<p class="muted">Aucun compte.</p>';
}
function drawAdmPromos() {
  $('#adm-promos').innerHTML = adm.promos.length ? `<table><thead><tr><th>code</th><th>réduction</th><th>utilisations</th><th>fin</th><th></th></tr></thead><tbody>${adm.promos.map((p) => `<tr class="${p.valid ? '' : 'dim'}">
    <td><code>${esc(p.code)}</code></td><td>−${p.pct} %</td><td>${p.used}${p.max ? ` / ${p.max}` : ''}</td><td>${p.expires ? fdate(p.expires) : '—'}</td>
    <td class="acts"><button class="btn small" data-puse="${esc(p.code)}" ${p.valid ? '' : 'disabled'} title="Compter une utilisation (paiement reçu)">+1</button><button class="icon del" data-prdel="${esc(p.code)}" aria-label="Supprimer">✕</button></td>
  </tr>`).join('')}</tbody></table>` : '<p class="muted">Aucun code promo.</p>';
}
function drawAdmShop() {
  const f = $('#adm-shop-form'), o = adm.offers;
  f.intro.value = o.intro || ''; f.payment.value = o.payment || ''; f.discord.value = o.discord || '';
  $('#adm-prices').innerHTML = `<table><thead><tr><th></th>${o.durations.map((d) => `<th>${esc(d.label)}</th>`).join('')}</tr></thead><tbody>${['pro', 'ultime', 'basique'].map((t) => `<tr><th>${tierName(t)}${o.tiers[t]?.free ? ' <small class="muted">(gratuit)</small>' : ''}</th>${o.durations.map((d) => `<td><input data-price="${t}:${d.key}" value="${esc(o.prices?.[t]?.[d.key] || '')}" placeholder="—" aria-label="Prix ${tierName(t)} ${esc(d.label)}"></td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
async function admDo(fn, ok) {
  try { await fn(); if (ok) toast(ok); await loadAdmin(); } catch (err) { toast(err.message); }
}
$('#adm-pass-q').addEventListener('input', drawAdmPasses);
$('#adm-user-q').addEventListener('input', drawAdmUsers);
$('#adm-pass-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    const p = await api('/api/owner/passes', { method: 'POST', body: JSON.stringify({ tier: f.tier.value, duration: f.duration.value, note: f.note.value }) });
    const box = $('#adm-newpass');
    const msg = `Ton pass World Intelligence (${tierName(p.tier)}) :\n${p.key}\nSite : ${location.origin}${location.pathname}\nSur le bot : /lier puis colle ce pass (ça crée ton compte s'il n'existe pas).`;
    box.hidden = false;
    box.innerHTML = `<code>${esc(p.key)}</code><button class="btn small" data-copymsg>copier le message pour l'acheteur</button>`;
    box.querySelector('[data-copymsg]').onclick = () => navigator.clipboard.writeText(msg).then(() => toast('Message copié'), () => toast(p.key));
    f.note.value = '';
    adm.passes = await api('/api/owner/passes'); drawAdmPasses();
    toast('Pass créé : il ne sera plus affiché, copie-le maintenant');
  } catch (err) { toast(err.message); }
});
$('#adm-passes').addEventListener('change', (e) => {
  const t = e.target.closest('[data-ptier]'), x = e.target.closest('[data-pext]');
  if (t) admDo(() => api(`/api/owner/passes/${t.dataset.ptier}`, { method: 'PATCH', body: JSON.stringify({ tier: t.value }) }), 'Niveau changé');
  if (x && x.value) admDo(() => api(`/api/owner/passes/${x.dataset.pext}`, { method: 'PATCH', body: JSON.stringify({ duration: x.value }) }), 'Pass prolongé');
});
$('#adm-passes').addEventListener('click', (e) => {
  const d = e.target.closest('[data-pdel]');
  if (d && confirm(`Supprimer le pass ${d.dataset.pdel} ? L'accès est coupé tout de suite.`)) admDo(() => api(`/api/owner/passes/${d.dataset.pdel}`, { method: 'DELETE' }), 'Pass supprimé');
});
$('#adm-users').addEventListener('click', (e) => {
  const d = e.target.closest('[data-udel]');
  if (d && confirm('Supprimer ce compte ? Sa clé ne marchera plus (ses fichiers restent sur le stockage).')) admDo(() => api(`/api/owner/users/${d.dataset.udel}`, { method: 'DELETE' }), 'Compte supprimé');
});
$('#adm-promo-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  admDo(async () => {
    await api('/api/owner/promos', { method: 'POST', body: JSON.stringify({ code: f.code.value, pct: f.pct.value, max: f.max.value || null, days: f.days.value || null }) });
    f.reset();
  }, 'Code promo créé');
});
$('#adm-promos').addEventListener('click', (e) => {
  const u = e.target.closest('[data-puse]'), d = e.target.closest('[data-prdel]');
  if (u) admDo(() => api(`/api/owner/promos/${u.dataset.puse}/use`, { method: 'POST', body: '{}' }), 'Utilisation comptée');
  if (d && confirm(`Supprimer le code ${d.dataset.prdel} ?`)) admDo(() => api(`/api/owner/promos/${d.dataset.prdel}`, { method: 'DELETE' }), 'Code supprimé');
});
$('#adm-shop-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, msg = $('#adm-shop-msg');
  msg.className = 'msg'; msg.textContent = '> enregistrement…';
  try {
    await api('/api/owner/shop', { method: 'POST', body: JSON.stringify({ intro: f.intro.value, payment: f.payment.value, discord: f.discord.value }) });
    for (const inp of f.querySelectorAll('[data-price]')) {
      const [tier, duration] = inp.dataset.price.split(':');
      if ((adm.offers.prices?.[tier]?.[duration] || '') !== inp.value.trim()) await api('/api/owner/shop', { method: 'POST', body: JSON.stringify({ price: { tier, duration, price: inp.value } }) });
    }
    msg.textContent = '> boutique enregistrée : visible tout de suite sur le site et dans /acheter';
    adm.offers = await api('/api/owner/offers'); loadOffers();
  } catch (err) { msg.className = 'msg err'; msg.textContent = `> ${err.message}`; }
});

// ---------- réglages : A2F et notifications ----------
const SETTING_ROWS = [
  ['a2f', 'Double sécurité (A2F)', 'Chaque connexion avec ta clé doit être confirmée par un bouton que le bot t\'envoie en MP. Une clé volée ne suffit plus.'],
  ['nExp', 'Fin de forfait', 'MP 3 jours avant la fin de ton pass.'],
  ['nDevice', 'Nouvel appareil', 'MP quand ton compte est ouvert depuis un navigateur jamais vu.'],
  ['nWatch', 'Surveillance', 'MP quand une page, un domaine ou une CVE que tu surveilles change.'],
  ['nPub', 'Fiches publiées', 'MP quand un membre publie une nouvelle fiche.'],
  ['nRef', 'Parrainage', 'MP quand un filleul prend un forfait.'],
];
function settingsCard() {
  const st = me.settings || {};
  const linked = me.account?.discord;
  return `<section class="acc-card acc-wide"><h3>Paramètres · sécurité &amp; notifications</h3>
    ${linked ? '' : '<p class="tr-warn">Relie d\'abord ton compte au bot (<code>/lier</code>) : c\'est lui qui envoie la confirmation A2F et les MP.</p>'}
    <div class="set-list">${SETTING_ROWS.map(([k, t, d]) => `<label class="set-row${k === 'a2f' ? ' set-a2f' : ''}">
      <span><b>${t}</b><small>${d}</small></span>
      <input type="checkbox" class="switch" data-set="${k}" ${st[k] ? 'checked' : ''} ${!linked && k === 'a2f' && !st.a2f ? 'disabled' : ''}></label>`).join('')}</div>
    <p class="muted">Les MP désactivés restent visibles dans la cloche 🔔 en haut à droite. Sur Discord : <code>/a2f</code> active ou coupe aussi l'A2F.</p>
  </section>`;
}
function referralCard() {
  const r = me.referral || {};
  const link = `${location.origin}${location.pathname}?ref=${r.id}`;
  const bonus = r.bonus && r.bonus * 1000 > Date.now();
  return `<section class="acc-card acc-wide"><h3>Parrainage</h3>
    <p class="muted">Partage ton lien. Quand <b>3 filleuls</b> créent leur compte avec et attachent un pass, tu gagnes <b>7 jours de Pro</b> (cumulables).</p>
    <div class="key-out"><code>${esc(link)}</code><button class="btn small" data-copyref="${esc(link)}">copier</button></div>
    <div class="ref-meter"><div class="ref-dots">${[0, 1, 2].map((i) => `<i class="${i < (r.ok || 0) % 3 ? 'on' : ''}"></i>`).join('')}</div>
      <span><b>${r.ok || 0}</b> filleul${(r.ok || 0) > 1 ? 's' : ''} actif${(r.ok || 0) > 1 ? 's' : ''} · prochaine semaine de Pro dans ${3 - ((r.ok || 0) % 3)}${bonus ? ` · <b>Pro offert jusqu'au ${new Date(r.bonus * 1000).toLocaleDateString('fr-FR')}</b>` : ''}</span></div>
  </section>`;
}

// ---------- cloche : notifications du compte ----------
function drawBellCount(n) {
  const b = $('#bell-n');
  b.hidden = !n; b.textContent = n > 9 ? '9+' : String(n);
  $('#bell').closest('.bell-wrap').hidden = !me?.account;
}
const EV_ICON = { expiry: '⏳', device: '🔐', watch: '👁', pub: '📄', ref: '🎁', info: 'ℹ' };
async function openBell() {
  const panel = $('#bell-panel'), list = $('#bell-list');
  panel.hidden = false; $('#bell').setAttribute('aria-expanded', 'true');
  list.innerHTML = '<li class="muted">chargement…</li>';
  try {
    const evs = await api('/api/events');
    list.innerHTML = evs.length ? evs.map((ev) => `<li class="${ev.seen ? '' : 'unread'}"><span class="bell-ico">${EV_ICON[ev.kind] || '•'}</span><span><span class="bell-t">${esc(ev.text.replace(/^\S+\s/, ''))}</span><time>${new Date(ev.created * 1000).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</time></span></li>`).join('')
      : '<li class="muted bell-empty">Rien pour l\'instant. Les fins de forfait, nouvelles connexions et surveillances arrivent ici.</li>';
    if (evs.some((e) => !e.seen)) { await api('/api/events/seen', { method: 'POST', body: '{}' }); drawBellCount(0); }
  } catch (err) { list.innerHTML = `<li class="muted">${esc(err.message)}</li>`; }
}
function closeBell() { $('#bell-panel').hidden = true; $('#bell').setAttribute('aria-expanded', 'false'); }
$('#bell').addEventListener('click', (e) => { e.stopPropagation(); if ($('#bell-panel').hidden) openBell(); else closeBell(); });
document.addEventListener('click', (e) => { if (!e.target.closest('.bell-wrap')) closeBell(); });
$('#bell-settings').addEventListener('click', () => { closeBell(); setTab('account'); });
// nouvelles notifications : vérifiées toutes les 2 min tant que l'onglet est visible
setInterval(async () => {
  if (!session || !me?.account || document.hidden) return;
  try { const m2 = await api('/api/me'); me.unread = m2.unread; drawBellCount(m2.unread || 0); } catch {}
}, 120e3);

// ---------- tarifs (page d'accueil) ----------
let shop = null, shopDur = local.get('vault.dur', '30j'), promo = null;
/** Applique une réduction à un prix affiché comme « 10 € », « 4.99$ », « 0,002 BTC ». */
function discounted(price, pct) {
  const m = /(\d+(?:[.,]\d+)?)/.exec(price);
  if (!m) return null;
  const n = Number(m[1].replace(',', '.')) * (1 - pct / 100);
  const dec = (m[1].split(/[.,]/)[1] || '').length;
  const out = n.toFixed(Math.max(dec, n % 1 ? 2 : 0)).replace('.', m[1].includes(',') ? ',' : '.');
  return price.replace(m[1], out);
}
$('#promo-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = $('#promo-in').value.trim(), msg = $('#promo-msg');
  if (!code) { promo = null; msg.textContent = ''; drawOffers(); return; }
  try {
    const r = await fetch(`${API}/api/promo?code=${encodeURIComponent(code)}`);
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Code invalide');
    promo = d; msg.className = 'promo-msg ok'; msg.textContent = `−${d.pct} % appliqué : donne le code ${d.code} au moment de payer`;
  } catch (err) { promo = null; msg.className = 'promo-msg err'; msg.textContent = err.message; }
  drawOffers();
});
async function loadOffers() {
  try {
    const r = await fetch(`${API}/api/offers`);
    if (!r.ok) throw new Error();
    shop = await r.json();
  } catch { shop = null; }
  drawOffers();
}
function drawOffers() {
  const plans = $('#plans');
  if (!shop) {
    $('#shop-intro').textContent = '';
    $('#shop-payment').textContent = 'Les offres sont visibles sur notre bot Discord : tape /acheter.';
    plans.innerHTML = '';
    $('.durations').innerHTML = '';
    $('#shop-discord').hidden = true;
    return;
  }
  $('#shop-intro').textContent = shop.intro || '';
  $('#shop-payment').textContent = shop.payment || '';
  const link = $('#shop-discord');
  link.hidden = false;
  if (shop.discord) { link.href = shop.discord; link.target = '_blank'; } else { link.removeAttribute('href'); link.removeAttribute('target'); link.textContent = 'Tape /acheter sur notre bot Discord'; }
  if (!shop.durations.some((d) => d.key === shopDur)) shopDur = shop.durations[0].key;
  $('.durations').innerHTML = shop.durations.map((d) => `<button role="tab" data-dur="${d.key}" aria-selected="${d.key === shopDur}">${esc(d.label)}</button>`).join('');
  const order = ['basique', 'pro', 'ultime'];
  plans.innerHTML = order.filter((k) => shop.tiers[k]).map((k) => {
    const t = shop.tiers[k], price = t.free ? 'Gratuit' : shop.prices?.[k]?.[shopDur];
    const feats = [
      [true, `${formatSize(t.quota)} de fichiers chiffrés`],
      [true, t.osint == null ? 'Recherches OSINT illimitées' : `${t.osint} recherches OSINT par jour`],
      [true, t.tools == null ? 'Tous les outils OSINT' : `${t.tools} outils OSINT`],
      [t.tools == null, 'Annuaire + outils avancés'],
      [true, 'Chat pair à pair + liens d\'invitation'],
      [true, 'Publier et partager tes fichiers'],
    ];
    return `<article class="plan${k === 'pro' ? ' hot' : ''}">
      ${k === 'pro' ? '<span class="plan-badge">le plus choisi</span>' : ''}
      <h3>${esc(t.label)}</h3>
      <p class="price">${price && promo && !t.free && discounted(price, promo.pct) ? `<s>${esc(price)}</s> ${esc(discounted(price, promo.pct))}` : price ? esc(price) : '<span class="muted">prix sur Discord</span>'}<small>${t.free ? 'pour tout compte' : esc(shop.durations.find((d) => d.key === shopDur)?.label || '')}</small></p>
      <ul>${feats.map(([ok, f]) => `<li class="${ok ? 'ok' : 'no'}">${esc(f)}</li>`).join('')}</ul>
      ${t.free ? '<button type="button" class="btn wide" data-signup-plan>Créer un compte gratuit</button>' : `<a class="btn ${k === 'pro' ? 'primary' : ''} wide" ${shop.discord ? `href="${esc(shop.discord)}" target="_blank" rel="noopener"` : 'href="#tarifs"'}>Choisir ${esc(t.label)}</a>`}
    </article>`;
  }).join('');
}
$('#plans').addEventListener('click', (e) => {
  if (!e.target.closest('[data-signup-plan]')) return;
  scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
  setTimeout(() => $('#signup').click(), 300);
});
$('#logout').addEventListener('click', () => logout());
document.querySelector('.durations').addEventListener('click', (e) => {
  const b = e.target.closest('[data-dur]'); if (!b) return;
  shopDur = b.dataset.dur; local.set('vault.dur', shopDur); drawOffers();
});
document.querySelector('.nav-login').addEventListener('click', (e) => { e.preventDefault(); scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); setTimeout(() => $('#pw').focus(), 350); });
loadOffers();

// ---------- chat pair à pair ----------
const chat = initChat({ API, api, getSession: () => session, toast });
function chatVault(key) { chat.setVaultKey(key); }

// ---------- démarrage ----------
tick();
if (session) enter(); else show('login');
