// Surveillance : vérifiée par la tâche planifiée du Worker (toutes les heures), ou à la demande depuis le site.
// Chaque vérification renvoie { state, summary } ; un changement d'état crée un événement (cloche + MP du bot).
import { HttpError, publicUrl } from './core.js';
import { accounts } from './accounts.js';

export const WATCH_KINDS = {
  page: 'Page web (contenu)',
  dns: 'DNS d\'un domaine',
  cert: 'Certificats TLS d\'un domaine',
  cve: 'Nouvelles CVE (mot-clé)',
};
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; WorldIntel-veille/1.0)' };

async function sha(text) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(b)].slice(0, 12).map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Vérifie la cible au moment de la création (renvoie la cible normalisée). */
export function cleanTarget(kind, target, env) {
  const t = String(target || '').trim();
  if (!WATCH_KINDS[kind]) throw new HttpError(400, 'Type de surveillance inconnu');
  if (kind === 'page') return publicUrl(t, env).href;
  if (kind === 'dns' || kind === 'cert') {
    const d = t.replace(/^https?:\/\//i, '').replace(/[/:].*$/, '').toLowerCase();
    if (!DOMAIN.test(d)) throw new HttpError(400, 'Domaine attendu (ex : exemple.com)');
    return d;
  }
  if (t.length < 3 || t.length > 60) throw new HttpError(400, 'Mot-clé : 3 à 60 caractères (ex : wordpress, fortinet)');
  return t;
}

async function checkPage(w, env) {
  const r = await fetch(publicUrl(w.target, env), { headers: UA, redirect: 'follow', cf: { cacheTtl: 0 } });
  if (!r.ok) throw new Error(`le site répond ${r.status}`);
  const html = (await r.text()).slice(0, 3e6);
  const title = (/<title[^>]*>([^<]{0,200})/i.exec(html)?.[1] || '').trim();
  // texte visible seulement : les scripts, styles et jetons changent à chaque chargement
  const text = html.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
  const words = text.split(' ').length;
  const state = JSON.stringify({ h: await sha(text), words });
  const prev = w.state ? JSON.parse(w.state) : null;
  const change = prev && prev.h !== JSON.parse(state).h ? `la page a changé (${prev.words} → ${words} mots)` : null;
  return { state, summary: `${title || 'sans titre'} · ${words} mots`, change };
}

async function checkDns(w) {
  const out = {};
  for (const type of ['A', 'AAAA', 'MX', 'NS', 'TXT']) {
    const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(w.target)}&type=${type}`, { headers: { Accept: 'application/dns-json' } });
    if (!r.ok) throw new Error(`DNS indisponible (${r.status})`);
    out[type] = ((await r.json()).Answer || []).map((a) => String(a.data)).sort();
  }
  const prev = w.state ? JSON.parse(w.state) : null;
  const diffs = prev ? Object.keys(out).filter((k) => JSON.stringify(prev[k] || []) !== JSON.stringify(out[k])).map((k) => {
    const add = out[k].filter((x) => !(prev[k] || []).includes(x)), del = (prev[k] || []).filter((x) => !out[k].includes(x));
    return `${k} ${add.length ? `+${add.join(', ')}` : ''}${del.length ? ` −${del.join(', ')}` : ''}`.trim();
  }) : [];
  return { state: JSON.stringify(out), summary: `A ${out.A.join(', ') || '—'} · MX ${out.MX.length} · NS ${out.NS.length}`, change: diffs.length ? `DNS modifiés : ${diffs.join(' ; ')}` : null };
}

async function checkCert(w) {
  const r = await fetch(`https://crt.sh/?q=${encodeURIComponent(w.target)}&output=json&exclude=expired`, { headers: UA });
  if (!r.ok) throw new Error(`crt.sh indisponible (${r.status})`);
  const list = await r.json();
  const max = list.reduce((m, c) => Math.max(m, c.id), 0);
  const prev = w.state ? JSON.parse(w.state) : null;
  const fresh = prev ? list.filter((c) => c.id > prev.max) : [];
  const names = [...new Set(fresh.flatMap((c) => String(c.name_value).split('\n')))].slice(0, 8);
  return {
    state: JSON.stringify({ max }), summary: `${list.length} certificats valides`,
    change: fresh.length ? `${fresh.length} nouveau(x) certificat(s) : ${names.join(', ')} (émetteur ${String(fresh[0].issuer_name).replace(/.*O=([^,]+).*/, '$1')})` : null,
  };
}

async function checkCve(w) {
  const now = new Date();
  const prev = w.state ? JSON.parse(w.state) : null;
  const since = prev?.at ? new Date(prev.at) : new Date(now - 7 * 86400e3);
  const q = new URLSearchParams({ keywordSearch: w.target, pubStartDate: since.toISOString().replace('Z', ''), pubEndDate: now.toISOString().replace('Z', ''), resultsPerPage: '20' });
  const r = await fetch(`https://services.nvd.nist.gov/rest/json/cves/2.0?${q}`, { headers: UA });
  if (!r.ok) throw new Error(`NVD indisponible (${r.status})`);
  const d = await r.json();
  const ids = (d.vulnerabilities || []).map((v) => {
    const m = v.cve.metrics?.cvssMetricV31?.[0] || v.cve.metrics?.cvssMetricV30?.[0];
    return `${v.cve.id}${m ? ` (${m.cvssData.baseScore})` : ''}`;
  });
  return {
    state: JSON.stringify({ at: now.toISOString() }), summary: prev ? `dernière vérification : ${ids.length} nouvelle(s)` : `${d.totalResults || 0} CVE publiées ces 7 derniers jours`,
    change: prev && ids.length ? `${ids.length} nouvelle(s) CVE pour « ${w.target} » : ${ids.slice(0, 10).join(', ')}` : null,
  };
}

const CHECKS = { page: checkPage, dns: checkDns, cert: checkCert, cve: checkCve };

/** Vérifie une surveillance et enregistre le résultat. */
export async function runWatch(env, w) {
  const acc = accounts(env);
  try {
    const res = await CHECKS[w.kind](w, env);
    await acc.saveWatch(w, res);
    return { ...res, error: null };
  } catch (e) {
    await acc.saveWatch(w, { error: e.message || String(e) });
    return { error: e.message || String(e) };
  }
}

/** Tâche planifiée : les surveillances les plus anciennes d'abord (limite de sous-requêtes du plan gratuit). */
export async function runDueWatches(env) {
  const due = await accounts(env).dueWatches(8);
  for (const w of due) await runWatch(env, w);
  return due.length;
}
