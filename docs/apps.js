// ====================================================================================
//  APPLICATIONS de l'onglet « Applications »
//  Pour en ajouter une : copie un bloc { … }, colle-le à la suite (n'oublie pas la virgule
//  entre deux blocs), et remplis les champs. Enregistre, pousse sur GitHub : c'est en ligne.
//
//    id     identifiant unique, sans espace (ex : 'monapp')
//    name   nom affiché
//    url    adresse complète (https://…)
//    glyph  un symbole ou un emoji pour l'icône (ex : '◐', '🔐', '⚡')
//    desc   une ou deux phrases
//    tags   petites étiquettes (liste, peut être vide : [])
//    embed  true  = bouton « Ouvrir ici » (l'appli s'affiche dans le site)
//           false = seulement « Nouvel onglet » (pour les sites qui refusent d'être intégrés)
// ====================================================================================
export const APPS = [
  {
    id: 'obscura',
    name: 'Obscura',
    url: 'https://exiozz.github.io/obscura/',
    glyph: '◐',
    desc: 'Transfert de fichiers chiffré de bout en bout (AES-256-GCM), de PC à PC, sans limite de taille et sans rien stocker. La clé reste dans le lien.',
    tags: ['pair à pair', 'sans limite', 'AES-256'],
    embed: true,
  },
  {
    id: 'secucrypt',
    name: 'SecuCrypt',
    url: 'https://secucrypt.vercel.app/',
    glyph: '⬢',
    desc: 'Outil de chiffrement de l\'équipe.',
    tags: ['chiffrement'],
    embed: true,
  },
  {
    id: 'leakfun',
    name: 'Leak.fun',
    url: 'https://leakfun.com',
    glyph: '⚡',
    desc: 'searcher',
    tags: ['searcher', 'data'],
    embed: false,
  },
  {
    id: 'brixhub',
    name: 'BrihHub',
    url: 'https://brixhub.to',
    glyph: '💯',
    desc: 'searcher',
    tags: ['searcher', 'data'],
    embed: false,
  },
];
