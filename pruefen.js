// Kochbuch-Verzeichnis v1.11 – Prüfskript: node pruefen.js (nur erfundene Daten)
const assert = require('assert'), fs = require('fs'), L = require('./lib.js');
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };
t('ISBN-10 wird zu ISBN-13 und zurück', () => {
  assert.strictEqual(L.normalize('0-306-40615-2'), '9780306406157');
  assert.strictEqual(L.to10('9780306406157'), '0306406152');
  assert.strictEqual(L.normalize('3-12345-678-1'), '9783123456787');
  assert.strictEqual(L.normalize('080442957X'), '9780804429573');
});
t('falsche Prüfziffer und Warencodes werden abgelehnt', () => {
  for (const s of ['9780306406158', '0306406153', '4006381333931', '', 'abc']) assert.strictEqual(L.normalize(s), '');
  assert.strictEqual(L.to10('9791234567896'), '');
});
t('ISBN aus erkanntem Text', () => {
  assert.deepStrictEqual(L.findIsbns('Druck 2020\nISBN 978-0-306-40615-7\n'), ['9780306406157']);
  assert.deepStrictEqual(L.findIsbns('ISBN-13: 978 0 306 4O615 7'), ['9780306406157']);
  assert.deepStrictEqual(L.findIsbns('ISBN-10: 0-8044-2957-X'), ['9780804429573']);
  assert.deepStrictEqual(L.findIsbns('Tel. 030 1234567, 2. Auflage'), []);
});
t('falsch gedruckte ISBN nur bei richtiger Länge', () => {
  assert.strictEqual(L.loose('978-0-306-40615-8'), '9780306406158');
  assert.strictEqual(L.loose('12345'), '');
});
t('Zusammenführen ohne Doppelte, Löschen bleibt', () => {
  const a = [{ id: '1', isbn: '9780306406157', mod: 5, title: 'Alt', cover: 'x' }];
  const r = L.merge(a, [{ id: '2', isbn: '9780306406157', mod: 9, title: 'Neu', cover: '' }, { id: '3', isbn: '', mod: 1, title: 'Ohne' }]);
  assert.deepStrictEqual([r.added, r.updated, r.changed[0].id, r.changed[0].cover], [1, 1, '1', 'x']);
  assert.strictEqual(L.merge([{ id: '1', mod: 9, deleted: true }], [{ id: '1', mod: 5 }]).changed.length, 0);
});
t('eigene Fotos bleiben beim Import erhalten', () => {
  const foto = 'data:image/jpeg;base64,AAAA', isbn = '9780306406157';
  const pc = { id: '1', isbn, mod: 9, title: 'PC', cover: '' }, handy = { id: '1', isbn, mod: 5, title: 'Handy', cover: foto };
  let r = L.merge([pc], [handy]);
  assert.deepStrictEqual([r.updated, r.changed[0].title, r.changed[0].cover], [1, 'PC', foto]);
  assert.strictEqual(L.merge(r.changed, [handy]).changed.length, 0);
  r = L.merge([handy], [{ ...pc, cover: 'https://books.google.com/x' }]);
  assert.deepStrictEqual([r.changed[0].title, r.changed[0].cover], ['PC', foto]);
  // ISBN am PC nachgetragen: kein Überschreiben durch den älteren Stand ohne ISBN
  r = L.merge([pc], [{ ...handy, isbn: '' }]);
  assert.deepStrictEqual([r.changed[0].isbn, r.changed[0].title], [isbn, 'PC']);
  // alter Löschvermerk und lebendes Buch mit gleicher ISBN in einer Datei
  r = L.merge([], [{ id: '0', isbn, mod: 99, deleted: true, cover: '' }, handy]);
  assert.deepStrictEqual(r.changed.map(b => b.id), ['1']);
});
t('leere neuere Einträge verdrängen keine Korrekturen', () => {
  const isbn = '9780306406157';
  const leer = { id: '1', isbn, mod: 9, status: 'missing', title: '', author: '', location: '', cover: '' };
  const gut = { id: '1', isbn, mod: 5, status: 'ok', title: 'Korrigiert', author: 'Muster', location: 'A1', cover: '' };
  for (const [lokal, datei] of [[leer, gut], [gut, leer]]) {
    const r = L.merge([lokal], [datei]);
    const e = r.changed[0] || lokal;
    assert.deepStrictEqual([e.title, e.author, e.location, e.status], ['Korrigiert', 'Muster', 'A1', 'ok']);
  }
  assert.strictEqual(L.merge([gut], [gut]).changed.length, 0);
  // neu eingetragene ISBN (noch ohne Treffer) holt nicht die Daten der alten zurück
  assert.strictEqual(L.merge([{ ...leer, isbn: '9783123456787' }], [gut]).changed.length, 0);
});
t('Excel-Datei ist ein ZIP mit ISBN als Text', () => {
  const x = Buffer.from(L.xlsx(L.excelRows([{ title: 'Suppen & <Eintöpfe>', isbn: '9780306406157' }]), [1, 1, 1, 1, 1, 1, 1, 1, 1]));
  assert.strictEqual(x.readUInt32LE(0), 0x04034b50);
  assert(x.includes('Suppen &amp; &lt;Eintöpfe&gt;') && x.includes('t="inlineStr"'));
});
t('alle Offline-Dateien sind vorhanden', () => {
  for (const f of fs.readFileSync('sw.js', 'utf8').match(/const FILES = \[(.*)\]/)[1].match(/'[^']+'/g)) assert(fs.existsSync(f.slice(1, -1)), f);
});
console.log(n + ' Prüfungen bestanden');
