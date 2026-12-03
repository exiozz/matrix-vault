// Démarrage : insère le HTML de chaque onglet (docs/onglets/*.html) à sa place dans index.html,
// puis lance l'appli. app.js s'attend à trouver tous les éléments, il ne démarre donc qu'après.
// La CSP interdit les attributs style="" : le HTML généré met data-style="", appliqué ici via el.style (autorisé).
const applyStyle = (el) => { el.style.cssText = el.getAttribute('data-style'); el.removeAttribute('data-style'); };
new MutationObserver((ms) => {
  for (const m of ms) for (const n of m.addedNodes) {
    if (n.nodeType !== 1) continue;
    if (n.hasAttribute('data-style')) applyStyle(n);
    n.querySelectorAll('[data-style]').forEach(applyStyle);
  }
}).observe(document.documentElement, { childList: true, subtree: true });

const slots = [...document.querySelectorAll('[data-onglet]')];
try {
  const parts = await Promise.all(slots.map(async (el) => {
    const r = await fetch(el.dataset.onglet, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`${el.dataset.onglet} : ${r.status}`);
    return r.text();
  }));
  slots.forEach((el, i) => { el.outerHTML = parts[i]; });
  await import('./app.js');
} catch (err) {
  console.error(err);
  document.body.insertAdjacentHTML('beforeend', `<p class="boot-err">Le site n'a pas pu se charger complètement (${String(err.message).replace(/[<&]/g, '')}). Recharge la page.</p>`);
}
