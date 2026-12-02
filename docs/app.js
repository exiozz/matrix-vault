import { CATEGORIES, HELP, SORTS, categoryOf, cleanTags, extOf, formatSize, runQuery } from './search.js';
import { DIRECTORY, TOOLS } from './osint.js';
import { initChat } from './chat.js';
import { createVault, decryptStream, encryptRange, newFileKey, openFileKey, openMeta, sealMeta, storedSize, unlockVault } from './crypto.js';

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
      if (d < 120) { g.strokeStyle = `rgba(255,48,72,${(1 - d / 120) * 0.22})`; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); }
    }
    const dm = Math.hypot(a.x - mouse.x, a.y - mouse.y);
    if (dm < 190) { g.strokeStyle = `rgba(255,90,110,${(1 - dm / 190) * 0.65})`; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(mouse.x, mouse.y); g.stroke(); }
  }
  for (const p of pts) { g.fillStyle = 'rgba(255,70,95,.85)'; g.beginPath(); g.arc(p.x, p.y, p.r, 0, Math.PI * 2); g.fill(); }
  // petits repères « + » comme sur un radar
  g.strokeStyle = 'rgba(255,48,72,.35)';
  for (const m of rain.marks) { g.beginPath(); g.moveTo(m.x - m.s, m.y); g.lineTo(m.x + m.s, m.y); g.moveTo(m.x, m.y - m.s); g.lineTo(m.x, m.y + m.s); g.stroke(); }
  rain.ripples = rain.ripples.filter((rp) => rp.r < rp.max);
  for (const rp of rain.ripples) {
    rp.r += 14;
    g.strokeStyle = `rgba(255,60,85,${(1 - rp.r / rp.max) * 0.8})`; g.lineWidth = 2;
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
  // les petits yeux (logo) regardent aussi la souris
  const r = document.documentElement.style;
  r.setProperty('--mx', ((e.clientX / innerWidth) * 2 - 1).toFixed(3));
  r.setProperty('--my', ((e.clientY / innerHeight) * 2 - 1).toFixed(3));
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
// L'iris suit la souris (avec inertie), la pupille se rétracte quand on tape, s'élargit quand le code est
// complet, l'œil cligne de temps en temps, rougit sur une erreur et s'illumine à l'ouverture du coffre.
const eye = { el: $('.eye'), iris: $('.eye-iris'), pupil: $('.eye-pupil'), x: 0, y: 0, tx: 0, ty: 0, dil: 1, tdil: 1 };
{
  const fibers = $('.eye-fibers');
  let html = '';
  for (let i = 0; i < 72; i++) {
    const a = (i / 72) * Math.PI * 2 + (Math.random() - 0.5) * 0.05;
    const r1 = 24 + Math.random() * 6, r2 = 52 + Math.random() * 16;
    html += `<line x1="${(Math.cos(a) * r1).toFixed(1)}" y1="${(Math.sin(a) * r1).toFixed(1)}" x2="${(Math.cos(a) * r2).toFixed(1)}" y2="${(Math.sin(a) * r2).toFixed(1)}" stroke="${i % 3 ? '#ffb070' : '#3a0008'}" stroke-opacity="${(0.25 + Math.random() * 0.45).toFixed(2)}" stroke-width="${(0.6 + Math.random()).toFixed(1)}"/>`;
  }
  fibers.innerHTML = html;
}

function eyeFrame() {
  const r = eye.el.getBoundingClientRect();
  if (r.width) {
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const mx = rain.mouse.x < -1e3 ? cx : rain.mouse.x, my = rain.mouse.y < -1e3 ? cy : rain.mouse.y;
    const dx = mx - cx, dy = my - cy, d = Math.hypot(dx, dy) || 1;
    const reach = Math.min(1, d / (r.width * 1.2));
    eye.tx = (dx / d) * 58 * reach; eye.ty = (dy / d) * 30 * reach;
    eye.x += (eye.tx - eye.x) * 0.14; eye.y += (eye.ty - eye.y) * 0.14;
    eye.dil += (eye.tdil - eye.dil) * 0.12;
    const squash = 1 - Math.abs(eye.x) / 400; // l'iris s'aplatit un peu sur les bords
    eye.iris.setAttribute('transform', `translate(${(200 + eye.x).toFixed(2)} ${(200 + eye.y).toFixed(2)}) scale(${squash.toFixed(3)} 1)`);
    eye.pupil.setAttribute('rx', (20 * eye.dil).toFixed(2));
    eye.pupil.setAttribute('ry', (34 * Math.min(1.25, 0.7 + eye.dil * 0.3)).toFixed(2));
  }
  requestAnimationFrame(eyeFrame);
}
requestAnimationFrame(eyeFrame);

function blink() {
  if (!reduced && !document.hidden) { eye.el.classList.add('blink'); setTimeout(() => eye.el.classList.remove('blink'), 170); }
  setTimeout(blink, 2500 + Math.random() * 5000);
}
setTimeout(blink, 1800);

function eyeMood(mood) {
  eye.el.classList.remove('angry', 'happy', 'scan');
  void eye.el.getBoundingClientRect();
  if (mood) eye.el.classList.add(mood);
  if (mood === 'angry') { eye.tdil = 0.45; setTimeout(() => { eye.el.classList.remove('angry'); eye.tdil = 1; }, 1400); }
  if (mood === 'happy') { eye.tdil = 1.6; setTimeout(() => { eye.el.classList.remove('happy'); eye.tdil = 1; }, 1600); }
}
addEventListener('pointerdown', (e) => { if (e.target.closest('.hero-right')) eyeMood('scan'); });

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
  if (res.status === 401 && session && !opts.noLogout) logout(data.error && !/^Session expirée$/.test(data.error) ? data.error : 'Session expirée — entre le nouveau code.');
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
    if (left <= 0) logout('Session expirée — entre le nouveau code.');
    else {
      renew();
      const total = Math.max(left, (session.max || session.exp) - now);
      $('#session-left').textContent = total >= 3600 ? `${Math.floor(total / 3600)} h ${String(Math.floor((total % 3600) / 60)).padStart(2, '0')}` : fmtClock(total);
      $('#session-left').title = session.exp < (session.max || 0) ? 'Prolongée automatiquement tant que le site est ouvert' : '';
    }
  }
}

