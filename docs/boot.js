// Démarrage : insère le HTML de chaque onglet (docs/onglets/*.html) à sa place dans index.html,
// puis lance l'appli. app.js s'attend à trouver tous les éléments, il ne démarre donc qu'après.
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
  document.body.insertAdjacentHTML('beforeend', `<p style="position:fixed;inset:auto 16px 16px;z-index:999;padding:12px 16px;border-radius:12px;background:#2a0710;color:#fff;font:14px system-ui">Le site n'a pas pu se charger complètement (${String(err.message).replace(/[<&]/g, '')}). Recharge la page.</p>`);
}
