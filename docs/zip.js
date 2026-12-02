// ZIP minimal, sans bibliothèque : écriture (sans compression, « stored ») et lecture (stored + deflate).
// Noms en UTF-8. Limite : 4 Go par archive (pas de ZIP64).

const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
export function crc32(bytes, crc = 0) {
  crc = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) crc = CRC[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return ~crc >>> 0;
}
const te = new TextEncoder(), td = new TextDecoder();
function dosTime(d) {
  const t = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const day = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return [t, day];
}

/** Construit une archive. add(nom, Uint8Array|Blob, date) puis blob(). */
export class ZipWriter {
  constructor() { this.parts = []; this.central = []; this.offset = 0; this.names = new Set(); }
  uniq(name) {
    let n = name.replace(/\\/g, '/').replace(/^\/+/, '').replace(/[\x00-\x1f]/g, '_') || 'sans-nom';
    if (!this.names.has(n)) { this.names.add(n); return n; }
    const dot = n.lastIndexOf('.'), base = dot > n.lastIndexOf('/') ? n.slice(0, dot) : n, ext = dot > n.lastIndexOf('/') ? n.slice(dot) : '';
    for (let i = 2; ; i++) { const m = `${base} (${i})${ext}`; if (!this.names.has(m)) { this.names.add(m); return m; } }
  }
  async add(name, data, date = new Date()) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer());
    const finalName = this.uniq(name);
    const nameB = te.encode(finalName), crc = crc32(bytes), [time, day] = dosTime(new Date(date));
    if (this.offset + bytes.length > 0xfffffff0) throw new Error('Archive trop grosse (4 Go max)');
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, time, true); h.setUint16(12, day, true); h.setUint32(14, crc, true);
    h.setUint32(18, bytes.length, true); h.setUint32(22, bytes.length, true); h.setUint16(26, nameB.length, true); h.setUint16(28, 0, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, time, true); c.setUint16(14, day, true); c.setUint32(16, crc, true);
    c.setUint32(20, bytes.length, true); c.setUint32(24, bytes.length, true); c.setUint16(28, nameB.length, true);
    c.setUint32(42, this.offset, true);
    this.parts.push(new Uint8Array(h.buffer), nameB, bytes);
    this.central.push(new Uint8Array(c.buffer), nameB);
    this.offset += 30 + nameB.length + bytes.length;
    return finalName;
  }
  blob() {
    const size = this.central.reduce((a, b) => a + b.length, 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true);
    const n = this.central.length / 2;
    e.setUint16(8, n, true); e.setUint16(10, n, true); e.setUint32(12, size, true); e.setUint32(16, this.offset, true);
    return new Blob([...this.parts, ...this.central, new Uint8Array(e.buffer)], { type: 'application/zip' });
  }
}

/** Lit la table des matières d'une archive (Blob/File) : [{ name, size, dir, read() → Blob }]. */
export async function readZip(blob) {
  const tailLen = Math.min(blob.size, 65557);
  const tail = new DataView(await blob.slice(blob.size - tailLen).arrayBuffer());
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Ce fichier n\'est pas un .zip valide');
  const count = tail.getUint16(eocd + 10, true), cdSize = tail.getUint32(eocd + 12, true), cdOff = tail.getUint32(eocd + 16, true);
  if (cdOff === 0xffffffff) throw new Error('Archive ZIP64 non prise en charge (plus de 4 Go)');
  const cd = new DataView(await blob.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const out = [];
  for (let i = 0, p = 0; i < count; i++) {
    if (cd.getUint32(p, true) !== 0x02014b50) throw new Error('Table du .zip abîmée');
    const flags = cd.getUint16(p + 8, true), method = cd.getUint16(p + 10, true);
    const csize = cd.getUint32(p + 20, true), size = cd.getUint32(p + 24, true);
    const nl = cd.getUint16(p + 28, true), el = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true);
    const local = cd.getUint32(p + 42, true);
    const raw = new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nl);
    const name = flags & 0x0800 ? td.decode(raw) : new TextDecoder('ibm866').decode(raw);
    p += 46 + nl + el + cl;
    out.push({
      name, size, dir: name.endsWith('/'), method,
      async read() {
        const lh = new DataView(await blob.slice(local, local + 30).arrayBuffer());
        const start = local + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
        const data = blob.slice(start, start + csize);
        if (method === 0) return data;
        if (method === 8) return new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
        throw new Error(`Compression non prise en charge (méthode ${method})`);
      },
    });
  }
  return out;
}