function show(which) {
  for (const id of ['login', 'unlock', 'app']) $(`#${id}`).hidden = which !== id;
  $('#gate').hidden = which === 'app';
  document.body.classList.toggle('in', which === 'app');
  if (which === 'login') setTimeout(() => $('#pw').focus(), 0);
}

function logout(msg) {
  const was = session;
  session = null; store.set(null);
  lockVault();
  setMsg(msg ? `> ${msg}` : was ? '> déconnecté.' : '', !!msg);
  show('login');
}

// Verrouille le coffre : oublie la clé maître et tout ce qui a été déchiffré (la session reste ouverte).
function lockVault() {
  chatVault(null);
  mkey = null; files = []; rawJson = ''; keyCache.clear(); queue.length = 0;
  if (pv.open) closePreview();
  $('#list').innerHTML = ''; $('#queue').innerHTML = ''; $('#legacy').hidden = true;
}

// ---------- login : code Discord ----------
// 30 symboles parmi 66, sensible à la casse. Le plus simple : coller le MP du bot entier.
const CODE_LEN = 30;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!#$%&+=?@^';
const pw = $('#pw');
const remember = $('#remember');
remember.checked = local.get('vault.remember', false);
remember.addEventListener('change', () => local.set('vault.remember', remember.checked));

function setMsg(text, err = false) { const m = $('#login-msg'); m.className = err ? 'msg err' : 'msg'; m.textContent = text; }
const cleanCode = (s) => String(s).replace(/[\s`]/g, '');
const badChars = (code) => [...new Set([...code].filter((c) => !CODE_ALPHABET.includes(c)))];

/** Extrait le code d'un texte collé : bloc de code Discord, ou mot de 30 symboles valides. */
function codeFromPaste(text) {
  const t = String(text);
  for (const m of t.matchAll(/`+\s*([^`]+?)\s*`+/g)) if (cleanCode(m[1]).length === CODE_LEN) return cleanCode(m[1]);
  const words = t.split(/\s+/).filter((w) => w.length === CODE_LEN && !badChars(w).length);
  if (words.length) return words[words.length - 1];
  return cleanCode(t);
}

function onCodeInput() {
  const code = cleanCode(pw.value);
  eye.tdil = code.length === CODE_LEN ? 1.35 : code.length ? 0.75 : 1; // se concentre pendant la saisie
  const bad = badChars(code);
  $('#pw-count').textContent = `${code.length}/${CODE_LEN}`;
  $('#pw-count').classList.toggle('ok', code.length === CODE_LEN && !bad.length);
  $('#login-form').classList.toggle('ready', code.length === CODE_LEN && !bad.length);
  if (bad.length) setMsg(`> caractère impossible dans un code : ${bad.join(' ')} (le code n'utilise jamais 0 O o 1 I l)`, true);
  else if (/impossible/.test($('#login-msg').textContent)) setMsg('');
  // envoi automatique dès que le code est complet et valide
  if (code.length === CODE_LEN && !bad.length && code !== lastTried && !loggingIn) $('#login-form').requestSubmit();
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

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (loggingIn) return;
  const code = cleanCode(pw.value);
  if (code.length !== CODE_LEN) { setMsg(`> code incomplet : ${code.length}/${CODE_LEN} caractères`, true); pw.focus(); return; }
  if (badChars(code).length) { onCodeInput(); return; }
  lastTried = code;
  const btn = e.target.querySelector('button[type=submit]');
  loggingIn = true; btn.disabled = true; setMsg('> vérification…');
  try {
    const s = await api('/api/login', { method: 'POST', body: JSON.stringify({ password: code }) });
    saveSession(s, remember.checked);
    pw.value = ''; setMsg(''); onCodeInput();
    eyeMood('happy');
    enter();
  } catch (err) {
    setMsg(`> ${err.message}`, true);
    shake($('#login-form')); eyeMood('angry');
    pw.select();
  } finally { loggingIn = false; btn.disabled = false; }
});

