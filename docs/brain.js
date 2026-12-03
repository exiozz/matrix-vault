// « Cerveau » d'une fiche : graphe interactif façon Obsidian, dessiné sur canvas.
// Centre = la fiche ; 1er cercle = catégories ; 2e cercle = chaque élément (un email, un téléphone…).
// Survol : le nœud et ses voisins s'illuminent, le reste s'estompe. Glisser un nœud, molette = zoom,
// glisser le fond = se déplacer. Clic : action de l'élément (copier, ouvrir, aller vers une autre fiche).

// Palette catégorielle validée (fond sombre), toujours dans cet ordre ; chaque catégorie est aussi nommée.
const CATS = [
  ['infos', 'Informations', '#338ced'],
  ['emails', 'Emails', '#e76624'],
  ['phones', 'Téléphones', '#00a888'],
  ['accounts', 'Comptes', '#d28e05'],
  ['relatives', 'Proches', '#e24d8b'],
  ['links', 'Liens', '#0aac23'],
  ['sources', 'Sources & fichiers', '#9887ef'],
  ['events', 'Chronologie', '#eb6263'],
];
// Classement d'une valeur : le nom du champ d'abord, la forme de la valeur ensuite.
const DATE_KEY = /date|naissance|n[ée]\(e\)? le|cr[ée]ation|expiration|apparition|activit[ée]|depuis|ann[ée]e|^le$/i;
const PHONE_KEY = /t[ée]l[ée]phone|\bt[ée]l\b|portable|mobile|gsm|whatsapp/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
const looksDate = (v) => /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(v) || /^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(v) || /^\d{4}$/.test(v);
const digits = (v) => (v.match(/\d/g) || []).length;
const looksPhone = (v) => /^\+?[\d\s().-]+$/.test(v) && digits(v) >= 9 && digits(v) <= 15 && !looksDate(v);
const isEmail = (k, v) => EMAIL_RE.test(v) || (/mail/i.test(k) && v.includes('@'));
const ID_KEY = /siren|siret|tva|rcs|iban|bic|n°|num[ée]ro (l[ée]gal|client|dossier|fiscal)|code|identifiant|\bid\b|r[ée]f[ée]rence|\bip\b|adresse ip|capital|effectif|chiffre|coordonn[ée]es|gps|latitude|longitude/i;
const looksIp = (v) => /^(\d{1,3}\.){3}\d{1,3}$/.test(v) || /^[0-9a-f]*:[0-9a-f:]+$/i.test(v);
const isPhone = (k, v) => !DATE_KEY.test(k) && !ID_KEY.test(k) && !looksDate(v) && !looksIp(v) && !EMAIL_RE.test(v)
  && (PHONE_KEY.test(k) ? digits(v) >= 6 : looksPhone(v));
const split = (v) => String(v || '').split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);

