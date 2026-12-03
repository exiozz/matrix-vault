// Affiche du HTML envoyé par la page principale (même origine uniquement) :
//  - mode 'archive' : page archivée, dans un cadre isolé (sandbox vide : aucun script, aucun formulaire) ;
//  - mode 'print'   : rapport de fiche, remplace cette page puis lance l'impression.
// La CSP de cette page autorise les styles en ligne ; les scripts restent limités à ce fichier.
const from = window.opener || (window.parent !== window ? window.parent : null);

addEventListener('message', (e) => {
  if (e.origin !== location.origin || e.source !== from || typeof e.data?.html !== 'string') return;
  if (e.data.mode === 'print') {
    const doc = new DOMParser().parseFromString(e.data.html, 'text/html');
    doc.querySelectorAll('script').forEach((s) => s.remove());
    document.replaceChild(document.adoptNode(doc.documentElement), document.documentElement);
    setTimeout(() => print(), 400);
    return;
  }
  let f = document.querySelector('body > iframe');
  if (!f) {
    f = document.createElement('iframe');
    f.setAttribute('sandbox', '');
    f.referrerPolicy = 'no-referrer';
    f.title = 'Page archivée';
    document.body.append(f);
  }
  f.srcdoc = e.data.html;
});

from?.postMessage({ vueReady: true }, location.origin);