function shake(el) { el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); }

// ---------- déverrouillage : phrase secrète ----------
// La clé maître est dérivée ici, dans le navigateur, et ne vit qu'en mémoire : recharger la page la redemande.
let mkey = null, vaultCfg = null;
const keyCache = new Map(); // id → { k, key, m, meta }
const LOCK_AFTER = 15 * 60 * 1000; // onglet caché plus de 15 min → verrouillage
let hiddenAt = 0;

function setUMsg(text, err = false) { const m = $('#unlock-msg'); m.className = err ? 'msg err' : 'msg'; m.textContent = text; }

async function showUnlock() {
  show('unlock');
  const form = $('#unlock-form');
  form.dataset.state = 'loading';
  setUMsg('> lecture du coffre…');
  try { vaultCfg = (await api('/api/vault')).cfg; }
  catch (err) { form.dataset.state = 'error'; setUMsg(`> ${err.message}`, true); return; }
  const create = !vaultCfg;
  form.dataset.state = create ? 'create' : 'open';
  $('#unlock-title').textContent = create ? 'créer ta phrase secrète' : 'coffre verrouillé';
  $('#unlock-desc').innerHTML = create
    ? 'Elle chiffre <b>tout</b> dans ton navigateur : contenu, noms, types, tags. GitHub, le serveur et le bot ne voient que des octets aléatoires. <b>Personne ne peut la récupérer : si tu l\'oublies, tes fichiers sont perdus pour toujours.</b> 16 caractères minimum ; une phrase de plusieurs mots, c\'est le mieux.'
    : 'Entre ta phrase secrète pour déchiffrer le coffre. Elle ne quitte jamais ce navigateur.';
  $('#up-2').hidden = !create;
  $('#up-1').autocomplete = create ? 'new-password' : 'current-password';
  $('#unlock-btn').textContent = create ? '[ créer le coffre ]' : '[ déverrouiller ]';
  setUMsg('');
  $('#up-1').focus();
}

