// Kochbuch-Verzeichnis v1.11 – Logik ohne Oberfläche (ISBN, DNB-Daten, Excel, Zusammenführen)
(function (g) {
  'use strict';
  const clean = s => String(s || '').toUpperCase().replace(/[^0-9X]/g, '');
  const valid10 = s => /^\d{9}[\dX]$/.test(s) &&
    [...s].reduce((a, c, i) => a + (10 - i) * (c === 'X' ? 10 : +c), 0) % 11 === 0;
  const check13 = s => (10 - [...s.slice(0, 12)].reduce((a, c, i) => a + +c * (i % 2 ? 3 : 1), 0) % 10) % 10;
  const valid13 = s => /^97[89]\d{10}$/.test(s) && check13(s) === +s[12];
  const to13 = s => { const b = '978' + s.slice(0, 9); return b + check13(b); };
  const to10 = s => {
    if (!s || !s.startsWith('978')) return '';
    const b = s.slice(3, 12);
    const c = (11 - [...b].reduce((a, d, i) => a + (10 - i) * +d, 0) % 11) % 11;
    return b + (c === 10 ? 'X' : c);
  };
  // Beliebige Eingabe -> ISBN-13 oder '' (ungültig)
  const normalize = raw => { const s = clean(raw); return valid13(s) ? s : valid10(s) ? to13(s) : ''; };

  // Für falsch gedruckte ISBN: richtige Länge genügt
  const loose = raw => normalize(raw) || (/^(\d{9}[\dX]|\d{13})$/.test(clean(raw)) ? clean(raw) : '');

  // ISBN-Kandidaten aus erkanntem Text; Zeilen mit "ISBN" zuerst
  function findIsbns(text) {
    const found = [];
    const lines = String(text || '').split(/\n/);
    lines.sort((a, b) => /I\s?S\s?B\s?N/i.test(b) - /I\s?S\s?B\s?N/i.test(a));
    for (let line of lines) {
      line = line.replace(/I\s?S\s?B\s?N(\s?-?\s?1[03])?\s*:?/gi, ' ');
      for (const m of line.match(/\d[\dOolI \-–—.]{8,20}[\dXxOolI]/g) || []) {
        const d = clean(m.replace(/[Oo]/g, '0').replace(/[lI]/g, '1'));
        const tries = [];
        const p = d.search(/97[89]/);
        if (p >= 0) tries.push(d.slice(p, p + 13));
        if (d.length === 10) tries.push(d);
        for (const t of tries) {
          const n = normalize(t);
          if (n && !found.includes(n)) found.push(n);
        }
      }
    }
    return found;
  }

  const tidy = s => String(s || '').replace(/[\u0080-\u009f]/g, '').replace(/^\$P/, '').replace(/\s*[\/:;,]\s*$/, '').trim();
  const flip = n => { const p = n.split(','); return p.length === 2 ? p[1].trim() + ' ' + p[0].trim() : n; };

  // DNB-Antwort (MARC21-xml) -> Liste von Büchern
  function parseDnb(doc) {
    return [...doc.getElementsByTagNameNS('*', 'record')].map(rec => {
      const fields = [...rec.getElementsByTagNameNS('*', 'datafield')];
      const all = (tag, code) => fields.filter(f => f.getAttribute('tag') === tag)
        .flatMap(f => [...f.getElementsByTagNameNS('*', 'subfield')]
          .filter(s => s.getAttribute('code') === code).map(s => tidy(s.textContent)));
      const one = (tag, code) => all(tag, code)[0] || '';
      let authors = [...all('100', 'a'), ...all('700', 'a')].map(flip);
      authors = [...new Set(authors)].slice(0, 3);
      return {
        title: [one('245', 'a'), ...all('245', 'n'), ...all('245', 'p')].filter(Boolean).join('. '),
        subtitle: one('245', 'b'),
        author: authors.join('; '),
        publisher: one('264', 'b') || one('260', 'b'),
        year: ((one('264', 'c') || one('260', 'c')).match(/\d{4}/) || [''])[0],
        isbn: all('020', 'a').map(normalize).find(Boolean) || ''
      };
    }).filter(b => b.title);
  }

  // Zusammenführen: erst gleiche ID, sonst gleiche ISBN. Angaben: der neuere Stand gewinnt.
  // Eigene Fotos gehen nie verloren, auch wenn ihr Eintrag der ältere ist. Gelöschte bleiben gelöscht.
  const ownPhoto = b => String(b.cover || '').startsWith('data:');
  const pickCover = (first, second) => ownPhoto(first) ? first.cover : ownPhoto(second) ? second.cover : first.cover || second.cover || '';
  const TEXT = ['title', 'subtitle', 'author', 'publisher', 'year', 'location'];
  // Ein noch unvollständiger Eintrag überschreibt nie die Angaben eines fertigen zur selben ISBN
  function fill(winner, loser) {
    if (winner.deleted || loser.deleted || winner.status === 'ok' || loser.status !== 'ok' ||
      (winner.isbn && winner.isbn !== loser.isbn)) return winner;
    const n = { ...winner, isbn: loser.isbn, status: 'ok' };
    for (const k of TEXT) if (loser[k]) n[k] = loser[k];
    return n;
  }
  function merge(local, incoming) {
    const byId = new Map(), byIsbn = new Map();
    const remember = b => {
      byId.set(b.id, b);
      const same = b.isbn && byIsbn.get(b.isbn);
      if (b.isbn && (!same || same.id === b.id || same.deleted)) byIsbn.set(b.isbn, b);
    };
    local.forEach(remember);
    // Alte Löschvermerke zu einer ISBN, die in derselben Datei noch als Buch steht, nicht anwenden
    const alive = new Set(incoming.filter(b => !b.deleted && b.isbn).map(b => b.isbn));
    const changed = new Map();
    let added = 0, updated = 0;
    for (const b of incoming) {
      if (b.deleted && !byId.has(b.id) && alive.has(b.isbn)) continue;
      const old = byId.get(b.id) || (b.isbn ? byIsbn.get(b.isbn) : undefined);
      let n;
      if (!old) { n = b; if (!b.deleted) added++; }
      else if ((b.mod || 0) > (old.mod || 0)) {
        n = fill({ ...b, id: old.id, cover: b.deleted ? '' : pickCover(b, old) }, old);
        updated++;
      } else {
        if (b.deleted || old.deleted) continue;
        n = fill(old, b);
        const cover = pickCover(old, b);
        if (n === old && cover === (old.cover || '')) continue;
        n = { ...n, cover };
        updated++;
      }
      remember(n); changed.set(n.id, n);
    }
    return { changed: [...changed.values()], added, updated };
  }

  // ---- Excel (.xlsx) ohne Fremdbibliothek: ZIP ohne Kompression ----
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });
  const crc32 = u => { let c = ~0; for (const x of u) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };

  function zip(files) {
    const enc = new TextEncoder(), parts = [], central = [];
    let off = 0, cdLen = 0;
    const head = (len, fill) => { const u = new Uint8Array(len); fill(new DataView(u.buffer)); return u; };
    for (const [name, text] of files) {
      const n = enc.encode(name), d = enc.encode(text), crc = crc32(d);
      const local = head(30, v => {
        v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(6, 0x800, true);
        v.setUint16(12, 0x21, true); v.setUint32(14, crc, true);
        v.setUint32(18, d.length, true); v.setUint32(22, d.length, true); v.setUint16(26, n.length, true);
      });
      const cd = head(46, v => {
        v.setUint32(0, 0x02014b50, true); v.setUint16(4, 20, true); v.setUint16(6, 20, true);
        v.setUint16(8, 0x800, true); v.setUint16(14, 0x21, true); v.setUint32(16, crc, true);
        v.setUint32(20, d.length, true); v.setUint32(24, d.length, true); v.setUint16(28, n.length, true);
        v.setUint32(42, off, true);
      });
      parts.push(local, n, d); central.push(cd, n);
      off += 30 + n.length + d.length; cdLen += 46 + n.length;
    }
    const end = head(22, v => {
      v.setUint32(0, 0x06054b50, true); v.setUint16(8, files.length, true); v.setUint16(10, files.length, true);
      v.setUint32(12, cdLen, true); v.setUint32(16, off, true);
    });
    const all = [...parts, ...central, end];
    const out = new Uint8Array(all.reduce((a, p) => a + p.length, 0));
    all.reduce((pos, p) => (out.set(p, pos), pos + p.length), 0);
    return out;
  }

  const xml = s => String(s ?? '').replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
    .replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // rows[0] = Überschriften; alle Zellen als Text, damit ISBN nicht zur Zahl wird
  function xlsx(rows, widths) {
    const col = i => String.fromCharCode(65 + i);
    const sheet = rows.map((r, y) => `<row r="${y + 1}">` + r.map((v, x) =>
      `<c r="${col(x)}${y + 1}" t="inlineStr"${y ? '' : ' s="1"'}><is><t xml:space="preserve">${xml(v)}</t></is></c>`).join('') + '</row>').join('');
    const ref = `A1:${col(rows[0].length - 1)}${rows.length}`;
    const H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const M = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const P = 'http://schemas.openxmlformats.org/package/2006';
    const T = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
    return zip([
      ['[Content_Types].xml', `${H}<Types xmlns="${P}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${T}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${T}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${T}.styles+xml"/></Types>`],
      ['_rels/.rels', `${H}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', `${H}<workbook xmlns="${M}" xmlns:r="${R}"><sheets><sheet name="Kochbücher" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'Kochbücher'!${ref.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')}</definedName></definedNames></workbook>`],
      ['xl/_rels/workbook.xml.rels', `${H}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/styles" Target="styles.xml"/></Relationships>`],
      ['xl/styles.xml', `${H}<styleSheet xmlns="${M}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf xfId="0"/><xf xfId="0" fontId="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
      ['xl/worksheets/sheet1.xml', `${H}<worksheet xmlns="${M}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${sheet}</sheetData><autoFilter ref="${ref}"/></worksheet>`]
    ]);
  }

  function excelRows(books) {
    return [['Titel', 'Untertitel', 'Autor', 'Verlag', 'Jahr', 'Fach', 'ISBN-13', 'ISBN-10', 'Erfasst am'],
      ...books.map(b => [b.title, b.subtitle, b.author, b.publisher, b.year, b.location, b.isbn, to10(b.isbn),
        b.added ? new Date(b.added).toLocaleDateString('de-DE') : ''])];
  }

  const api = { clean, valid10, valid13, to13, to10, normalize, loose, findIsbns, parseDnb, merge, xlsx, excelRows };
  if (typeof module !== 'undefined') module.exports = api; else g.Lib = api;
})(this);
