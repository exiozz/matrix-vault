// Onglet OSINT : outils intégrés (sources publiques uniquement) + annuaire d'outils légaux.
// Tout tourne dans le navigateur ; seules des API publiques sont appelées (DNS, RDAP, crt.sh, Wayback, ipwho.is).

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const link = (url, label) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label || url)}</a>`;
const kv = (rows) => `<dl class="kv">${rows.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
const host = (s) => String(s).trim().replace(/^[a-z]+:\/\//i, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').toLowerCase();

// avatar Gravatar absent : remplacé par « aucun » (pas d'attribut onerror, bloqué par la CSP)
document.addEventListener('error', (e) => { if (e.target instanceof HTMLImageElement && e.target.classList.contains('grav')) e.target.replaceWith('aucun'); }, true);

async function getJSON(url, opts) {
  const r = await fetch(url, opts);
  if (!r.ok) throw new Error(`${new URL(url).host} a répondu ${r.status}`);
  return r.json();
}

const DNS_TYPES = { A: 1, AAAA: 28, CNAME: 5, MX: 15, NS: 2, TXT: 16, SOA: 6, CAA: 257 };
const DNS_NAMES = Object.fromEntries(Object.entries(DNS_TYPES).map(([k, v]) => [v, k]));
async function doh(name, type) {
  const j = await getJSON(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`, { headers: { accept: 'application/dns-json' } });
  return (j.Answer || []).map((a) => ({ type: DNS_NAMES[a.type] || a.type, data: a.data, ttl: a.TTL }));
}

function vcardName(entity) {
  const v = entity?.vcardArray?.[1] || [];
  return (v.find((x) => x[0] === 'fn') || [])[3] || entity?.handle;
}

function rdapSummary(j) {
  const ev = Object.fromEntries((j.events || []).map((e) => [e.eventAction, e.eventDate?.slice(0, 10)]));
  const role = (r) => (j.entities || []).filter((e) => (e.roles || []).includes(r)).map(vcardName).filter(Boolean).join(', ');
  return kv([
    ['Objet', esc(j.ldhName || j.name || j.handle)],
    ['Plage', j.startAddress ? esc(`${j.startAddress} – ${j.endAddress}`) : ''],
    ['Pays', esc(j.country)],
    ['Registrar', esc(role('registrar'))],
    ['Titulaire', esc(role('registrant'))],
    ['Contact abus', esc(role('abuse'))],
    ['Création', esc(ev.registration)],
    ['Expiration', esc(ev.expiration)],
    ['Modifié', esc(ev['last changed'])],
    ['Statut', esc((j.status || []).join(', '))],
    ['Serveurs DNS', esc((j.nameservers || []).map((n) => n.ldhName).join(', '))],
  ]) + `<details><summary>JSON brut</summary><pre>${esc(JSON.stringify(j, null, 2))}</pre></details>`;
}

const USER_SITES = [
  ['GitHub', 'https://github.com/{}'], ['GitLab', 'https://gitlab.com/{}'], ['X / Twitter', 'https://x.com/{}'],
  ['Instagram', 'https://www.instagram.com/{}/'], ['TikTok', 'https://www.tiktok.com/@{}'], ['YouTube', 'https://www.youtube.com/@{}'],
  ['Twitch', 'https://www.twitch.tv/{}'], ['Reddit', 'https://www.reddit.com/user/{}'], ['Pinterest', 'https://www.pinterest.com/{}/'],
  ['Snapchat', 'https://www.snapchat.com/add/{}'], ['Telegram', 'https://t.me/{}'], ['Threads', 'https://www.threads.net/@{}'],
  ['Bluesky', 'https://bsky.app/profile/{}.bsky.social'], ['Mastodon.social', 'https://mastodon.social/@{}'], ['Facebook', 'https://www.facebook.com/{}'],
  ['VK', 'https://vk.com/{}'], ['Medium', 'https://medium.com/@{}'], ['Dev.to', 'https://dev.to/{}'],
  ['Steam', 'https://steamcommunity.com/id/{}'], ['SoundCloud', 'https://soundcloud.com/{}'], ['Behance', 'https://www.behance.net/{}'],
  ['Dribbble', 'https://dribbble.com/{}'], ['Vimeo', 'https://vimeo.com/{}'], ['Flickr', 'https://www.flickr.com/people/{}'],
  ['Keybase', 'https://keybase.io/{}'], ['Hacker News', 'https://news.ycombinator.com/user?id={}'], ['Linktree', 'https://linktr.ee/{}'],
  ['Patreon', 'https://www.patreon.com/{}'], ['Chess.com', 'https://www.chess.com/member/{}'], ['Lichess', 'https://lichess.org/@/{}'],
  ['Replit', 'https://replit.com/@{}'], ['npm', 'https://www.npmjs.com/~{}'], ['PyPI', 'https://pypi.org/user/{}/'],
  ['Docker Hub', 'https://hub.docker.com/u/{}'], ['Kaggle', 'https://www.kaggle.com/{}'], ['CodePen', 'https://codepen.io/{}'],
  ['About.me', 'https://about.me/{}'], ['Gravatar', 'https://gravatar.com/{}'], ['Roblox', 'https://www.roblox.com/search/users?keyword={}'],
];

const SEARCH_ENGINES = [
  ['Google', 'https://www.google.com/search?q='], ['Bing', 'https://www.bing.com/search?q='],
  ['DuckDuckGo', 'https://duckduckgo.com/?q='], ['Yandex', 'https://yandex.com/search/?text='], ['Brave', 'https://search.brave.com/search?q='],
];
const engineLinks = (q) => SEARCH_ENGINES.map(([n, u]) => link(u + encodeURIComponent(q), n)).join(' · ');

async function digest(algo, buf) {
  return [...new Uint8Array(await crypto.subtle.digest(algo, buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const b64enc = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const b64dec = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').replace(/\s/g, '')), (c) => c.charCodeAt(0)));

// Catégories des outils (onglets de la boîte à outils). local = rien n'est envoyé nulle part.
export const TOOL_CATS = [['reseau', 'Réseau'], ['cyber', 'Cybersécurité'], ['osint', 'OSINT'], ['util', 'Utilitaires']];
const BASE_CAT = { dns: 'reseau', whois: 'reseau', ip: 'reseau', subs: 'reseau', wayback: 'osint', email: 'osint', user: 'osint', dorks: 'osint', revimg: 'osint', exif: 'osint', hash: 'cyber', decode: 'util' };
const BASE_LOCAL = new Set(['user', 'dorks', 'revimg', 'exif', 'hash', 'decode']);

export const TOOLS = [
  {
    id: 'dns', title: 'DNS', desc: 'Tous les enregistrements d\'un domaine (A, AAAA, MX, TXT, NS, CNAME, SOA, CAA).',
    inputs: [{ name: 'q', placeholder: 'exemple.com' }],
    async run({ q }) {
      const d = host(q);
      const res = await Promise.all(Object.keys(DNS_TYPES).map((t) => doh(d, t).catch(() => [])));
      const seen = new Set();
      const rows = res.flat().filter((a) => { const k = a.type + a.data; if (seen.has(k)) return false; seen.add(k); return true; });
      if (!rows.length) return '<p class="muted">Aucun enregistrement.</p>';
      return `<table class="tbl"><tr><th>Type</th><th>Valeur</th><th>TTL</th></tr>${rows.map((a) => `<tr><td>${esc(a.type)}</td><td>${esc(a.data)}</td><td>${a.ttl}</td></tr>`).join('')}</table>`;
    },
  },
  {
    id: 'whois', title: 'WHOIS / RDAP', desc: 'Registrar, dates, statut d\'un domaine — ou propriétaire réseau d\'une IP.',
    inputs: [{ name: 'q', placeholder: 'exemple.com ou 8.8.8.8' }],
    async run({ q }) {
      const v = host(q);
      const kind = /^[\d.]+$|:/.test(v) ? 'ip' : 'domain';
      return rdapSummary(await getJSON(`https://rdap.org/${kind}/${encodeURIComponent(v)}`));
    },
  },
  {
    id: 'ip', title: 'IP', desc: 'Localisation approximative, opérateur et ASN d\'une adresse IP publique.',
    inputs: [{ name: 'q', placeholder: '8.8.8.8' }],
    async run({ q }) {
      const j = await getJSON(`https://ipwho.is/${encodeURIComponent(q.trim())}`);
      if (j.success === false) throw new Error(j.message || 'IP invalide');
      return kv([
        ['IP', esc(`${j.ip} (${j.type})`)],
        ['Lieu', esc([j.city, j.region, j.country].filter(Boolean).join(', '))],
        ['Coordonnées', j.latitude != null ? link(`https://www.openstreetmap.org/?mlat=${j.latitude}&mlon=${j.longitude}#map=10/${j.latitude}/${j.longitude}`, `${j.latitude}, ${j.longitude}`) : ''],
        ['Opérateur', esc(j.connection?.isp)],
        ['Organisation', esc(j.connection?.org)],
        ['ASN', j.connection?.asn ? link(`https://bgp.he.net/AS${j.connection.asn}`, `AS${j.connection.asn}`) : ''],
        ['Fuseau', esc(j.timezone?.id)],
        ['Plus', [link(`https://www.shodan.io/host/${j.ip}`, 'Shodan'), link(`https://www.abuseipdb.com/check/${j.ip}`, 'AbuseIPDB'), link(`https://www.virustotal.com/gui/ip-address/${j.ip}`, 'VirusTotal')].join(' · ')],
      ]) + '<p class="muted">Géolocalisation IP = ville/opérateur, jamais une adresse précise.</p>';
    },
  },
  {
    id: 'subs', title: 'Sous-domaines', desc: 'Via les journaux Certificate Transparency (crt.sh). Peut prendre ~30 s.',
    inputs: [{ name: 'q', placeholder: 'exemple.com' }],
    async run({ q }) {
      const d = host(q);
      const j = await getJSON(`https://crt.sh/?q=${encodeURIComponent('%.' + d)}&output=json`);
      const names = [...new Set(j.flatMap((c) => c.name_value.split('\n')).map((n) => n.trim().replace(/^\*\./, '').toLowerCase()).filter((n) => /^[a-z0-9.-]+$/.test(n) && (n === d || n.endsWith('.' + d))))].sort();
      return `<p class="muted">${names.length} noms uniques</p><pre>${esc(names.join('\n'))}</pre>`;
    },
  },
  {
    id: 'wayback', title: 'Archives web', desc: 'Dernière capture Wayback Machine d\'une URL + liens vers les autres archives.',
    inputs: [{ name: 'q', placeholder: 'https://exemple.com/page' }],
    async run({ q }) {
      const u = q.trim();
      const j = await getJSON(`https://archive.org/wayback/available?url=${encodeURIComponent(u)}`);
      const snap = j.archived_snapshots?.closest;
      const ts = snap?.timestamp;
      return kv([
        ['Dernière capture', snap ? link(snap.url, `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)} ${ts.slice(8, 10)}:${ts.slice(10, 12)}`) : 'aucune'],
        ['Historique', link(`https://web.archive.org/web/*/${u}`, 'calendrier Wayback')],
        ['Toutes les URLs', link(`https://web.archive.org/web/*/${host(u)}/*`, `${host(u)}/*`)],
        ['archive.today', link(`https://archive.ph/${u}`, 'archive.ph')],
      ]);
    },
  },
  {
    id: 'email', title: 'Email', desc: 'Configuration mail du domaine (MX, SPF, DMARC), Gravatar public, liens de vérification.',
    inputs: [{ name: 'q', placeholder: 'nom@exemple.com' }],
    async run({ q }) {
      const email = q.trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Adresse invalide');
      const d = email.split('@')[1];
      const [mx, txt, dmarc] = await Promise.all([doh(d, 'MX'), doh(d, 'TXT'), doh('_dmarc.' + d, 'TXT')]);
      const spf = txt.map((a) => a.data).find((t) => t.includes('v=spf1'));
      const hash = await digest('SHA-256', new TextEncoder().encode(email));
      return kv([
        ['Domaine', esc(d)],
        ['MX', esc(mx.map((a) => a.data).join(', ') || 'aucun — le domaine ne reçoit pas de mail')],
        ['SPF', esc(spf || 'absent')],
        ['DMARC', esc(dmarc.map((a) => a.data).join(' ') || 'absent')],
        ['Gravatar', `<img class="grav" alt="" src="https://gravatar.com/avatar/${hash}?d=404&s=80"> ${link(`https://gravatar.com/${hash}`, 'profil')}`],
        ['Fuites connues', link('https://haveibeenpwned.com/', 'Have I Been Pwned')],
        ['Recherche', engineLinks(`"${email}"`)],
      ]);
    },
  },
  {
    id: 'user', title: 'Pseudo', desc: `Liens directs vers le profil sur ${USER_SITES.length} plateformes.`,
    inputs: [{ name: 'q', placeholder: 'pseudo' }],
    async run({ q }) {
      const u = q.trim().replace(/^@/, '');
      if (!/^[\w.-]{1,40}$/.test(u)) throw new Error('Pseudo invalide');
      return `<div class="links">${USER_SITES.map(([n, url]) => link(url.replace('{}', encodeURIComponent(u)), n)).join('')}</div>
        <p class="muted">Vérification automatique : ${link('https://whatsmyname.app/', 'WhatsMyName')} · ${link('https://github.com/sherlock-project/sherlock', 'Sherlock')} · ${link('https://github.com/soxoj/maigret', 'Maigret')}</p>
        <p>Recherche web : ${engineLinks(`"${u}"`)}</p>`;
    },
  },
  {
    id: 'dorks', title: 'Dorks', desc: 'Construit une requête avancée et l\'ouvre sur 5 moteurs. Remplis seulement ce qui sert.',
    inputs: [
      { name: 'words', placeholder: 'mots-clés' }, { name: 'exact', placeholder: 'phrase exacte' },
      { name: 'site', placeholder: 'site: (domaine)' }, { name: 'filetype', placeholder: 'filetype: pdf, xlsx…' },
      { name: 'intitle', placeholder: 'intitle:' }, { name: 'inurl', placeholder: 'inurl:' },
      { name: 'not', placeholder: 'exclure (mots séparés par espace)' }, { name: 'after', placeholder: 'après (AAAA-MM-JJ)' },
    ],
    async run(v) {
      const parts = [
        v.words, v.exact && `"${v.exact}"`, v.site && `site:${host(v.site)}`, v.filetype && `filetype:${v.filetype.replace(/^\./, '')}`,
        v.intitle && `intitle:"${v.intitle}"`, v.inurl && `inurl:${v.inurl}`,
        ...(v.not || '').split(/\s+/).filter(Boolean).map((w) => `-${w}`), v.after && `after:${v.after}`,
      ].filter(Boolean);
      if (!parts.length) throw new Error('Remplis au moins un champ');
      const q = parts.join(' ');
      let out = `<pre>${esc(q)}</pre><p>${engineLinks(q)}</p>`;
      if (v.site) {
        const d = host(v.site);
        const presets = [
          ['Documents publics', `site:${d} (filetype:pdf OR filetype:doc OR filetype:docx OR filetype:xlsx OR filetype:pptx)`],
          ['Sous-domaines indexés', `site:*.${d} -site:www.${d}`],
          ['Mentions ailleurs', `"${d}" -site:${d}`],
          ['Profils pros', `site:linkedin.com "${d}"`],
          ['Code public', `site:github.com "${d}"`],
        ];
        out += `<p class="muted">Recettes pour ${esc(d)} :</p><ul class="presets">${presets.map(([n, p]) => `<li>${esc(n)} — ${link('https://www.google.com/search?q=' + encodeURIComponent(p), p)}</li>`).join('')}</ul>`;
      }
      return out;
    },
  },
  {
    id: 'revimg', title: 'Image inversée', desc: 'Retrouve d\'où vient une image publique (URL) sur 4 moteurs.',
    inputs: [{ name: 'q', placeholder: 'https://…/image.jpg' }],
    async run({ q }) {
      const u = encodeURIComponent(q.trim());
      return `<div class="links">${[
        ['Google Lens', `https://lens.google.com/uploadbyurl?url=${u}`], ['Bing Visual', `https://www.bing.com/images/search?view=detailv2&iss=sbi&q=imgurl:${u}`],
        ['Yandex', `https://yandex.com/images/search?rpt=imageview&url=${u}`], ['TinEye', `https://tineye.com/search?url=${u}`],
      ].map(([n, url]) => link(url, n)).join('')}</div><p class="muted">Pour un fichier local : utilise l'outil EXIF puis dépose l'image directement sur ces sites.</p>`;
    },
  },
  {
    id: 'exif', title: 'Métadonnées EXIF', desc: 'Appareil, date, logiciel, GPS d\'une photo. Le fichier ne quitte pas ton navigateur.',
    inputs: [{ name: 'file', type: 'file', accept: 'image/*' }],
    async run({ file }) {
      if (!file) throw new Error('Choisis une image');
      const exifr = (await import('https://cdn.jsdelivr.net/npm/exifr@7.1.3/dist/full.esm.mjs')).default;
      const data = await exifr.parse(file, true).catch(() => null);
      if (!data) return '<p class="muted">Aucune métadonnée (souvent supprimées par les réseaux sociaux).</p>';
      const gps = data.latitude != null ? link(`https://www.openstreetmap.org/?mlat=${data.latitude}&mlon=${data.longitude}#map=16/${data.latitude}/${data.longitude}`, `${data.latitude.toFixed(6)}, ${data.longitude.toFixed(6)}`) : '';
      const main = kv([
        ['Appareil', esc([data.Make, data.Model].filter(Boolean).join(' '))], ['Objectif', esc(data.LensModel)],
        ['Prise de vue', esc(data.DateTimeOriginal?.toLocaleString?.('fr-FR') || data.DateTimeOriginal)],
        ['Logiciel', esc(data.Software)], ['Auteur', esc(data.Artist || data.Copyright)],
        ['Dimensions', esc(data.ExifImageWidth && `${data.ExifImageWidth} × ${data.ExifImageHeight}`)],
        ['GPS', gps], ['Altitude', esc(data.GPSAltitude && `${Math.round(data.GPSAltitude)} m`)],
      ]);
      const all = Object.entries(data).filter(([, v]) => typeof v !== 'object' || v instanceof Date).map(([k, v]) => `${k}: ${v instanceof Date ? v.toISOString() : v}`).join('\n');
      return main + `<details><summary>Tout (${Object.keys(data).length} champs)</summary><pre>${esc(all)}</pre></details>`;
    },
  },
  {
    id: 'hash', title: 'Empreinte (hash)', desc: 'SHA-1 / 256 / 512 d\'un fichier (≤ 500 Mo) ou d\'un texte — pour comparer avec VirusTotal.',
    inputs: [{ name: 'file', type: 'file' }, { name: 'text', placeholder: '…ou un texte' }],
    async run({ file, text }) {
      let buf;
      if (file) { if (file.size > 500 * 1024 ** 2) throw new Error('Fichier > 500 Mo'); buf = await file.arrayBuffer(); }
      else if (text) buf = new TextEncoder().encode(text);
      else throw new Error('Choisis un fichier ou tape un texte');
      const [s1, s256, s512] = await Promise.all(['SHA-1', 'SHA-256', 'SHA-512'].map((a) => digest(a, buf)));
      return kv([['SHA-1', `<code>${s1}</code>`], ['SHA-256', `<code>${s256}</code>`], ['SHA-512', `<code class="wrap">${s512}</code>`],
        ['VirusTotal', link(`https://www.virustotal.com/gui/file/${s256}`, 'chercher ce hash')]]);
    },
  },
  {
    id: 'decode', title: 'Décodeur', desc: 'Base64, URL, hexadécimal, ROT13, timestamp Unix.',
    inputs: [
      { name: 'op', type: 'select', options: [['b64d', 'Base64 → texte'], ['b64e', 'texte → Base64'], ['urld', 'URL → texte'], ['urle', 'texte → URL'], ['hexd', 'hex → texte'], ['hexe', 'texte → hex'], ['rot13', 'ROT13'], ['unix', 'timestamp → date']] },
      { name: 'q', type: 'textarea', placeholder: 'entrée' },
    ],
    async run({ op, q }) {
      const s = q || '';
      const out = {
        b64d: () => b64dec(s), b64e: () => b64enc(s), urld: () => decodeURIComponent(s.replace(/\+/g, ' ')), urle: () => encodeURIComponent(s),
        hexd: () => new TextDecoder().decode(Uint8Array.from(s.replace(/[^0-9a-f]/gi, '').match(/.{2}/g) || [], (h) => parseInt(h, 16))),
        hexe: () => [...new TextEncoder().encode(s)].map((b) => b.toString(16).padStart(2, '0')).join(' '),
        rot13: () => s.replace(/[a-z]/gi, (c) => String.fromCharCode((c <= 'Z' ? 90 : 122) >= (c = c.charCodeAt(0) + 13) ? c : c - 26)),
        unix: () => { const n = Number(s.trim()); const d = new Date(n < 1e12 ? n * 1000 : n); if (isNaN(d)) throw new Error('Nombre invalide'); return `${d.toISOString()}\n${d.toLocaleString('fr-FR')}`; },
      }[op]();
      return `<pre>${esc(out)}</pre>`;
    },
  },
  // =================== nouveaux outils ===================
  // ---------- réseau ----------
  {
    id: 'ptr', cat: 'reseau', title: 'DNS inverse', desc: 'Nom d\'hôte associé à une adresse IP (enregistrement PTR).',
    inputs: [{ name: 'q', placeholder: '8.8.8.8' }],
    async run({ q }) {
      const ip = q.trim();
      let name;
      if (/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) name = `${ip.split('.').reverse().join('.')}.in-addr.arpa`;
      else if (ip.includes(':')) {
        const parts = ip.split('::'); const head = parts[0] ? parts[0].split(':') : []; const tail = parts[1] ? parts[1].split(':') : [];
        const full = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail].map((h) => h.padStart(4, '0')).join('');
        name = `${full.split('').reverse().join('.')}.ip6.arpa`;
      } else throw new Error('Adresse IP attendue');
      const ans = await doh(name, 'PTR').catch(() => []);
      return ans.length ? kv(ans.map((a) => ['Nom', esc(a.data.replace(/\.$/, ''))])) : '<p class="muted">Aucun nom inverse (PTR) publié pour cette IP.</p>';
    },
  },
  {
    id: 'cidr', cat: 'reseau', local: true, title: 'Calculateur de sous-réseau', desc: 'Réseau, masque, broadcast, plage d\'hôtes d\'un bloc IPv4 (ex : 192.168.1.10/24).',
    inputs: [{ name: 'q', placeholder: '192.168.1.10/24' }],
    async run({ q }) {
      const m = /^\s*((?:\d{1,3}\.){3}\d{1,3})\s*\/\s*(\d{1,2})\s*$/.exec(q);
      if (!m || +m[2] > 32) throw new Error('Format attendu : a.b.c.d/nn (nn de 0 à 32)');
      const oct = m[1].split('.').map(Number);
      if (oct.some((o) => o > 255)) throw new Error('Octet invalide');
      const ip = ((oct[0] << 24) >>> 0) + (oct[1] << 16) + (oct[2] << 8) + oct[3], bits = +m[2];
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      const net = (ip & mask) >>> 0, bc = (net | (~mask >>> 0)) >>> 0;
      const s = (n) => [24, 16, 8, 0].map((sh) => (n >>> sh) & 255).join('.');
      const hosts = bits >= 31 ? 2 ** (32 - bits) : 2 ** (32 - bits) - 2;
      const cls = oct[0] === 10 || (oct[0] === 172 && oct[1] >= 16 && oct[1] <= 31) || (oct[0] === 192 && oct[1] === 168) ? 'privée (RFC 1918)' : oct[0] === 127 ? 'boucle locale' : oct[0] >= 224 ? 'multicast / réservée' : 'publique';
      return kv([['Réseau', `<code>${s(net)}/${bits}</code>`], ['Masque', `<code>${s(mask)}</code>`], ['Masque inverse', `<code>${s(~mask >>> 0)}</code>`],
        ['Broadcast', `<code>${s(bc)}</code>`], ['Hôtes', bits >= 31 ? `<code>${s(net)} – ${s(bc)}</code>` : `<code>${s(net + 1)} – ${s(bc - 1)}</code>`],
        ['Nombre d\'hôtes', esc(hosts.toLocaleString('fr-FR'))], ['Type d\'adresse', esc(cls)]]);
    },
  },
  {
    id: 'http', cat: 'reseau', net: true, title: 'En-têtes & redirections', desc: 'Suit les redirections d\'une adresse et affiche les en-têtes HTTP de la réponse finale.',
    inputs: [{ name: 'q', placeholder: 'https://exemple.com' }],
    async run({ q }, ctx) {
      const u = /^https?:\/\//i.test(q.trim()) ? q.trim() : `https://${q.trim()}`;
      const r = await ctx.net(`/api/net/http?u=${encodeURIComponent(u)}`);
      const chain = r.chain.map((h, i) => `<tr><td>${i + 1}</td><td>${esc(h.status)}</td><td class="wrap">${esc(h.url)}</td></tr>`).join('');
      const heads = Object.entries(r.headers).sort().map(([k, v]) => `<tr><td>${esc(k)}</td><td class="wrap">${esc(v)}</td></tr>`).join('');
      return kv([['Adresse finale', link(r.final)], ['Statut', esc(r.status)], ['Redirections', esc(r.chain.length - 1)], ['Temps', esc(`${r.ms} ms`)], ['Serveur', esc(r.headers.server)]])
        + `<h4 class="out-h">Chaîne</h4><table class="tbl"><tr><th>#</th><th>Code</th><th>Adresse</th></tr>${chain}</table>`
        + `<details><summary>${Object.keys(r.headers).length} en-têtes</summary><table class="tbl">${heads}</table></details>`;
    },
  },
  {
    id: 'certs', cat: 'reseau', title: 'Certificats TLS', desc: 'Certificats émis pour un domaine (journaux Certificate Transparency) : émetteur, validité, noms couverts.',
    inputs: [{ name: 'q', placeholder: 'exemple.com' }],
    async run({ q }) {
      const d = host(q);
      const j = await getJSON(`https://crt.sh/?q=${encodeURIComponent(d)}&output=json`);
      const seen = new Set();
      const rows = j.filter((c) => !seen.has(c.serial_number) && seen.add(c.serial_number)).sort((a, b) => b.not_before.localeCompare(a.not_before)).slice(0, 25);
      const now = new Date().toISOString();
      if (!rows.length) return '<p class="muted">Aucun certificat trouvé.</p>';
      return `<p class="muted">${seen.size} certificats · 25 plus récents</p><table class="tbl"><tr><th>Du</th><th>Au</th><th>Émetteur</th><th>Noms</th></tr>${rows.map((c) => `<tr><td>${esc(c.not_before.slice(0, 10))}</td><td>${c.not_after < now ? '<span class="err">' : ''}${esc(c.not_after.slice(0, 10))}${c.not_after < now ? ' (expiré)</span>' : ''}</td><td>${esc((/O=([^,]+)/.exec(c.issuer_name) || [, c.issuer_name])[1])}</td><td class="wrap">${esc(c.name_value.split('\n').slice(0, 4).join(', '))}</td></tr>`).join('')}</table>`;
    },
  },
  {
    id: 'dnscmp', cat: 'reseau', title: 'Propagation DNS', desc: 'Compare la réponse de 2 résolveurs publics (Cloudflare, Google) pour un enregistrement.',
    inputs: [{ name: 'q', placeholder: 'exemple.com' }, { name: 'type', type: 'select', options: [['A', 'A'], ['AAAA', 'AAAA'], ['MX', 'MX'], ['TXT', 'TXT'], ['NS', 'NS'], ['CNAME', 'CNAME']] }],
    async run({ q, type }) {
      const d = host(q);
      const [cf, gg] = await Promise.all([
        doh(d, type).catch(() => null),
        getJSON(`https://dns.google/resolve?name=${encodeURIComponent(d)}&type=${type}`).then((j) => (j.Answer || []).map((a) => ({ data: a.data, ttl: a.TTL }))).catch(() => null),
      ]);
      const f = (l) => (l === null ? '<span class="err">erreur</span>' : l.length ? l.map((a) => esc(a.data)).sort().join('<br>') : '<span class="muted">aucune réponse</span>');
      const same = cf && gg && JSON.stringify(cf.map((a) => a.data).sort()) === JSON.stringify(gg.map((a) => a.data).sort());
      return `<table class="tbl"><tr><th>Cloudflare 1.1.1.1</th><th>Google 8.8.8.8</th></tr><tr><td>${f(cf)}</td><td>${f(gg)}</td></tr></table><p class="${same ? 'ok' : 'err'}">${same ? '✓ réponses identiques' : '⚠ réponses différentes (propagation en cours ou DNS géographique)'}</p>`;
    },
  },
  // ---------- cybersécurité ----------
  {
    id: 'sechead', cat: 'cyber', net: true, title: 'Audit des en-têtes de sécurité', desc: 'Note de A à F selon les protections HTTP d\'un site (HSTS, CSP, X-Frame-Options, cookies…).',
    inputs: [{ name: 'q', placeholder: 'https://exemple.com' }],
    async run({ q }, ctx) {
      const u = /^https?:\/\//i.test(q.trim()) ? q.trim() : `https://${q.trim()}`;
      const r = await ctx.net(`/api/net/http?u=${encodeURIComponent(u)}`);
      const h = r.headers, https = r.final.startsWith('https:');
      const hsts = h['strict-transport-security'] || '', csp = h['content-security-policy'] || '';
      const checks = [
        ['HTTPS', https, 20, https ? 'la page finale est en HTTPS' : 'la page finale n\'est pas chiffrée'],
        ['HSTS', /max-age=(\d+)/.test(hsts) && +/max-age=(\d+)/.exec(hsts)[1] >= 15552000, 15, hsts || 'absent : un attaquant peut forcer une première visite en HTTP'],
        ['Content-Security-Policy', !!csp && !/unsafe-inline/.test(csp), 20, csp ? (/unsafe-inline/.test(csp) ? 'présent mais autorise unsafe-inline' : 'présent') : 'absent : pas de barrière contre l\'injection de scripts'],
        ['Protection anti-cadre', /frame-ancestors/.test(csp) || /deny|sameorigin/i.test(h['x-frame-options'] || ''), 10, h['x-frame-options'] || (/frame-ancestors/.test(csp) ? 'via CSP frame-ancestors' : 'absente : risque de clickjacking')],
        ['X-Content-Type-Options', /nosniff/i.test(h['x-content-type-options'] || ''), 10, h['x-content-type-options'] || 'absent'],
        ['Referrer-Policy', !!h['referrer-policy'], 10, h['referrer-policy'] || 'absent : l\'adresse complète peut fuiter vers d\'autres sites'],
        ['Permissions-Policy', !!h['permissions-policy'], 5, h['permissions-policy'] ? 'présent' : 'absent'],
        ['Cookies sécurisés', r.cookies.every((c) => /;\s*secure/i.test(c) && /;\s*httponly/i.test(c)), 10, r.cookies.length ? `${r.cookies.filter((c) => /;\s*secure/i.test(c) && /;\s*httponly/i.test(c)).length}/${r.cookies.length} avec Secure + HttpOnly` : 'aucun cookie'],
      ];
      const score = checks.reduce((a, [, ok, w]) => a + (ok ? w : 0), 0);
      const grade = score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : score >= 45 ? 'D' : score >= 30 ? 'E' : 'F';
      const leak = ['server', 'x-powered-by', 'x-aspnet-version'].filter((k) => h[k] && /\d/.test(h[k])).map((k) => `${k}: ${h[k]}`);
      return `<div class="grade g-${grade}"><b>${grade}</b><span>${score}/100 · ${esc(r.final)}</span></div>
        <table class="tbl">${checks.map(([n, ok, w, d]) => `<tr><td>${ok ? '<span class="ok">✓</span>' : '<span class="err">✕</span>'} ${esc(n)}</td><td class="wrap muted">${esc(d)}</td><td>${w}</td></tr>`).join('')}</table>
        ${leak.length ? `<p class="err">⚠ Version du logiciel serveur exposée : ${esc(leak.join(' · '))}</p>` : ''}`;
    },
  },
  {
    id: 'mailsec', cat: 'cyber', title: 'Sécurité email d\'un domaine', desc: 'SPF, DMARC, MTA-STS, BIMI : le domaine est-il protégé contre l\'usurpation ?',
    inputs: [{ name: 'q', placeholder: 'exemple.com' }],
    async run({ q }) {
      const d = host(q).replace(/^.*@/, '');
      const txt = async (n) => (await doh(n, 'TXT').catch(() => [])).map((a) => a.data.replace(/^"|"$/g, '').replace(/"\s*"/g, ''));
      const [root, dmarc, sts, bimi, mx] = await Promise.all([txt(d), txt(`_dmarc.${d}`), txt(`_mta-sts.${d}`), txt(`default._bimi.${d}`), doh(d, 'MX').catch(() => [])]);
      const spf = root.find((t) => /^v=spf1/i.test(t)), dm = dmarc.find((t) => /^v=DMARC1/i.test(t));
      const pol = (/p=(\w+)/i.exec(dm || '') || [])[1];
      const rows = [
        ['MX', mx.length > 0, mx.length ? mx.map((m) => m.data).join(', ') : 'aucun serveur de messagerie'],
        ['SPF', !!spf && !/\+all/.test(spf), spf ? `${spf}${/~all/.test(spf) ? ' (souple : ~all)' : /-all/.test(spf) ? ' (strict : -all)' : /\+all/.test(spf) ? ' (DANGEREUX : +all)' : ''}` : 'absent : n\'importe qui peut envoyer au nom du domaine'],
        ['DMARC', !!dm && pol !== 'none', dm ? `politique : ${pol || '?'}${pol === 'none' ? ' (surveillance seulement)' : ''}` : 'absent'],
        ['MTA-STS', sts.some((t) => /v=STSv1/i.test(t)), sts.length ? 'présent' : 'absent (facultatif)'],
        ['BIMI', bimi.some((t) => /v=BIMI1/i.test(t)), bimi.length ? 'présent' : 'absent (facultatif)'],
      ];
      return `<table class="tbl">${rows.map(([n, ok, v]) => `<tr><td>${ok ? '<span class="ok">✓</span>' : '<span class="err">✕</span>'} ${n}</td><td class="wrap">${esc(v)}</td></tr>`).join('')}</table>`;
    },
  },
  {
    id: 'cve', cat: 'cyber', net: true, title: 'Vulnérabilité (CVE)', desc: 'Fiche officielle d\'une faille (base NVD) : gravité CVSS, description, exploitation connue, références.',
    inputs: [{ name: 'q', placeholder: 'CVE-2021-44228' }],
    async run({ q }, ctx) {
      const c = await ctx.net(`/api/net/cve?id=${encodeURIComponent(q.trim())}`);
      const sev = { CRITICAL: 'critique', HIGH: 'élevée', MEDIUM: 'moyenne', LOW: 'faible' }[c.severity] || c.severity || '?';
      return `<div class="grade g-${c.score >= 9 ? 'F' : c.score >= 7 ? 'E' : c.score >= 4 ? 'C' : 'A'}"><b>${c.score ?? '?'}</b><span>${esc(c.id)} · gravité ${esc(sev)}</span></div>`
        + (c.kev ? `<p class="err">⚠ Exploitée activement (catalogue CISA KEV depuis le ${esc(c.kevDate)})</p>` : '')
        + kv([['Publiée', esc(c.published?.slice(0, 10))], ['Modifiée', esc(c.modified?.slice(0, 10))], ['Statut', esc(c.status)], ['Vecteur', c.vector ? `<code class="wrap">${esc(c.vector)}</code>` : ''], ['Faiblesse', esc(c.cwe.join(', '))]])
        + `<p>${esc(c.desc)}</p><details><summary>${c.refs.length} références</summary><ul class="presets">${c.refs.map((r) => `<li>${link(r.url)}${r.tags.length ? ` <span class="muted">${esc(r.tags.join(', '))}</span>` : ''}</li>`).join('')}</ul></details>`;
    },
  },
  {
    id: 'sectxt', cat: 'cyber', net: true, title: 'security.txt', desc: 'Comment signaler une faille à un site : contact sécurité publié dans /.well-known/security.txt.',
    inputs: [{ name: 'q', placeholder: 'exemple.com' }],
    async run({ q }, ctx) {
      const d = host(q);
      const r = await ctx.net(`/api/net/http?body=1&u=${encodeURIComponent(`https://${d}/.well-known/security.txt`)}`);
      if (r.status !== 200 || !/contact:/i.test(r.text || '')) return `<p class="muted">Pas de security.txt valide sur ${esc(d)} (réponse ${esc(r.status)}).</p>`;
      const f = (k) => (r.text.match(new RegExp(`^${k}:\\s*(.+)$`, 'gim')) || []).map((l) => l.replace(/^[^:]+:\s*/, ''));
      const exp = f('Expires')[0];
      return kv([['Contact', f('Contact').map((c) => (/^(https?|mailto):/.test(c) ? link(c) : esc(c))).join('<br>')], ['Expire', exp ? esc(exp) + (new Date(exp) < new Date() ? ' <span class="err">(expiré)</span>' : '') : ''],
        ['Politique', f('Policy').map((c) => link(c)).join('<br>')], ['Langues', esc(f('Preferred-Languages').join(', '))], ['Chiffrement', f('Encryption').map((c) => link(c)).join('<br>')]])
        + `<details><summary>Fichier brut</summary><pre>${esc(r.text)}</pre></details>`;
    },
  },
  {
    id: 'urlcheck', cat: 'cyber', net: true, title: 'Analyse d\'URL suspecte', desc: 'Repère les pièges d\'un lien (faux domaine, punycode, IP, raccourcisseur…) et suit ses redirections.',
    inputs: [{ name: 'q', placeholder: 'https://lien-suspect.exemple/…' }],
    async run({ q }, ctx) {
      const raw = q.trim(), u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`);
      const h = u.hostname, flags = [];
      if (/^(\d{1,3}\.){3}\d{1,3}$/.test(h)) flags.push('adresse IP au lieu d\'un nom de domaine');
      if (h.split('.').some((p) => p.startsWith('xn--'))) flags.push('domaine en punycode (caractères étrangers déguisés)');
      if (/[^\x00-\x7f]/.test(raw)) flags.push('caractères non latins dans l\'adresse (risque d\'homoglyphe)');
      if (u.username || raw.includes('@')) flags.push('« @ » dans l\'adresse : la partie avant est ignorée par le navigateur');
      if (h.split('.').length > 4) flags.push(`beaucoup de sous-domaines (${h.split('.').length - 2})`);
      if (/\.(zip|mov|top|xyz|click|country|gq|tk|ml|cf|work|rest|support)$/.test(h)) flags.push(`extension souvent utilisée pour l'hameçonnage (.${h.split('.').pop()})`);
      if (/(bit\.ly|tinyurl|t\.co|goo\.gl|is\.gd|cutt\.ly|ow\.ly|rebrand\.ly|shorturl)/.test(h)) flags.push('raccourcisseur de lien : la vraie destination est cachée');
      if (/(login|verify|secure|account|update|banking|paypal|apple|microsoft|amazon|netflix|ameli|impots|laposte)/i.test(h) && h.split('.').length > 2) flags.push('nom de marque ou mot de connexion dans un sous-domaine');
      if (u.protocol === 'http:') flags.push('pas de HTTPS');
      let chain = '';
      try {
        const r = await ctx.net(`/api/net/http?u=${encodeURIComponent(u.href)}`);
        chain = `<h4 class="out-h">Redirections (${r.chain.length - 1})</h4><table class="tbl">${r.chain.map((x, i) => `<tr><td>${i + 1}</td><td>${esc(x.status)}</td><td class="wrap">${esc(x.url)}</td></tr>`).join('')}</table>`;
        const fh = new URL(r.final).hostname;
        if (fh !== h) flags.push(`destination finale sur un autre domaine : ${fh}`);
      } catch (e) { chain = `<p class="muted">Redirections non suivies : ${esc(e.message)}</p>`; }
      return `<div class="grade g-${flags.length >= 3 ? 'F' : flags.length ? 'C' : 'A'}"><b>${flags.length}</b><span>signal${flags.length > 1 ? 's' : ''} d'alerte · ${esc(h)}</span></div>`
        + (flags.length ? `<ul class="flags">${flags.map((f) => `<li>⚠ ${esc(f)}</li>`).join('')}</ul>` : '<p class="ok">Aucun signal d\'alerte évident. Reste prudent : un site peut être malveillant sans signe visible.</p>')
        + chain + `<p class="muted">Avis complémentaires : ${link(`https://www.virustotal.com/gui/search/${encodeURIComponent(encodeURIComponent(u.href))}`, 'VirusTotal')} · ${link(`https://urlscan.io/search/#${encodeURIComponent(h)}`, 'urlscan')} · ${link(`https://transparencyreport.google.com/safe-browsing/search?url=${encodeURIComponent(u.href)}`, 'Google Safe Browsing')}</p>`;
    },
  },
  {
    id: 'pwgen', cat: 'cyber', local: true, title: 'Mot de passe : créer & évaluer', desc: 'Génère un mot de passe ou une phrase de passe solide, ou estime la force d\'un mot de passe. Rien ne quitte ton navigateur.',
    inputs: [{ name: 'op', type: 'select', options: [['pw', 'générer : mot de passe (20 caractères)'], ['phrase', 'générer : phrase de passe (6 mots)'], ['eval', 'évaluer le mot de passe tapé']] }, { name: 'q', placeholder: 'mot de passe à évaluer (facultatif)' }],
    async run({ op, q }) {
      const rnd = (n) => { const b = new Uint32Array(1); for (;;) { crypto.getRandomValues(b); const lim = 2 ** 32 - (2 ** 32 % n); if (b[0] < lim) return b[0] % n; } };
      if (op === 'pw') {
        const A = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*+-=?';
        const p = Array.from({ length: 20 }, () => A[rnd(A.length)]).join('');
        return `<pre class="big">${esc(p)}</pre><p class="muted">≈ ${Math.round(20 * Math.log2(A.length))} bits d'entropie. Utilise un gestionnaire de mots de passe.</p>`;
      }
      if (op === 'phrase') {
        const W = 'abricot balcon cactus dauphin ecureuil falaise girafe hibou igloo jardin kayak lagune mangue nuage orange papillon quartz renard sapin tortue univers volcan wagon xylophone yaourt zebre ancre biscuit cerise dragon etoile fusee grenade horloge iris jungle koala lanterne meteore navire olive panda radis sirene tonnerre vanille boussole chocolat dentelle eclair fontaine glacier hamac lilas marmotte noisette orage pirate requin sorbet tulipe velours'.split(' ');
        const p = Array.from({ length: 6 }, () => W[rnd(W.length)]).join('-') + '-' + rnd(100);
        return `<pre class="big">${esc(p)}</pre><p class="muted">≈ ${Math.round(6 * Math.log2(W.length) + Math.log2(100))} bits. Facile à retenir, difficile à deviner.</p>`;
      }
      const s = q || '';
      if (!s) throw new Error('Tape un mot de passe à évaluer');
      const pool = (/[a-z]/.test(s) ? 26 : 0) + (/[A-Z]/.test(s) ? 26 : 0) + (/\d/.test(s) ? 10 : 0) + (/[^a-zA-Z0-9]/.test(s) ? 33 : 0);
      let bits = Math.round(s.length * Math.log2(Math.max(pool, 1)));
      const weak = [];
      if (/^(.)\1+$/.test(s)) { weak.push('un seul caractère répété'); bits = Math.min(bits, 5); }
      if (/(0123|1234|2345|3456|4567|5678|6789|abcd|azer|qwer)/i.test(s)) { weak.push('suite évidente'); bits -= 15; }
      if (/(password|motdepasse|azerty|qwerty|admin|soleil|bonjour|loulou|marseille|chouchou)/i.test(s)) { weak.push('mot très courant'); bits -= 25; }
      if (/(19|20)\d{2}$/.test(s)) { weak.push('finit par une année'); bits -= 8; }
      if (s.length < 12) weak.push('moins de 12 caractères');
      bits = Math.max(0, bits);
      const lvl = bits >= 80 ? ['A', 'très solide'] : bits >= 60 ? ['B', 'solide'] : bits >= 40 ? ['D', 'moyen'] : ['F', 'faible'];
      return `<div class="grade g-${lvl[0]}"><b>${lvl[0]}</b><span>${esc(lvl[1])} · ≈ ${bits} bits</span></div>${weak.length ? `<ul class="flags">${weak.map((w) => `<li>⚠ ${esc(w)}</li>`).join('')}</ul>` : ''}<p class="muted">Pour savoir s'il a déjà fuité : onglet Data → Mot de passe compromis.</p>`;
    },
  },
  {
    id: 'jwt', cat: 'cyber', local: true, title: 'Décodeur JWT', desc: 'Affiche l\'en-tête et le contenu d\'un jeton JWT, et sa date d\'expiration. Rien ne quitte ton navigateur.',
    inputs: [{ name: 'q', type: 'textarea', placeholder: 'eyJhbGciOi…' }],
    async run({ q }) {
      const p = q.trim().split('.');
      if (p.length < 2) throw new Error('Un JWT a la forme xxx.yyy.zzz');
      const head = JSON.parse(b64dec(p[0])), body = JSON.parse(b64dec(p[1]));
      const t = (s) => (s ? `${new Date(s * 1000).toLocaleString('fr-FR')}${s * 1000 < Date.now() ? ' <span class="err">(passé)</span>' : ''}` : '');
      return kv([['Algorithme', esc(head.alg) + (head.alg === 'none' ? ' <span class="err">(non signé !)</span>' : '')], ['Émis le', t(body.iat)], ['Expire le', t(body.exp)], ['Sujet', esc(body.sub)], ['Émetteur', esc(body.iss)]])
        + `<h4 class="out-h">En-tête</h4><pre>${esc(JSON.stringify(head, null, 2))}</pre><h4 class="out-h">Contenu</h4><pre>${esc(JSON.stringify(body, null, 2))}</pre><p class="muted">La signature n'est pas vérifiée (il faudrait la clé secrète).</p>`;
    },
  },
  // ---------- OSINT ----------
  {
    id: 'company', cat: 'osint', title: 'Entreprise (France)', desc: 'Données publiques officielles d\'une entreprise française : SIREN, siège, activité, dirigeants, date de création.',
    inputs: [{ name: 'q', placeholder: 'nom de l\'entreprise ou SIREN' }],
    async run({ q }) {
      const j = await getJSON(`https://recherche-entreprises.api.gouv.fr/search?q=${encodeURIComponent(q.trim())}&per_page=5`);
      if (!j.results?.length) return '<p class="muted">Aucune entreprise trouvée.</p>';
      return j.results.map((e) => `<div class="co">${kv([
        ['Nom', `<b>${esc(e.nom_complet)}</b>`], ['SIREN', `<code>${esc(e.siren)}</code>`], ['Création', esc(e.date_creation)], ['État', esc(e.etat_administratif === 'A' ? 'active' : 'fermée')],
        ['Activité', esc(`${e.activite_principale || ''} ${e.section_activite_principale ? `(section ${e.section_activite_principale})` : ''}`)], ['Effectif', esc(e.tranche_effectif_salarie)],
        ['Siège', esc(e.siege?.adresse)], ['Dirigeants', esc((e.dirigeants || []).slice(0, 6).map((d) => d.denomination || [d.prenoms, d.nom].filter(Boolean).join(' ') + (d.qualite ? ` (${d.qualite})` : '')).join(' · '))],
        ['Plus', [link(`https://annuaire-entreprises.data.gouv.fr/entreprise/${e.siren}`, 'Annuaire des entreprises'), link(`https://www.pappers.fr/entreprise/${e.siren}`, 'Pappers')].join(' · ')],
      ])}</div>`).join('');
    },
  },
  {
    id: 'phone', cat: 'osint', local: true, title: 'Numéro de téléphone', desc: 'Pays, indicatif et type probable d\'un numéro, au format international, + recherches publiques.',
    inputs: [{ name: 'q', placeholder: '+33 6 12 34 56 78' }],
    async run({ q }) {
      let n = q.replace(/[^\d+]/g, '');
      if (/^0[1-9]\d{8}$/.test(n)) n = `+33${n.slice(1)}`;
      if (n.startsWith('00')) n = `+${n.slice(2)}`;
      if (!/^\+\d{8,15}$/.test(n)) throw new Error('Numéro attendu au format international (+33…) ou français (06…)');
      const CC = { 1: 'États-Unis / Canada', 7: 'Russie / Kazakhstan', 20: 'Égypte', 27: 'Afrique du Sud', 30: 'Grèce', 31: 'Pays-Bas', 32: 'Belgique', 33: 'France', 34: 'Espagne', 36: 'Hongrie', 39: 'Italie', 40: 'Roumanie', 41: 'Suisse', 43: 'Autriche', 44: 'Royaume-Uni', 45: 'Danemark', 46: 'Suède', 47: 'Norvège', 48: 'Pologne', 49: 'Allemagne', 51: 'Pérou', 52: 'Mexique', 54: 'Argentine', 55: 'Brésil', 56: 'Chili', 57: 'Colombie', 60: 'Malaisie', 61: 'Australie', 62: 'Indonésie', 63: 'Philippines', 64: 'Nouvelle-Zélande', 65: 'Singapour', 66: 'Thaïlande', 81: 'Japon', 82: 'Corée du Sud', 84: 'Viêt Nam', 86: 'Chine', 90: 'Turquie', 91: 'Inde', 92: 'Pakistan', 212: 'Maroc', 213: 'Algérie', 216: 'Tunisie', 221: 'Sénégal', 225: 'Côte d\'Ivoire', 237: 'Cameroun', 243: 'RD Congo', 262: 'La Réunion / Mayotte', 351: 'Portugal', 352: 'Luxembourg', 353: 'Irlande', 358: 'Finlande', 377: 'Monaco', 380: 'Ukraine', 420: 'Tchéquie', 590: 'Guadeloupe', 594: 'Guyane', 596: 'Martinique', 687: 'Nouvelle-Calédonie', 689: 'Polynésie française', 971: 'Émirats arabes unis', 972: 'Israël', 974: 'Qatar', 966: 'Arabie saoudite' };
      const d = n.slice(1);
      const cc = [3, 2, 1].map((l) => d.slice(0, l)).find((p) => CC[p]);
      let type = '';
      if (cc === '33') type = /^33[67]/.test(d) ? 'mobile' : /^33[1-5]/.test(d) ? 'fixe géographique' : /^339/.test(d) ? 'fixe non géographique (box internet)' : /^338/.test(d) ? 'numéro spécial (08)' : '';
      const nat = cc === '33' ? `0${d.slice(2)}`.replace(/(\d{2})(?=\d)/g, '$1 ') : '';
      return kv([['Format international', `<code>${esc(n)}</code>`], ['Pays', esc(cc ? `${CC[cc]} (+${cc})` : 'indicatif inconnu')], ['Type', esc(type)], ['Format national', nat ? `<code>${esc(nat)}</code>` : '']])
        + `<p class="muted">Recherche publique : ${engineLinks(`"${n}" OR "${nat.trim() || n}"`)}</p><p class="muted">L'opérateur réel peut avoir changé (portabilité).</p>`;
    },
  },
  {
    id: 'geo', cat: 'osint', title: 'Coordonnées → lieu', desc: 'Adresse approximative de coordonnées GPS (ex : tirées d\'une photo), + liens vers les cartes.',
    inputs: [{ name: 'q', placeholder: '45.7640, 4.8357' }],
    async run({ q }) {
      const m = /(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)/.exec(q);
      if (!m) throw new Error('Format attendu : latitude, longitude');
      const [lat, lon] = [+m[1], +m[2]];
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new Error('Coordonnées hors limites');
      const j = await getJSON(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&zoom=16&accept-language=fr`);
      return kv([['Lieu', esc(j.display_name || 'inconnu')], ['Type', esc(j.type)],
        ['Cartes', [link(`https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`, 'OpenStreetMap'), link(`https://www.google.com/maps?q=${lat},${lon}`, 'Google Maps'), link(`https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lon}`, 'Street View'), link(`https://earth.google.com/web/@${lat},${lon},300a,800d,35y,0h,0t,0r`, 'Google Earth')].join(' · ')]])
        + '<p class="muted">Données © contributeurs OpenStreetMap.</p>';
    },
  },
  // ---------- utilitaires ----------
  {
    id: 'time', cat: 'util', local: true, title: 'Convertisseur de dates', desc: 'Timestamp Unix ↔ date lisible, dans plusieurs fuseaux, et écart avec aujourd\'hui.',
    inputs: [{ name: 'q', placeholder: '1700000000 ou 2026-12-03 14:30' }],
    async run({ q }) {
      const s = q.trim();
      const d = /^\d{9,13}$/.test(s) ? new Date(+s < 1e12 ? +s * 1000 : +s) : new Date(s.replace(' ', 'T'));
      if (isNaN(d)) throw new Error('Date ou timestamp non reconnu');
      const z = (tz) => d.toLocaleString('fr-FR', { timeZone: tz, dateStyle: 'full', timeStyle: 'long' });
      const diff = Math.round((d - Date.now()) / 86400000);
      return kv([['Unix (s)', `<code>${Math.floor(d / 1000)}</code>`], ['Unix (ms)', `<code>${+d}</code>`], ['ISO 8601', `<code>${d.toISOString()}</code>`],
        ['Paris', esc(z('Europe/Paris'))], ['UTC', esc(z('UTC'))], ['New York', esc(z('America/New_York'))], ['Tokyo', esc(z('Asia/Tokyo'))],
        ['Écart', esc(diff === 0 ? 'aujourd\'hui' : diff > 0 ? `dans ${diff} jours` : `il y a ${-diff} jours`)]]);
    },
  },
];