$('#unlock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target, btn = $('#unlock-btn');
  if (form.dataset.state === 'error') return showUnlock();
  if (!['create', 'open'].includes(form.dataset.state) || btn.disabled) return;
  const p1 = $('#up-1').value, p2 = $('#up-2').value;
  if (!p1) return $('#up-1').focus();
  btn.disabled = true;
  try {
    if (form.dataset.state === 'create') {
      if (p1.length < 16) throw new Error('16 caractères minimum.');
      if (p1 !== p2) throw new Error('Les deux saisies sont différentes.');
      setUMsg('> dérivation de la clé (600 000 itérations)…');
      const { cfg, key, chat } = await createVault(p1);
      await api('/api/vault', { method: 'POST', body: JSON.stringify(cfg) });
      mkey = key; vaultCfg = cfg; chatVault(chat);
    } else {
      setUMsg('> dérivation de la clé (600 000 itérations)…');
      const keys = await unlockVault(p1, vaultCfg);
      if (!keys) throw new Error('Phrase secrète incorrecte.');
      mkey = keys.key; chatVault(keys.chat);
    }
    $('#up-1').value = ''; $('#up-2').value = ''; setUMsg('');
    eyeMood('happy');
    await new Promise((r) => setTimeout(r, reduced ? 0 : 450));
    enter();
  } catch (err) {
    setUMsg(`> ${err.message}`, true); shake(form); eyeMood('angry');
    if (/déjà/.test(err.message)) setTimeout(showUnlock, 1200);
  } finally { btn.disabled = false; }
});
$('#unlock-logout').addEventListener('click', () => logout());
$('#lock').addEventListener('click', () => { lockVault(); showUnlock(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (mkey && hiddenAt && Date.now() - hiddenAt > LOCK_AFTER && !active) { lockVault(); showUnlock(); setUMsg('> verrouillé automatiquement après 15 min d\'absence'); }
});

// ---------- onglets ----------
function setTab(name) {
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  $('#tab-files').hidden = name !== 'files';
  $('#tab-osint').hidden = name !== 'osint';
  if (name === 'osint') initOsint();
  local.set('vault.tab', name);
}
document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));

// ---------- fichiers : état ----------
let files = [];
// Filtres en clair, traduits en requête pour le moteur de recherche (même syntaxe que le bot).
const SIZE_F = [['<10mo', '< 10 Mo'], ['10mo..100mo', '10 – 100 Mo'], ['100mo..1go', '100 Mo – 1 Go'], ['>1go', '> 1 Go']];
const DATE_F = [['date:today', "aujourd'hui"], ['after:7d', '7 jours'], ['after:30d', '30 jours'], ['after:1y', '12 mois'], ['before:1y', "+ d'un an"]];
const f = { type: '', size: '', date: '', tags: [], ...local.get('vault.filters', {}) };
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
  if (!mkey) return showUnlock();
  show('app'); tick();
  setTab(local.get('vault.tab', 'files'));
  await refresh();
}

// La liste arrive chiffrée : chaque nom/type/tags est déchiffré ici avec la clé du fichier.
let rawJson = '';
async function decryptList(raw) {
  return Promise.all(raw.map(async (r) => {
    if (!r.enc) return { ...r };
    try {
      let c = keyCache.get(r.id);
      if (!c || c.k !== r.enc.k) { c = { k: r.enc.k, key: await openFileKey(mkey, r.enc.k) }; keyCache.set(r.id, c); }
      if (c.m !== r.enc.m) { c.meta = await openMeta(c.key, r.enc.m); c.m = r.enc.m; }
      const m = c.meta;
      return {
        id: r.id, created: m.created || r.created, name: String(m.name || 'sans nom'), type: String(m.type || ''),
        tags: Array.isArray(m.tags) ? m.tags : [], size: Number(m.size) || 0, stored: r.size, enc: true, key: c.key, n: r.enc.n, meta: m,
      };
    } catch {
      return { id: r.id, created: r.created, name: `illisible-${r.id}`, type: '', tags: [], size: r.size, stored: r.size, enc: true, broken: true };
    }
  }));
}

