/* ── Lecture d'un fichier Excel (.xlsx) dans le navigateur, sans bibliothèque ──
   Un .xlsx est un zip de fichiers XML : on lit le zip, on décompresse avec
   DecompressionStream (navigateurs récents) et on extrait la première feuille.
   readXlsxRows(arrayBuffer) → [[cellule, cellule, …], …] (lignes de la 1re feuille)
*/
(function (root) {
  const td = new TextDecoder('utf-8');

  function u16(b, o) { return b[o] | (b[o + 1] << 8); }
  function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

  // Index du zip : nom → { method, size, offset }
  function zipIndex(bytes) {
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (u32(bytes, i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("Ce fichier n'est pas un fichier Excel (.xlsx) valide");
    const count = u16(bytes, eocd + 10);
    let p = u32(bytes, eocd + 16);
    const files = {};
    for (let n = 0; n < count; n++) {
      if (u32(bytes, p) !== 0x02014b50) break;
      const method = u16(bytes, p + 10);
      const size = u32(bytes, p + 20);
      const nameLen = u16(bytes, p + 28), extraLen = u16(bytes, p + 30), commentLen = u16(bytes, p + 32);
      const offset = u32(bytes, p + 42);
      const name = td.decode(bytes.subarray(p + 46, p + 46 + nameLen));
      files[name] = { method, size, offset };
      p += 46 + nameLen + extraLen + commentLen;
    }
    return files;
  }

  async function inflateRaw(data) {
    if (typeof DecompressionStream === 'undefined') throw new Error('Navigateur trop ancien pour lire les fichiers Excel : mets-le à jour');
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function readFile(bytes, files, name) {
    const f = files[name];
    if (!f) return null;
    const p = f.offset;
    if (u32(bytes, p) !== 0x04034b50) throw new Error('Fichier Excel abîmé');
    const start = p + 30 + u16(bytes, p + 26) + u16(bytes, p + 28);
    const data = bytes.subarray(start, start + f.size);
    if (f.method === 0) return td.decode(data);
    if (f.method === 8) return td.decode(await inflateRaw(data));
    throw new Error('Compression du fichier Excel non prise en charge');
  }

  function decodeXml(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
      const k = e.toLowerCase();
      if (k === 'amp') return '&'; if (k === 'lt') return '<'; if (k === 'gt') return '>';
      if (k === 'quot') return '"'; if (k === 'apos') return "'";
      const code = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    });
  }
  // Texte de tous les <t> d'un bloc (gère le texte enrichi <r><t>…</t></r>)
  function allText(xml) {
    let out = '';
    xml.replace(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g, (m, t) => { out += t; return m; });
    return decodeXml(out);
  }
  function colIndex(ref) {
    const letters = (String(ref).match(/^[A-Z]+/) || [''])[0];
    let n = 0;
    for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
  }
  function attr(tag, name) {
    const m = tag.match(new RegExp('\\s' + name + '="([^"]*)"'));
    return m ? decodeXml(m[1]) : null;
  }

  async function readXlsxRows(buffer) {
    const bytes = new Uint8Array(buffer);
    const files = zipIndex(bytes);

    // Première feuille du classeur
    let sheetPath = 'xl/worksheets/sheet1.xml';
    const wb = await readFile(bytes, files, 'xl/workbook.xml');
    const rels = await readFile(bytes, files, 'xl/_rels/workbook.xml.rels');
    if (wb && rels) {
      const sheetTag = (wb.match(/<sheet\s[^>]*>/) || [])[0];
      const rid = sheetTag && attr(sheetTag, 'r:id');
      if (rid) {
        const relTag = (rels.match(new RegExp(`<Relationship\\s[^>]*Id="${rid}"[^>]*>`)) || [])[0];
        let target = relTag && attr(relTag, 'Target');
        if (target) {
          target = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
          if (files[target]) sheetPath = target;
        }
      }
    }
    const sheet = await readFile(bytes, files, sheetPath);
    if (!sheet) throw new Error('Aucune feuille trouvée dans le fichier Excel');

    const sstXml = await readFile(bytes, files, 'xl/sharedStrings.xml');
    const shared = [];
    if (sstXml) sstXml.replace(/<si>([\s\S]*?)<\/si>/g, (m, si) => { shared.push(allText(si)); return m; });

    const rows = [];
    const rowRe = /<row(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/row>)/g;
    let rm;
    while ((rm = rowRe.exec(sheet))) {
      const row = [];
      const inner = rm[1] || '';
      const cellRe = /<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g;
      let cm, next = 0;
      while ((cm = cellRe.exec(inner))) {
        const tag = '<c' + (cm[1] || '') + '>';
        const ref = attr(tag, 'r');
        const idx = ref ? colIndex(ref) : next;
        next = idx + 1;
        const type = attr(tag, 't');
        const body = cm[2] || '';
        const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        let val = null;
        if (type === 's') val = v != null ? (shared[parseInt(v, 10)] ?? '') : '';
        else if (type === 'inlineStr') val = allText(body);
        else if (type === 'str' || type === 'e') val = v != null ? decodeXml(v) : '';
        else if (type === 'b') val = v === '1';
        else if (v != null) { const n = Number(v); val = Number.isFinite(n) ? n : decodeXml(v); }
        row[idx] = val;
      }
      for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = null;
      rows.push(row);
    }
    return rows;
  }

  root.readXlsxRows = readXlsxRows;
  if (typeof module !== 'undefined' && module.exports) module.exports = { readXlsxRows };
})(typeof window !== 'undefined' ? window : globalThis);