// ---------- annuaire ----------
// [catégorie, [[nom, url, description], …]]
export const DIRECTORY = [
  ['Méthodo & collections', [
    ['OSINT Framework', 'https://osintframework.com/', 'Arbre de centaines d\'outils par type de donnée'],
    ['Bellingcat Toolkit', 'https://bellingcat.gitbook.io/toolkit', 'Boîte à outils des enquêteurs de Bellingcat'],
    ['Awesome OSINT', 'https://github.com/jivoi/awesome-osint', 'Liste communautaire géante'],
    ['IntelTechniques Tools', 'https://inteltechniques.com/tools/', 'Formulaires de recherche de M. Bazzell'],
    ['OSINT Dojo', 'https://www.osintdojo.com/resources/', 'Parcours d\'apprentissage'],
    ['Google Fact Check Explorer', 'https://toolbox.google.com/factcheck/explorer', 'Vérifications déjà publiées'],
    ['AFP Factuel', 'https://factuel.afp.com/', 'Fact-checking AFP'],
  ]],
  ['Moteurs de recherche', [
    ['Google Recherche avancée', 'https://www.google.com/advanced_search', 'Formulaire des opérateurs'],
    ['Google Hacking Database', 'https://www.exploit-db.com/google-hacking-database', 'Catalogue de dorks'],
    ['Bing', 'https://www.bing.com/', 'Index différent de Google'],
    ['Yandex', 'https://yandex.com/', 'Fort sur l\'Est et les images'],
    ['DuckDuckGo', 'https://duckduckgo.com/', 'Sans bulle de filtre'],
    ['Brave Search', 'https://search.brave.com/', 'Index indépendant'],
    ['Mojeek', 'https://www.mojeek.com/', 'Index indépendant'],
    ['Startpage', 'https://www.startpage.com/', 'Résultats Google sans pistage'],
    ['Google Dataset Search', 'https://datasetsearch.research.google.com/', 'Jeux de données publics'],
  ]],
  ['Pseudos & réseaux sociaux', [
    ['WhatsMyName', 'https://whatsmyname.app/', 'Pseudo sur 600+ sites'],
    ['Namechk', 'https://namechk.com/', 'Disponibilité d\'un pseudo'],
    ['Instant Username', 'https://instantusername.com/', 'Vérif rapide de pseudo'],
    ['Sherlock', 'https://github.com/sherlock-project/sherlock', 'CLI : pseudo sur 400+ sites'],
    ['Maigret', 'https://github.com/soxoj/maigret', 'CLI : dossier complet par pseudo'],
    ['Social Searcher', 'https://www.social-searcher.com/', 'Mentions sur les réseaux'],
    ['TGStat', 'https://tgstat.com/', 'Annuaire & stats de chaînes Telegram'],
    ['Telemetr', 'https://telemetr.io/', 'Recherche dans Telegram public'],
    ['YouTube Metadata', 'https://mattw.io/youtube-metadata/', 'Date exacte, tags, géoloc d\'une vidéo'],
    ['Reddit Search', 'https://www.reddit.com/search/', 'Recherche native Reddit'],
  ]],
  ['Emails', [
    ['Have I Been Pwned', 'https://haveibeenpwned.com/', 'Fuites dans lesquelles apparaît un email'],
    ['Hunter', 'https://hunter.io/', 'Format d\'email d\'une entreprise'],
    ['Epieos', 'https://epieos.com/', 'Comptes liés à un email / téléphone'],
    ['Holehe', 'https://github.com/megadose/holehe', 'CLI : sites où un email est inscrit'],
    ['MXToolbox', 'https://mxtoolbox.com/', 'Diagnostic mail / blacklists'],
    ['Email Header Analyzer', 'https://mxtoolbox.com/EmailHeaders.aspx', 'Trace le chemin d\'un mail'],
  ]],
  ['Domaines & sites web', [
    ['ICANN Lookup', 'https://lookup.icann.org/', 'WHOIS officiel'],
    ['crt.sh', 'https://crt.sh/', 'Certificats TLS émis'],
    ['DNSDumpster', 'https://dnsdumpster.com/', 'Cartographie DNS'],
    ['SecurityTrails', 'https://securitytrails.com/', 'Historique DNS'],
    ['ViewDNS', 'https://viewdns.info/', 'Reverse IP, historique, etc.'],
    ['urlscan.io', 'https://urlscan.io/', 'Capture et analyse d\'une page'],
    ['BuiltWith', 'https://builtwith.com/', 'Technologies d\'un site'],
    ['Wappalyzer', 'https://www.wappalyzer.com/', 'Technologies (extension)'],
    ['PublicWWW', 'https://publicwww.com/', 'Recherche dans le code source des sites'],
    ['DomainTools Whois', 'https://whois.domaintools.com/', 'WHOIS détaillé'],
    ['Robtex', 'https://www.robtex.com/', 'Relations DNS/IP'],
  ]],
  ['IP & infrastructure', [
    ['Shodan', 'https://www.shodan.io/', 'Appareils exposés sur Internet'],
    ['Censys', 'https://search.censys.io/', 'Hôtes et certificats'],
    ['GreyNoise', 'https://viz.greynoise.io/', 'Bruit de scan Internet'],
    ['AbuseIPDB', 'https://www.abuseipdb.com/', 'Signalements d\'abus par IP'],
    ['IPinfo', 'https://ipinfo.io/', 'Géoloc & ASN'],
    ['Hurricane Electric BGP', 'https://bgp.he.net/', 'ASN, préfixes, peers'],
    ['VirusTotal', 'https://www.virustotal.com/', 'Fichiers, URLs, domaines, IP'],
  ]],
  ['Archives', [
    ['Wayback Machine', 'https://web.archive.org/', 'Historique de pages web'],
    ['archive.today', 'https://archive.ph/', 'Captures à la demande'],
    ['Common Crawl', 'https://commoncrawl.org/', 'Corpus géant du web'],
    ['CachedView', 'https://cachedview.nl/', 'Caches Google/Bing/Wayback'],
    ['Ghostarchive', 'https://ghostarchive.org/', 'Archive de pages et vidéos'],
  ]],
  ['Images & vidéos', [
    ['Google Lens', 'https://lens.google.com/', 'Recherche inversée'],
    ['TinEye', 'https://tineye.com/', 'Recherche inversée, tri par date'],
    ['Yandex Images', 'https://yandex.com/images/', 'Très bon sur les lieux'],
    ['Bing Visual Search', 'https://www.bing.com/visualsearch', 'Recherche inversée'],
    ['FotoForensics', 'https://fotoforensics.com/', 'Analyse ELA de retouche'],
    ['Forensically', 'https://29a.ch/photo-forensics/', 'Clonage, bruit, ELA'],
    ['Jimpl', 'https://jimpl.com/', 'Lecteur EXIF en ligne'],
    ['ExifTool', 'https://exiftool.org/', 'Référence des métadonnées (CLI)'],
    ['InVID / WeVerify', 'https://weverify.eu/verification-plugin/', 'Vérification vidéo (extension)'],
  ]],
  ['Géolocalisation & cartes', [
    ['Google Earth', 'https://earth.google.com/web/', 'Globe 3D + historique'],
    ['Sentinel Hub EO Browser', 'https://apps.sentinel-hub.com/eo-browser/', 'Images satellite récentes'],
    ['Zoom Earth', 'https://zoom.earth/', 'Satellite quasi temps réel'],
    ['SunCalc', 'https://www.suncalc.org/', 'Position du soleil → heure/lieu'],
    ['Overpass Turbo', 'https://overpass-turbo.eu/', 'Requêtes sur OpenStreetMap'],
    ['Mapillary', 'https://www.mapillary.com/', 'Photos de rue participatives'],
    ['OpenStreetMap', 'https://www.openstreetmap.org/', 'Carte libre'],
    ['PeakVisor', 'https://peakvisor.com/', 'Identifier des montagnes'],
    ['Wikimapia', 'https://wikimapia.org/', 'Lieux annotés'],
    ['Géoportail', 'https://www.geoportail.gouv.fr/', 'Cartes IGN, cadastre, photos anciennes'],
  ]],
  ['Transports', [
    ['Flightradar24', 'https://www.flightradar24.com/', 'Vols en temps réel'],
    ['ADS-B Exchange', 'https://globe.adsbexchange.com/', 'Vols non filtrés'],
    ['MarineTraffic', 'https://www.marinetraffic.com/', 'Navires (AIS)'],
    ['VesselFinder', 'https://www.vesselfinder.com/', 'Navires (AIS)'],
    ['OpenRailwayMap', 'https://www.openrailwaymap.org/', 'Réseaux ferrés'],
  ]],
  ['Entreprises & argent public', [
    ['Annuaire des Entreprises', 'https://annuaire-entreprises.data.gouv.fr/', 'Officiel FR (SIREN, dirigeants)'],
    ['Pappers', 'https://www.pappers.fr/', 'Comptes, dirigeants, actes FR'],
    ['Societe.com', 'https://www.societe.com/', 'Fiches entreprises FR'],
    ['Infogreffe', 'https://www.infogreffe.fr/', 'Registre du commerce'],
    ['BODACC', 'https://www.bodacc.fr/', 'Annonces légales'],
    ['OpenCorporates', 'https://opencorporates.com/', '200M+ sociétés mondiales'],
    ['GLEIF', 'https://search.gleif.org/', 'Identifiants LEI'],
    ['Companies House', 'https://find-and-update.company-information.service.gov.uk/', 'Registre UK'],
    ['SEC EDGAR', 'https://www.sec.gov/edgar/search/', 'Dépôts des sociétés US'],
    ['OpenSanctions', 'https://www.opensanctions.org/', 'Sanctions & personnes exposées'],
    ['ICIJ Offshore Leaks', 'https://offshoreleaks.icij.org/', 'Panama/Pandora Papers'],
    ['OCCRP Aleph', 'https://aleph.occrp.org/', 'Documents d\'enquête'],
    ['data.gouv.fr', 'https://www.data.gouv.fr/', 'Open data FR'],
    ['Légifrance', 'https://www.legifrance.gouv.fr/', 'Textes officiels FR'],
  ]],
  ['Crypto (registres publics)', [
    ['Blockchain.com Explorer', 'https://www.blockchain.com/explorer', 'Bitcoin'],
    ['Etherscan', 'https://etherscan.io/', 'Ethereum'],
    ['Blockchair', 'https://blockchair.com/', 'Multi-chaînes'],
    ['WalletExplorer', 'https://www.walletexplorer.com/', 'Regroupement d\'adresses BTC'],
  ]],
  ['Code & dev', [
    ['GitHub Search', 'https://github.com/search', 'Code, commits, utilisateurs'],
    ['grep.app', 'https://grep.app/', 'Recherche dans le code open source'],
    ['Sourcegraph', 'https://sourcegraph.com/search', 'Recherche de code'],
    ['CyberChef', 'https://gchq.github.io/CyberChef/', 'Couteau suisse de décodage'],
  ]],
  ['Outils à installer', [
    ['SpiderFoot', 'https://github.com/smicallef/spiderfoot', 'Automatisation de reconnaissance'],
    ['theHarvester', 'https://github.com/laramies/theHarvester', 'Emails, sous-domaines, hôtes'],
    ['Recon-ng', 'https://github.com/lanmaster53/recon-ng', 'Framework modulaire'],
    ['Amass', 'https://github.com/owasp-amass/amass', 'Cartographie de surface (OWASP)'],
    ['Subfinder', 'https://github.com/projectdiscovery/subfinder', 'Sous-domaines passifs'],
    ['PhoneInfoga', 'https://github.com/sundowndev/phoneinfoga', 'Infos publiques d\'un numéro'],
    ['Maltego', 'https://www.maltego.com/', 'Graphes de liens'],
    ['Hunchly', 'https://www.hunch.ly/', 'Capture automatique d\'enquête'],
  ]],
];

for (const t of TOOLS) { t.cat ||= BASE_CAT[t.id] || 'util'; if (BASE_LOCAL.has(t.id)) t.local = true; }