/** Construit les nœuds et liens à partir d'une fiche. ctx : { fiches, files, ftype, initials, isArcKey }. */
function buildGraph(d, ctx) {
  const nodes = [], edges = [];
  const root = { id: 'root', level: 0, label: d.title || 'Sans titre', sub: ctx.ftype(d.type).label, color: ctx.ftype(d.type).color, r: 26, photo: d.photo || null, initials: ctx.initials(d) };
  nodes.push(root);
  const hubs = {};
  const hub = (key) => {
    if (hubs[key]) return hubs[key];
    const [, label, color] = CATS.find((c) => c[0] === key);
    const h = { id: `hub:${key}`, level: 1, label, color, r: 11, cat: key, count: 0 };
    hubs[key] = h; nodes.push(h); edges.push([root, h]);
    return h;
  };
  const leaf = (key, label, extra = {}) => {
    const h = hub(key); h.count++;
    const n = { id: `${key}:${nodes.length}`, level: 2, label: String(label).slice(0, 80), color: h.color, r: 5.5, cat: key, ...extra };
    nodes.push(n); edges.push([h, n]);
    return n;
  };
  for (const f of d.fields || []) {
    if (!f.v?.trim()) continue;
    // une adresse ou des coordonnées contiennent des virgules : on les garde entières
    for (const v of (/adresse|coordonn|gps|position|description|bio/i.test(f.k) && !/mail|ip/i.test(f.k) ? [f.v.trim()] : split(f.v))) {
      if (isEmail(f.k, v)) leaf('emails', v, { act: 'copy', value: v, hint: f.k });
      else if (isPhone(f.k, v)) leaf('phones', v, { act: 'copy', value: v, hint: f.k });
      else leaf('infos', f.k?.trim() ? `${f.k.trim()} · ${v}` : v, { act: /^https?:\/\//.test(v) ? 'open' : 'copy', value: v, hint: f.k, conf: f.c });
    }
  }
  for (const a of d.accounts || []) if (a.u?.trim() || a.p?.trim()) leaf('accounts', a.p ? `${a.p} · ${a.u}` : a.u, { act: /^https?:\/\//.test(a.u) ? 'open' : 'copy', value: a.u, hint: a.p });
  for (const r of d.relatives || []) {
    const o = r.to && ctx.fiches.find((x) => x.uid === r.to);
    if (!r.name?.trim() && !o) continue;
    leaf('relatives', `${r.role || 'proche'} · ${r.name || o.data.title}`, o ? { act: 'fiche', value: r.to, hint: r.note, color2: ctx.ftype(o.data.type).color } : { act: 'copy', value: r.name, hint: r.note });
  }
  for (const l of d.links || []) {
    const o = ctx.fiches.find((x) => x.uid === l.to);
    if (o) leaf('links', `${l.rel || 'lié à'} · ${o.data.title || 'Sans titre'}`, { act: 'fiche', value: l.to });
  }
  for (const s of d.sources || []) {
    if (!s) continue;
    if (ctx.isArcKey(s)) leaf('sources', `archive ${s.slice(0, 12)}…`, { act: 'archive', value: s });
    else leaf('sources', s.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60), { act: 'open', value: s });
  }
  for (const id of d.files || []) {
    const x = ctx.files.find((y) => y.id === id);
    if (x) leaf('sources', `📎 ${x.name}`, { act: 'file', value: id });
  }
  for (const e of [...(d.events || [])].sort((a, b) => String(a.d).localeCompare(String(b.d)))) if (e.t?.trim()) leaf('events', `${e.d || '?'} · ${e.t}`, { act: 'copy', value: `${e.d} ${e.t}` });
  return { nodes, edges, root };
}

/**
 * Monte un cerveau dans `host`. ctx : { fiches, files, ftype, initials, isArcKey, onAction(node) }.
 * Renvoie { destroy() }.
 */
export function mountBrain(host, d, ctx) {
  host.innerHTML = `<canvas class="brain-canvas"></canvas>
    <div class="brain-ui">
      <div class="brain-legend">${CATS.map(([k, l, c]) => `<span data-cat="${k}"><i data-style="background:${c}"></i>${l}</span>`).join('')}</div>
      <div class="brain-btns"><button type="button" data-b="fit" title="Recentrer">⟲</button><button type="button" data-b="full" title="Plein écran">⛶</button></div>
    </div>
    <div class="brain-tip" hidden></div>
    <p class="brain-help">survol : met en évidence · glisser : déplacer · molette : zoom · clic : copier / ouvrir</p>`;
  const cv = host.querySelector('canvas'), g = cv.getContext('2d'), tip = host.querySelector('.brain-tip');
  const { nodes, edges, root } = buildGraph(d, ctx);
  // légende : seulement les catégories présentes
  for (const s of host.querySelectorAll('.brain-legend [data-cat]')) s.hidden = !nodes.some((n) => n.cat === s.dataset.cat && n.level === 1);
  const nb = new Map(nodes.map((n) => [n, new Set()]));
  for (const [a, b] of edges) { nb.get(a).add(b); nb.get(b).add(a); }
  let W = 0, H = 0, dpr = 1, k = 1, tx = 0, ty = 0, heat = 1, raf = 0, hover = null, drag = null, img = null, t0 = performance.now();
  if (root.photo) { img = new Image(); img.src = root.photo; }

  // position de départ : cercles concentriques
  const hubsL = nodes.filter((n) => n.level === 1);
  hubsL.forEach((h, i) => { const a = (i / hubsL.length) * Math.PI * 2 - Math.PI / 2; h.x = Math.cos(a) * 130; h.y = Math.sin(a) * 130; h.a = a; });
  for (const h of hubsL) {
    const kids = [...nb.get(h)].filter((n) => n.level === 2);
    kids.forEach((n, j) => { const a = h.a + (j - (kids.length - 1) / 2) * 0.32; n.x = Math.cos(a) * (230 + (j % 2) * 30); n.y = Math.sin(a) * (230 + (j % 2) * 30); });
  }
  root.x = 0; root.y = 0;
  for (const n of nodes) { n.vx = 0; n.vy = 0; }

  function resize() {
    const r = host.getBoundingClientRect();
    dpr = Math.min(devicePixelRatio || 1, 2); W = r.width; H = r.height;
    cv.width = W * dpr; cv.height = H * dpr; cv.style.width = `${W}px`; cv.style.height = `${H}px`;
  }
  function fit() {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const n of nodes) { x0 = Math.min(x0, n.x); x1 = Math.max(x1, n.x); y0 = Math.min(y0, n.y); y1 = Math.max(y1, n.y); }
    // marges : la légende occupe le haut, l'aide le bas
    const top = host.querySelector('.brain-ui').offsetHeight + 24, bottom = 34;
    const w = Math.max(200, x1 - x0 + 160), h = Math.max(200, y1 - y0 + 60);
    k = Math.min(2, Math.max(0.35, Math.min(W / w, (H - top - bottom) / h)));
    tx = W / 2 - ((x0 + x1) / 2) * k; ty = top + (H - top - bottom) / 2 - ((y0 + y1) / 2) * k;
  }
  const ro = new ResizeObserver(() => { resize(); });
  ro.observe(host); resize(); fit();

  function step() {
    if (heat < 0.005) return;
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j]; let dx = b.x - a.x, dy = b.y - a.y; const d2 = dx * dx + dy * dy + 0.01, dd = Math.sqrt(d2);
      const f = (a.level === 2 && b.level === 2 ? 900 : 2600) / d2; dx /= dd; dy /= dd;
      a.vx -= dx * f; a.vy -= dy * f; b.vx += dx * f; b.vy += dy * f;
    }
    for (const [a, b] of edges) {
      const rest = a.level === 0 ? 130 : 92;
      const dx = b.x - a.x, dy = b.y - a.y, dd = Math.hypot(dx, dy) || 1, f = (dd - rest) * 0.03;
      a.vx += (dx / dd) * f; a.vy += (dy / dd) * f; b.vx -= (dx / dd) * f; b.vy -= (dy / dd) * f;
    }
    for (const n of nodes) {
      if (n === root) { n.vx += -n.x * 0.05; n.vy += -n.y * 0.05; }
      if (drag?.n === n) { n.vx = n.vy = 0; continue; }
      n.x += Math.max(-8, Math.min(8, n.vx * heat)); n.y += Math.max(-8, Math.min(8, n.vy * heat));
      n.vx *= 0.8; n.vy *= 0.8;
    }
    heat *= 0.985;
  }

  function draw(now) {
    const breathe = (now - t0) / 1000;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.setTransform(dpr * k, 0, 0, dpr * k, dpr * tx, dpr * ty);
    const focus = hover ? new Set([hover, ...nb.get(hover)]) : null;
    // liens
    for (const [a, b] of edges) {
      const on = focus && focus.has(a) && focus.has(b);
      g.strokeStyle = on ? `${b.color}cc` : focus ? 'rgba(255,255,255,.04)' : 'rgba(255,255,255,.13)';
      g.lineWidth = (on ? 1.6 : 1) / Math.sqrt(k);
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
    }
    // nœuds
    for (const n of nodes) {
      const dim = focus && !focus.has(n);
      const r = n.r * (n === hover ? 1.35 : 1) + (n.level === 0 ? Math.sin(breathe * 1.6) * 0.8 : 0);
      g.globalAlpha = dim ? 0.18 : 1;
      if (!dim && (n === hover || n.level === 0)) { g.shadowColor = n.color; g.shadowBlur = n.level === 0 ? 28 : 18; }
      // anneau de surface (sépare le nœud des liens qu'il chevauche)
      g.fillStyle = '#0a0a0c'; g.beginPath(); g.arc(n.x, n.y, r + 2, 0, Math.PI * 2); g.fill();
      if (n.level === 0 && img?.complete && img.naturalWidth) {
        g.save(); g.beginPath(); g.arc(n.x, n.y, r, 0, Math.PI * 2); g.clip();
        g.drawImage(img, n.x - r, n.y - r, r * 2, r * 2); g.restore();
        g.strokeStyle = n.color; g.lineWidth = 2; g.beginPath(); g.arc(n.x, n.y, r, 0, Math.PI * 2); g.stroke();
      } else {
        g.fillStyle = n.level === 0 ? '#121216' : n.color;
        g.beginPath(); g.arc(n.x, n.y, r, 0, Math.PI * 2); g.fill();
        if (n.level === 0) { g.strokeStyle = n.color; g.lineWidth = 2; g.stroke(); }
        if (n.color2) { g.strokeStyle = n.color2; g.lineWidth = 2; g.beginPath(); g.arc(n.x, n.y, r + 3.5, 0, Math.PI * 2); g.stroke(); }
      }
      g.shadowBlur = 0;
      if (n.level === 0 && !(img?.complete && img.naturalWidth)) {
        g.fillStyle = n.color; g.font = '800 15px Inter, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(n.initials, n.x, n.y + 1);
      }
      if (n.conf === 'ok' && !dim) { g.fillStyle = '#3bff8a'; g.beginPath(); g.arc(n.x + r * 0.8, n.y - r * 0.8, 2.2, 0, Math.PI * 2); g.fill(); }
      // étiquettes : centre et catégories toujours, éléments si zoom suffisant ou mis en évidence
      const showLabel = n.level < 2 || k > 0.55 || (focus && focus.has(n));
      if (showLabel && !dim) {
        g.textAlign = 'center'; g.textBaseline = 'top';
        g.font = n.level === 0 ? '700 14px Inter, system-ui, sans-serif' : n.level === 1 ? '600 12px Inter, system-ui, sans-serif' : '400 11px Inter, system-ui, sans-serif';
        const text = n.level === 1 ? `${n.label} · ${n.count}` : n.label.length > 34 && n !== hover ? `${n.label.slice(0, 32)}…` : n.label;
        g.lineWidth = 4; g.strokeStyle = '#0a0a0c'; g.strokeText(text, n.x, n.y + r + 6);
        g.fillStyle = n.level === 2 ? '#c9c9cf' : '#f4f4f6'; g.fillText(text, n.x, n.y + r + 6);
      }
      g.globalAlpha = 1;
    }
  }
  function loop(now) { step(); draw(now); raf = requestAnimationFrame(loop); }
  raf = requestAnimationFrame(loop);

  // ---------- interactions ----------
  const toWorld = (e) => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left - tx) / k, y: (e.clientY - r.top - ty) / k, sx: e.clientX - r.left, sy: e.clientY - r.top }; };
  const pick = (p) => { let best = null, bd = Infinity; for (const n of nodes) { const d = Math.hypot(n.x - p.x, n.y - p.y); if (d < Math.max(n.r + 6, 12 / k) && d < bd) { best = n; bd = d; } } return best; };
  const ACT = { copy: 'clic : copier', open: 'clic : ouvrir le lien', fiche: 'clic : ouvrir cette fiche', archive: 'clic : ouvrir l\'archive', file: 'clic : ouvrir le fichier' };
  function showTip(n, p) {
    if (!n || n.level === 0) { tip.hidden = true; return; }
    tip.innerHTML = '';
    const b = document.createElement('b'); b.textContent = n.level === 1 ? `${n.label} (${n.count})` : n.label;
    tip.append(b);
    if (n.hint) { const s = document.createElement('span'); s.textContent = n.hint; tip.append(s); }
    if (n.act) { const s = document.createElement('i'); s.textContent = ACT[n.act]; tip.append(s); }
    tip.hidden = false;
    tip.style.left = `${Math.min(W - tip.offsetWidth - 8, p.sx + 14)}px`; tip.style.top = `${Math.max(8, p.sy - tip.offsetHeight - 10)}px`;
  }
  cv.addEventListener('pointerdown', (e) => {
    const p = toWorld(e), n = pick(p);
    drag = n ? { n, moved: false } : { pan: true, x: e.clientX - tx, y: e.clientY - ty, moved: false };
    cv.setPointerCapture(e.pointerId); heat = Math.max(heat, 0.5);
  });
  cv.addEventListener('pointermove', (e) => {
    const p = toWorld(e);
    if (drag?.pan) { tx = e.clientX - drag.x; ty = e.clientY - drag.y; drag.moved = true; return; }
    if (drag?.n) { drag.n.x = p.x; drag.n.y = p.y; drag.moved = true; heat = Math.max(heat, 0.35); tip.hidden = true; return; }
    const n = pick(p); hover = n; cv.style.cursor = n?.act ? 'pointer' : n ? 'grab' : 'default';
    showTip(n, p);
  });
  cv.addEventListener('pointerleave', () => { if (!drag) { hover = null; tip.hidden = true; } });
  cv.addEventListener('pointerup', () => {
    const d0 = drag; drag = null;
    if (d0?.n && !d0.moved && d0.n.act) ctx.onAction(d0.n);
  });
  cv.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = cv.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
    const nk = Math.min(3, Math.max(0.3, k * (e.deltaY < 0 ? 1.12 : 0.89)));
    tx = sx - ((sx - tx) / k) * nk; ty = sy - ((sy - ty) / k) * nk; k = nk;
  }, { passive: false });
  host.querySelector('[data-b=fit]').addEventListener('click', () => { heat = 0.3; fit(); });
  host.querySelector('[data-b=full]').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen(); else host.requestFullscreen?.().then(() => setTimeout(() => { resize(); fit(); }, 60));
  });
  document.addEventListener('fullscreenchange', onFs);
  function onFs() { setTimeout(() => { resize(); fit(); }, 60); }
  // quand la mise en page a bougé (cerveau monté avant d'être visible), on recentre une fois
  setTimeout(() => { resize(); fit(); }, 120);
  setTimeout(() => fit(), 1400);

  // pour les tests automatiques : position à l'écran de chaque nœud
  host.brainNodes = () => nodes.map((n) => ({ label: n.label, level: n.level, act: n.act || null, x: n.x * k + tx, y: n.y * k + ty }));
  return {
    destroy() { cancelAnimationFrame(raf); ro.disconnect(); document.removeEventListener('fullscreenchange', onFs); },
    stats: { nodes: nodes.length, edges: edges.length, hubs: hubsL.map((h) => `${h.label}:${h.count}`) },
  };
}