/** Recharge la liste ; renvoie false si rien n'a changé côté serveur. */
async function loadFiles(force = false) {
  const raw = await api('/api/files');
  const json = JSON.stringify(raw);
  if (!force && json === rawJson) return false;
  const next = await decryptList(raw);
  if (!mkey) return false; // verrouillé pendant le déchiffrement
  rawJson = json; files = next;
  return true;
}

async function refresh() {
  try { await loadFiles(true); render(); }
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
const count = (q) => runQuery(files, q).results.length;

function chips(el, items, isOn, key) {
  el.innerHTML = items.map(([v, label, n]) =>
    `<button class="chip" data-f="${key}" data-v="${esc(v)}" aria-pressed="${isOn(v)}"${!n && !isOn(v) ? ' data-empty' : ''}>${esc(label)} <span>${n}</span></button>`).join('');
}

function render() {
  const { results, errors, words, sorted } = runQuery(files, query(), sortSel.value);
  pvList = results;

  // boutons de filtre avec le nombre de résultats qu'ils donneraient
  const byType = {};
  for (const x of runQuery(files, query('type')).results) { const c = categoryOf(x); byType[c] = (byType[c] || 0) + 1; }
  chips($('#f-type'), Object.entries(CATEGORIES).filter(([k]) => byType[k] || f.type === k).map(([k, c]) => [k, c.label, byType[k] || 0]), (v) => f.type === v, 'type');
  const noSize = query('size'), noDate = query('date');
  chips($('#f-size'), SIZE_F.map(([v, l]) => [v, l, count(`${noSize} size:${v}`)]), (v) => f.size === v, 'size');
  chips($('#f-date'), DATE_F.map(([v, l]) => [v, l, count(`${noDate} ${v}`)]), (v) => f.date === v, 'date');
  const tagCount = {};
  for (const x of files) for (const t of x.tags || []) tagCount[t] = (tagCount[t] || 0) + 1;
  const tags = Object.keys(tagCount).sort((a, b) => tagCount[b] - tagCount[a] || a.localeCompare(b)).slice(0, 24);
  for (const t of f.tags) if (!tags.includes(t)) tags.push(t);
  $('#g-tags').hidden = !tags.length;
  const noTags = query('tags');
  chips($('#f-tags'), tags.map((t) => [t, `#${t}`, count(`${noTags} tag:${t}`)]), (v) => f.tags.includes(v), 'tags');

  const legacy = files.filter((x) => x.legacy);
  $('#legacy').hidden = !legacy.length;
  $('#legacy-n').textContent = `${legacy.length} fichier${legacy.length > 1 ? 's' : ''} (${formatSize(legacy.reduce((a, x) => a + x.size, 0))})`;
  const total = files.reduce((a, x) => a + x.size, 0);
  $('#stat-count').textContent = files.length;
  $('#stat-size').textContent = formatSize(total);
  const shownSize = results.reduce((a, x) => a + x.size, 0);
  const active = $('#search').value.trim() || f.type || f.size || f.date || f.tags.length;
  $('#reset').hidden = !active;
  $('#info').innerHTML = (errors.length ? `<span class="err">⚠ ${esc(errors.join(' · '))}</span> ` : '') +
    `<b>${results.length}</b> fichier${results.length > 1 ? 's' : ''} sur ${files.length} · ${formatSize(shownSize)}${sorted ? ' · tri tapé dans la recherche' : ''}`;

  const [sk, sd] = sortSel.value.split('-');
  for (const b of document.querySelectorAll('.thead [data-col]')) b.dataset.dir = !sorted && b.dataset.col === sk ? sd : '';

  $('#list').innerHTML = results.length
    ? results.map((x, i) => `
      <div class="row" style="animation-delay:${Math.min(i, 20) * 15}ms">
        <button class="row-name" data-act="open" data-id="${x.id}" title="Aperçu de ${esc(x.name)}"><i class="cat">${CATEGORIES[categoryOf(x)].tag}</i>${x.legacy ? '<i class="warn" title="En clair sur GitHub : à chiffrer">⚠</i>' : x.broken ? '<i class="warn" title="Illisible avec cette phrase secrète">✕</i>' : ''}${highlight(x.name, words)}</button>
        <span class="row-tags">${(x.tags || []).map((t) => `<button class="tag" data-tag="${esc(t)}">#${esc(t)}</button>`).join('')}</span>
        <span class="row-meta">${formatSize(x.size)}</span>
        <span class="row-meta date" title="${esc(new Date(x.created).toLocaleString('fr-FR'))}">${fmtDate(x.created)}</span>
        <button class="row-id" data-act="id" data-id="${x.id}" title="Copier l'ID (pour /remove dans Discord)">${x.id}</button>
        <span class="row-actions">
          <button class="icon" data-act="dl" data-id="${x.id}" title="Télécharger" aria-label="Télécharger ${esc(x.name)}">↓</button>
          ${x.legacy ? `<button class="icon" data-act="link" data-id="${x.id}" title="Copier un lien de partage (24 h)" aria-label="Lien de partage">⧉</button>` : ''}
        </span>
      </div>`).join('')
    : `<p class="empty">&gt; ${files.length ? 'aucun fichier ne correspond — essaie « tout effacer »' : 'vault vide — dépose ton premier fichier'}</p>`;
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
        await navigator.clipboard.writeText(String(x.id)).then(() => toast(`ID copié — pour /remove dans Discord`), () => prompt('ID :', x.id));
        break;
      case 'open': openPreview(x.id); break;
      case 'dl': download(x); break;
      case 'link': await copyLink(x); break;
    }
  } catch (err) { toast(err.message); }
});

const fileUrl = (x, inline) => `${API}/api/files/${x.id}/download?${inline ? 'inline&' : ''}t=${encodeURIComponent(session.token)}`;
function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
function download(x) {
  if (x.broken) return toast('Fichier illisible avec cette phrase secrète');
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
    ${x.enc && !x.broken ? '<button class="link" data-pv-edit>renommer · tags</button>' : ''}
    ${x.legacy ? '<span class="warn">⚠ en clair sur GitHub</span> <button class="link" data-pv-migrate>chiffrer ce fichier</button>' : ''}`;
  $('#pv-link').hidden = !x.legacy;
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
  pvId = id;
  pvMeta(x);
  const body = $('#pv-body');
  if (pvUrl) { URL.revokeObjectURL(pvUrl); pvUrl = null; }
  const kind = previewKind(x);
  const fallback = (msg) => `<div class="pv-none"><p>${msg}</p><button class="btn" data-pv-dl>[ télécharger ]</button></div>`;
  let url = kind ? fileUrl(x, true) : '';
  if (x.broken) { body.innerHTML = fallback('Illisible avec cette phrase secrète.'); if (!pv.open) pv.showModal(); return; }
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
  if (!session || !mkey || document.hidden || $('#app').hidden) return;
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
    render();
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
  if (!mkey) return;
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
 * Chiffre et envoie un fichier. Rien ne sort en clair : le serveur reçoit une clé chiffrée (k),
 * des métadonnées chiffrées (m) et des morceaux chiffrés.
 */
async function upload({ file, el, tags, extra = {}, name = file.name }) {
  const pct = el.querySelector('.job-pct');
  const bar = el.querySelector('.job-bar i');
  let id;
  try {
    const { key, k, n } = await newFileKey(mkey);
    const m = await sealMeta(key, { name, type: file.type || '', tags, size: file.size, ...extra });
    const total = storedSize(file.size);
    const set = (done) => { const p = Math.floor((done / total) * 100); pct.textContent = `${p}% · ${formatSize(done)} / ${formatSize(total)}`; bar.style.width = `${p}%`; };
    const meta = await api('/api/files', { method: 'POST', body: JSON.stringify({ v: 2, size: total, k, n, m }) });
    id = meta.id;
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
    await api(`/api/files/${id}/complete`, { method: 'POST' });
    bar.style.width = '100%'; pct.textContent = 'chiffré et stocké ✓';
    const r = drop.getBoundingClientRect();
    pulse(r.left + r.width / 2, r.top + r.height / 2); kick(1.5);
    setTimeout(() => el.remove(), 2500);
    refresh();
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
      if (xhr.status === 401) { logout('Session expirée — entre le nouveau code.'); return reject(new Error('Session expirée')); }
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
  if (res.status === 401) { logout('Session expirée — entre le nouveau code.'); throw new Error('Session expirée'); }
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

// ---------- migration des anciens fichiers en clair ----------
// Télécharge l'original, le renvoie chiffré (même nom, tags et date), puis supprime l'original.
let migrating = false;
async function migrate(list) {
  if (migrating || !list.length) return;
  if (!confirm(`Chiffrer ${list.length} fichier${list.length > 1 ? 's' : ''} ? Chaque original en clair sera supprimé de GitHub une fois sa copie chiffrée enregistrée.`)) return;
  migrating = true; active++; rain.floor = 0.9;
  let ok = 0;
  try {
    for (const x of list) {
      if (!mkey || !session) break;
      const el = jobEl(x.name, '⚠→🔒');
      const pct = el.querySelector('.job-pct'), bar = el.querySelector('.job-bar i');
      try {
        const res = await fetchStored(x);
        const reader = res.body.getReader();
        const chunks = []; let n = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value); n += value.length;
          const p = Math.floor((n / x.size) * 100); pct.textContent = `récupération ${p}%`; bar.style.width = `${p}%`;
        }
        if (n !== x.size) throw new Error('Téléchargement incomplet');
        const file = new File(chunks, x.name, { type: x.type || '' });
        chunks.length = 0;
        await upload({ file, el, tags: x.tags || [], extra: { created: x.created } });
        await api(`/api/files/${x.id}`, { method: 'DELETE' });
        ok++;
      } catch (err) { jobFail(el, `${err.message} — l'original est conservé`); }
    }
  } finally {
    migrating = false; active--; if (!active) rain.floor = 0;
    await refresh();
    toast(`${ok}/${list.length} fichier${list.length > 1 ? 's' : ''} chiffré${ok > 1 ? 's' : ''}`);
  }
}
$('#legacy-go').addEventListener('click', () => migrate(files.filter((x) => x.legacy)));

// ---------- OSINT ----------
let osintReady = false;
function initOsint() {
  if (osintReady) return;
  osintReady = true;

  $('#tools').innerHTML = TOOLS.map((t) => `
    <form class="tool" data-tool="${t.id}">
      <h3>${esc(t.title)}</h3>
      <p class="muted">${esc(t.desc)}</p>
      <div class="tool-inputs">${t.inputs.map((inp) => {
        if (inp.type === 'select') return `<select name="${inp.name}">${inp.options.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select>`;
        if (inp.type === 'textarea') return `<textarea name="${inp.name}" rows="3" placeholder="${esc(inp.placeholder)}" spellcheck="false"></textarea>`;
        if (inp.type === 'file') return `<input type="file" name="${inp.name}" ${inp.accept ? `accept="${inp.accept}"` : ''}>`;
        return `<input name="${inp.name}" placeholder="${esc(inp.placeholder)}" spellcheck="false" autocomplete="off">`;
      }).join('')}</div>
      <button class="btn small">[ lancer ]</button>
      <div class="out" aria-live="polite"></div>
    </form>`).join('');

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
    out.innerHTML = '<p class="muted blink">&gt; requête en cours…</p>';
    try { out.innerHTML = await tool.run(vals); }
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

// ---------- chat pair à pair ----------
const chat = initChat({ API, api, getSession: () => session, toast });
function chatVault(key) { chat.setVaultKey(key); }

// ---------- démarrage ----------
tick();
if (session) enter(); else show('login');
