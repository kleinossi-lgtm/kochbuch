// Kochbuch-Verzeichnis v1.11 – Oberfläche, Kamera, Speicher, Online-Suche
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const books = new Map(); // id -> Buch
  let db, stream, detector, scanning = false, editing = null, editPhoto = '';
  let lastId = '', undoId = '', wakeLock = null, torch = false;
  const FIELDS = ['title', 'subtitle', 'author', 'publisher', 'year'];

  // ---- Speicher (IndexedDB) ----
  const openDb = () => new Promise((res, rej) => {
    const r = indexedDB.open('kochbuecher', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('books', { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const save = list => new Promise((res, rej) => {
    const t = db.transaction('books', 'readwrite');
    for (const b of list) { books.set(b.id, b); t.objectStore('books').put(b); }
    t.oncomplete = () => { render(); res(); };
    t.onerror = t.onabort = () => { say('Speichern fehlgeschlagen – Speicherplatz prüfen', 'warn'); rej(t.error); };
  });
  const active = () => [...books.values()].filter(b => !b.deleted);
  const byIsbn = isbn => [...books.values()].find(b => b.isbn === isbn);
  const newId = () => crypto.randomUUID();

  // ---- Fächer ----
  const DEFAULT_SHELVES = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'B1', 'C1', 'C2', 'C6', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6'];
  const stored = (key, fallback) => { try { return localStorage.getItem(key) ?? fallback; } catch (e) { return fallback; } };
  const store = (key, value) => { try { localStorage.setItem(key, value); } catch (e) { /* nur Komfort */ } };
  const shelfNames = list => [...new Set(list.map(v => String(v).trim().slice(0, 60)).filter(Boolean))];
  let shelfSet = { list: DEFAULT_SHELVES, mod: 0 };
  try { shelfSet = JSON.parse(stored('kochbuch-faecher', '')) || shelfSet; } catch (e) { /* Vorgabe */ }
  const shelf = () => $('shelf').value;
  // Eingestellte Fächer plus alle, die bei Büchern noch stehen
  const allShelves = () => shelfNames([...shelfSet.list, ...active().map(b => b.location || '').sort()]);
  function fill(select, value, empty) {
    const names = allShelves();
    if (value && !names.includes(value) && value !== '-') names.push(value);
    select.replaceChildren(new Option(empty, ''), ...names.map(n => new Option(n, n)));
    select.value = value || '';
  }
  function fillShelves() {
    fill($('shelf'), stored('kochbuch-regal', ''), 'ohne Fach');
    const filter = $('shelfFilter').value;
    fill($('shelfFilter'), filter === '-' ? '' : filter, 'Alle Fächer');
    $('shelfFilter').add(new Option('Ohne Fach', '-'));
    if (filter === '-') $('shelfFilter').value = '-';
  }
  const move = (id, location) => save([{ ...books.get(id), location, mod: Date.now() }]);
  let moved = null; // letztes Verschieben per Scan, für „Rückgängig“

  // ---- Online-Suche ----
  const get = async url => {
    const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r;
  };
  async function dnb(query, max) {
    const url = 'https://services.dnb.de/sru/dnb?version=1.1&operation=searchRetrieve&recordSchema=MARC21-xml&maximumRecords=' + max + '&query=' + encodeURIComponent(query);
    return Lib.parseDnb(new DOMParser().parseFromString(await (await get(url)).text(), 'text/xml'));
  }
  async function openLibrary(isbn) {
    const d = (await (await get('https://openlibrary.org/search.json?fields=title,subtitle,author_name,publisher,first_publish_year&isbn=' + isbn)).json()).docs[0];
    return d && {
      title: d.title || '', subtitle: d.subtitle || '', author: (d.author_name || []).slice(0, 3).join('; '),
      publisher: (d.publisher || [])[0] || '', year: String(d.first_publish_year || '')
    };
  }
  // Lädt ein Bild testweise; Ergebnis '' = kein echtes Cover
  const tryImage = (url, isPlaceholder) => new Promise(res => {
    const i = new Image();
    const done = v => { clearTimeout(timer); res(v); };
    const timer = setTimeout(done, 10000, '');
    i.onload = () => done(i.naturalWidth > 1 && !isPlaceholder(i) ? url : '');
    i.onerror = () => done('');
    i.src = url;
  });
  // Open Library zuerst, dann Google Books. Google liefert statt „nichts“ ein graues Ersatzbild mit 128×184.
  const coverUrl = async isbn =>
    await tryImage('https://covers.openlibrary.org/b/isbn/' + isbn + '-M.jpg?default=false', () => false) ||
    await tryImage('https://books.google.com/books/content?vid=ISBN:' + isbn + '&printsec=frontcover&img=1&zoom=1', i => i.naturalWidth === 128 && i.naturalHeight === 184);

  // Fehlende Cover nachladen; ändert „mod“ nicht (jedes Gerät sucht selbst)
  const COVER_SOURCES = 2;
  let coverRun = false;
  async function findCovers(all) {
    if (coverRun || !navigator.onLine) return;
    coverRun = true;
    const list = active().filter(b => b.isbn && !b.cover && b.status !== 'new' && (all || b.coverTry !== COVER_SOURCES));
    let found = 0, n = 0;
    for (const { id, isbn } of list) {
      $('coverMsg').textContent = `Cover werden gesucht: ${++n} von ${list.length} …`;
      const url = await coverUrl(isbn);
      const b = books.get(id);
      if (!navigator.onLine) break;
      if (!b || b.deleted || b.cover || b.isbn !== isbn) continue;
      if (url) found++;
      await save([{ ...b, cover: url, coverTry: COVER_SOURCES }]);
    }
    $('coverMsg').textContent = list.length ? `${found} Cover gefunden, ${list.length - found} ohne Treffer.` : '';
    coverRun = false;
  }
  // Ergebnis: {data} gefunden, {} nicht gefunden; Fehler = Netz/Dienst nicht erreichbar
  async function lookup(isbn) {
    let failed = false, data;
    for (const source of [
      async () => (await dnb('num=' + isbn, 3))[0] || (Lib.to10(isbn) ? (await dnb('num=' + Lib.to10(isbn), 3))[0] : undefined),
      () => openLibrary(isbn)
    ]) {
      try { data = await source(); } catch (e) { failed = true; }
      if (data) break;
    }
    if (!data && failed) throw new Error('offline');
    return { data };
  }

  // Suchen nacheinander im Hintergrund, damit das Scannen nicht wartet
  let queue = Promise.resolve();
  const enqueue = id => { queue = queue.then(() => complete(id)).catch(console.error); };
  async function complete(id) {
    let result;
    try { result = await lookup(books.get(id).isbn); }
    catch (e) { return patch(id, { status: 'offline' }); }
    const b = books.get(id);
    if (!b || b.deleted || b.status === 'ok') return;
    const online = b.cover ? '' : await coverUrl(b.isbn);
    const now = books.get(id); // inzwischen evtl. geändert (Foto, Eingabe)
    if (!now || now.deleted || now.status === 'ok') return;
    const values = { cover: now.cover || online, status: result.data || now.title ? 'ok' : 'missing' };
    for (const k of FIELDS) if (!now[k] && result.data?.[k]) values[k] = result.data[k];
    return patch(id, values);
  }
  async function patch(id, values) {
    const b = books.get(id);
    if (!b || b.deleted) return;
    if (Object.keys(values).every(k => b[k] === values[k])) return;
    // Automatische Suchen ändern „mod“ nicht: das steht nur für eigene Änderungen
    const n = { ...b, ...values };
    await save([n]); // zeichnet neu; das „letzte Buch“ bleibt, wie es ist
  }
  const retry = () => active().filter(b => b.isbn && b.status !== 'ok').forEach(b => enqueue(b.id));

  // ---- Eintragen ----
  async function addIsbn(isbn, quiet) {
    $('candidates').replaceChildren();
    const old = byIsbn(isbn);
    if (old && !old.deleted) {
      const to = shelf();
      if (to && to !== old.location) {
        moved = { id: old.id, from: old.location || '' };
        lastId = old.id;
        await move(old.id, to);
        if (!quiet) beep(true);
        say('Verschoben nach ' + to + ': ' + (old.title || old.isbn), 'ok');
        return;
      }
      say('Schon vorhanden: ' + (old.title || old.isbn), 'warn');
      if (!quiet) beep(false);
      showLast(old);
      return;
    }
    const b = { id: old ? old.id : newId(), isbn, title: '', subtitle: '', author: '', publisher: '', year: '', cover: '', location: shelf(), status: 'new', added: Date.now(), mod: Date.now() };
    undoId = b.id;
    moved = null;
    await save([b]);
    beep(true);
    say('Eingetragen: ' + isbn, 'ok');
    showLast(b);
    enqueue(b.id);
  }

  let audio;
  function beep(ok) {
    try {
      audio = audio || new AudioContext();
      audio.resume();
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = ok ? 1200 : 300;
      g.gain.value = 0.15;
      o.connect(g).connect(audio.destination);
      o.start(); o.stop(audio.currentTime + (ok ? 0.12 : 0.35));
    } catch (e) { /* Ton ist nur Zugabe */ }
    navigator.vibrate?.(ok ? 80 : [80, 80, 80]);
  }
  function say(text, cls = '') { $('msg').textContent = text; $('msg').className = cls; }

  // ---- Kamera und Barcode ----
  async function startCamera() {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } });
    } catch (e) { say('Kamera nicht verfügbar. Bitte den Zugriff erlauben.', 'warn'); return; }
    $('video').srcObject = stream;
    await $('video').play();
    $('camBtn').textContent = 'Kamera stoppen';
    $('ocrBtn').disabled = false;
    $('torchBtn').hidden = !stream.getVideoTracks()[0].getCapabilities?.().torch;
    keepAwake();
    audio = audio || new AudioContext();
    if (!('BarcodeDetector' in window)) { say('Dieser Browser liest keine Barcodes. „ISBN-Text lesen“ verwenden.', 'warn'); return; }
    detector = detector || new BarcodeDetector({ formats: ['ean_13'] });
    scanning = true;
    say('Barcode in den Rahmen halten');
    loop();
  }
  function stopCamera() {
    scanning = false;
    stream?.getTracks().forEach(t => t.stop());
    stream = null;
    $('video').srcObject = null;
    $('camBtn').textContent = 'Kamera starten';
    $('ocrBtn').disabled = true;
    $('torchBtn').hidden = true;
    setTorchState(false);
    wakeLock?.release().catch(() => {});
    wakeLock = null;
  }
  async function keepAwake() {
    try {
      const lock = await navigator.wakeLock?.request('screen');
      if (stream) wakeLock = lock; else lock?.release();
    } catch (e) { /* nur Komfort */ }
  }
  function setTorchState(on) {
    torch = on;
    $('torchBtn').setAttribute('aria-pressed', String(on));
    $('torchBtn').textContent = on ? 'Licht aus' : 'Licht';
  }
  // Zweimal gleich gelesen = sicher; dasselbe Buch erst wieder, wenn es 2 s aus dem Bild war
  let candidate = '', hits = 0, lastCode = '', lastSeen = 0, running = false;
  async function loop() {
    if (running) return;
    running = true;
    while (scanning) {
      try {
        for (const c of await detector.detect($('video'))) {
          const code = c.rawValue;
          if (code === lastCode && Date.now() - lastSeen < 2000) { lastSeen = Date.now(); continue; }
          if (code !== candidate) { candidate = code; hits = 1; continue; }
          if (++hits < 2) continue;
          lastCode = code; lastSeen = Date.now(); candidate = '';
          if (Lib.valid13(code)) await addIsbn(code);
          else noIsbn(code);
        }
      } catch (e) { /* Bild noch nicht bereit */ }
      await new Promise(r => setTimeout(r, 150));
    }
    running = false;
  }

  // Warencode statt ISBN (z. B. Sonderausgaben mit Art.-Nr.): sagen, wie es weitergeht
  function noIsbn(code) {
    lastId = '';
    renderLast();
    beep(false);
    say('Kein ISBN-Barcode (' + code + '). Dieses Buch wurde nicht eingetragen.', 'warn');
    const openManual = () => { $('manual').open = true; };
    $('candidates').replaceChildren(
      el('p', 'Schlage die Seite mit dem Impressum auf (vorn oder hinten). Steht dort eine ISBN, tippe auf „ISBN-Text lesen“. Sonst:'),
      button('Titel suchen', () => { openManual(); $('titleInput').focus(); }, 'primary'),
      button('Buch von Hand eintragen', () => openEdit(null)));
  }

  // ---- Texterkennung ----
  let worker;
  async function readText(source) {
    lastId = '';
    renderLast();
    say('Text wird gelesen …');
    $('candidates').replaceChildren();
    try {
      const base = new URL('vendor/', location.href).href;
      worker = worker || await Tesseract.createWorker('eng', 1, {
        workerPath: base + 'worker.min.js', corePath: base.slice(0, -1), langPath: base.slice(0, -1), workerBlobURL: false
      });
      const { data } = await worker.recognize(source);
      const found = Lib.findIsbns(data.text);
      if (!found.length) { say('Keine gültige ISBN erkannt. Näher ran, gutes Licht, oder eintippen.', 'warn'); beep(false); return; }
      say('Bitte mit dem Buch vergleichen und antippen:', 'ok');
      for (const isbn of found.slice(0, 4)) {
        $('candidates').append(button(isbn + (Lib.to10(isbn) ? '  (alt: ' + Lib.to10(isbn) + ')' : ''), () => {
          $('candidates').replaceChildren();
          addIsbn(isbn);
        }, 'primary'));
      }
    } catch (e) { console.error(e); worker = null; say('Texterkennung nicht möglich. Beim ersten Mal ist Internet nötig.', 'warn'); }
  }
  function toCanvas(src, w, h) {
    const scale = Math.min(1, 2000 / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    return c;
  }

  // ---- Darstellung ----
  function el(tag, text, cls) {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }
  function button(text, onClick, cls) {
    const b = el('button', text, cls);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }
  const statusText = { new: 'wird gesucht …', offline: 'Noch nicht gesucht (kein Internet)', missing: 'Nicht gefunden – bitte nacharbeiten' };
  function row(b, tag = 'li') {
    const li = el(tag, undefined, 'book');
    const img = b.cover ? el('img') : el('div', undefined, 'noimg');
    if (b.cover) { img.loading = 'lazy'; img.alt = ''; img.src = b.cover; }
    const text = el('div');
    text.append(el('b', b.title || 'ISBN ' + b.isbn),
      el('span', [b.author, b.publisher, b.year].filter(Boolean).join(' · ')),
      el('span', b.isbn));
    if (b.status !== 'ok') text.append(el('span', statusText[b.status], 'todo'));
    const pick = el('select');
    pick.setAttribute('aria-label', 'Fach');
    fill(pick, b.location, 'Fach?');
    pick.addEventListener('click', e => e.stopPropagation());
    pick.addEventListener('change', () => { moved = null; move(b.id, pick.value); });
    li.append(img, text, pick);
    li.addEventListener('click', () => openEdit(b.id));
    return li;
  }
  function showLast(b) {
    lastId = b.id;
    renderLast();
  }
  function renderLast() {
    const b = books.get(lastId);
    const show = !!b && !b.deleted;
    $('last').replaceChildren(...(show ? [row(b, 'div')] : []));
    $('lastActions').hidden = !show;
    $('lastTitle').hidden = !show;
    $('undoBtn').hidden = lastId !== undoId && lastId !== moved?.id;
  }
  // Ab 25 geänderten Büchern seit der letzten Sicherung erinnern
  const lastExport = () => { try { return +localStorage.getItem('kochbuch-export') || 0; } catch (e) { return 0; } };
  function remind() {
    const n = active().filter(b => b.mod > lastExport()).length;
    $('remind').hidden = n < 25;
    $('remindText').textContent = n + ' Bücher sind noch nicht gesichert.';
  }
  function render() {
    const all = active();
    const todo = all.filter(b => b.status !== 'ok');
    $('count').textContent = all.length + (all.length === 1 ? ' Buch' : ' Bücher');
    $('todoCount').textContent = todo.length;
    $('retryBtn').hidden = !todo.some(b => b.isbn);
    $('coverBtn').hidden = !all.some(b => b.isbn && !b.cover);
    fillShelves();
    const only = $('shelfFilter').value;
    const words = $('search').value.toLowerCase().split(/\s+/).filter(Boolean);
    const list = ($('todoOnly').checked ? todo : all).filter(b => {
      if (only && (b.location || '-') !== only) return false;
      const hay = [b.title, b.subtitle, b.author, b.publisher, b.year, b.location, b.isbn, Lib.to10(b.isbn)].join(' ').toLowerCase();
      return words.every(w => hay.includes(w) || (/^[\d-]+x?$/.test(w) && hay.includes(w.replace(/-/g, ''))));
    }).sort((a, b) => (a.title || '~').localeCompare(b.title || '~', 'de'));
    $('books').replaceChildren(...list.map(b => row(b)));
    renderLast();
    remind();
  }

  // ---- Bearbeiten ----
  function openEdit(id) {
    editing = id ? books.get(id) : null;
    editPhoto = '';
    const f = $('editForm');
    f.reset();
    for (const k of [...FIELDS, 'isbn']) f.elements[k].value = editing?.[k] || '';
    fill(f.elements.location, editing ? editing.location : shelf(), 'ohne Fach');
    $('editError').textContent = '';
    $('editCover').hidden = !editing?.cover;
    if (editing?.cover) $('editCover').src = editing.cover;
    f.querySelector('[value=delete]').hidden = !editing;
    $('edit').returnValue = '';
    $('edit').showModal();
  }
  $('editForm').addEventListener('submit', async e => {
    e.preventDefault();
    const action = e.submitter?.value, f = $('editForm');
    if (action === 'delete') {
      if (!confirm('Dieses Buch wirklich löschen?')) return;
      await save([{ ...books.get(editing.id), deleted: true, cover: '', mod: Date.now() }]);
    } else if (action === 'save') {
      const v = {};
      for (const k of [...FIELDS, 'isbn', 'location']) v[k] = f.elements[k].value.trim();
      if (v.isbn && v.isbn !== editing?.isbn) {
        v.isbn = acceptIsbn(v.isbn);
        if (!v.isbn) { $('editError').textContent = 'Diese ISBN ist ungültig (Länge oder Prüfziffer).'; return; }
      }
      if (!v.title && !v.isbn) { $('editError').textContent = 'Bitte Titel oder ISBN eintragen.'; return; }
      const other = v.isbn && byIsbn(v.isbn);
      if (other && !other.deleted && other.id !== editing?.id) { $('editError').textContent = 'Diese ISBN gibt es schon in der Liste.'; return; }
      const base = editing ? books.get(editing.id) : (other || { id: newId(), cover: '', added: Date.now() });
      const search = !!v.isbn && v.isbn !== editing?.isbn;
      let cover = editPhoto || base.cover;
      if (search && editing) {
        // Unverändert gelassene Angaben gehörten zur alten ISBN: neu holen
        if (editing.isbn) for (const k of FIELDS) if (v[k] === editing[k]) v[k] = '';
        if (!cover.startsWith('data:')) cover = '';
      }
      const n = { ...base, ...v, cover, deleted: false, status: search ? 'new' : v.title ? 'ok' : 'missing', mod: Date.now() };
      await save([n]);
      if (search) { showLast(n); enqueue(n.id); }
    }
    $('edit').close();
  });
  // Gültige ISBN direkt; falsch gedruckte nur nach Bestätigung
  function acceptIsbn(raw) {
    const ok = Lib.normalize(raw);
    if (ok) return ok;
    const l = Lib.loose(raw);
    return l && confirm('Die Prüfziffer von ' + l + ' stimmt nicht. Steht die Nummer genau so im Buch und soll sie trotzdem gespeichert werden?') ? l : '';
  }
  // Foto verkleinern (Cover)
  function thumb(src, w, h) {
    const scale = Math.min(1, 400 / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.8);
  }
  async function setCover(id, data) {
    const b = books.get(id);
    if (!b || b.deleted) return;
    await save([{ ...b, cover: data, mod: Date.now() }]);
    say('Cover gespeichert: ' + (b.title || b.isbn), 'ok');
    navigator.vibrate?.(40);
  }
  // Wie beim Buch in der Liste: Foto mit der Kamera-App, dort ist der Ausschnitt frei wählbar
  let shotTarget = '', resume = false;
  $('shotBtn').addEventListener('click', () => {
    shotTarget = lastId;
    resume = !!stream;
    stopCamera();
    $('shotFile').value = '';
    $('shotFile').click();
  });
  // Danach läuft das Scannen weiter, ohne dasselbe Buch sofort erneut zu melden
  async function resumeScan() {
    if (!resume) return;
    resume = false;
    lastSeen = Date.now();
    await startCamera();
  }
  $('shotFile').addEventListener('cancel', resumeScan);
  $('shotFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    await resumeScan();
    if (!file) return;
    const bmp = await createImageBitmap(file);
    await setCover(shotTarget, thumb(bmp, bmp.width, bmp.height));
  });
  $('undoBtn').addEventListener('click', async () => {
    if (moved && moved.id === lastId) {
      const { id, from } = moved;
      moved = null;
      await move(id, from);
      say('Zurück in ' + (from || 'ohne Fach'), 'warn');
      return;
    }
    const b = books.get(undoId);
    if (!b) return;
    undoId = ''; lastId = '';
    await save([{ ...b, deleted: true, cover: '', mod: Date.now() }]);
    say('Zurückgenommen: ' + (b.title || b.isbn), 'warn');
  });
  $('torchBtn').addEventListener('click', async () => {
    try {
      await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: !torch }] });
      setTorchState(!torch);
    } catch (e) { say('Licht lässt sich nicht schalten.', 'warn'); }
  });
  $('coverFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    const bmp = await createImageBitmap(file);
    editPhoto = thumb(bmp, bmp.width, bmp.height);
    $('editCover').src = editPhoto;
    $('editCover').hidden = false;
    e.target.value = '';
  });

  // ---- Export / Import ----
  function download(data, name, type) {
    const a = el('a');
    a.href = URL.createObjectURL(new Blob([data], { type }));
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  const stamp = () => new Date().toLocaleDateString('sv-SE');
  $('xlsxBtn').addEventListener('click', () => {
    const list = active().sort((a, b) => a.title.localeCompare(b.title, 'de'));
    download(Lib.xlsx(Lib.excelRows(list), [45, 35, 28, 24, 7, 20, 16, 13, 12]), `Kochbuecher_v1.11_${stamp()}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  });
  const photoCount = () => {
    const n = active().filter(b => b.cover.startsWith('data:')).length;
    return `Eigene Fotos in der Liste: ${n}.`;
  };
  $('exportBtn').addEventListener('click', () => {
    download(JSON.stringify({ app: 'kochbuecher', version: '1.11', books: [...books.values()], shelves: shelfSet }), `Kochbuecher_Sicherung_v1.11_${stamp()}.json`, 'application/json');
    try { localStorage.setItem('kochbuch-export', String(Date.now())); } catch (e) { /* dann erinnert die App weiter */ }
    remind();
    $('backupMsg').textContent = `Sicherungsdatei mit ${active().length} Büchern erstellt. ${photoCount()}`;
  });
  // Nur bekannte Felder mit erwartetem Typ übernehmen
  function cleanImport(b) {
    const s = (v, n = 500) => typeof v === 'string' ? v.slice(0, n) : '';
    const n = {
      id: s(b.id, 60), isbn: Lib.loose(b.isbn), title: s(b.title), subtitle: s(b.subtitle), author: s(b.author),
      publisher: s(b.publisher), year: s(b.year, 4), location: s(b.location, 60), status: ['new', 'ok', 'missing', 'offline'].includes(b.status) ? b.status : 'ok',
      cover: /^(data:image\/jpeg;base64,|https:\/\/covers\.openlibrary\.org\/|https:\/\/books\.google\.com\/books\/content\?)/.test(b.cover) ? b.cover : '',
      added: +b.added || Date.now(), mod: +b.mod || 0, deleted: !!b.deleted
    };
    return n.id && (n.isbn || n.title || n.deleted) ? n : null;
  }
  $('remindBtn').addEventListener('click', () => $('exportBtn').click());
  $('importFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const d = JSON.parse(await file.text());
      if (d.app !== 'kochbuecher' || !Array.isArray(d.books)) throw new Error('format');
      const r = Lib.merge([...books.values()], d.books.map(cleanImport).filter(Boolean));
      if (Array.isArray(d.shelves?.list) && +d.shelves.mod > shelfSet.mod) {
        shelfSet = { list: shelfNames(d.shelves.list), mod: +d.shelves.mod };
        store('kochbuch-faecher', JSON.stringify(shelfSet));
      }
      await save(r.changed);
      $('backupMsg').textContent = `Import fertig: ${r.added} neu, ${r.updated} aktualisiert. ${photoCount()}`;
      retry();
    } catch (err) { console.error(err); $('backupMsg').textContent = 'Das ist keine gültige Sicherungsdatei.'; }
    e.target.value = '';
  });

  // ---- Bedienung ----
  document.querySelectorAll('nav button').forEach(btn => btn.addEventListener('click', () => {
    document.querySelectorAll('nav button').forEach(x => x.classList.toggle('active', x === btn));
    for (const t of ['scan', 'list', 'backup']) $('tab-' + t).hidden = t !== btn.dataset.tab;
    if (btn.dataset.tab !== 'scan') stopCamera();
  }));
  $('shelf').addEventListener('change', () => store('kochbuch-regal', shelf()));
  $('shelfFilter').addEventListener('change', render);
  $('shelfEdit').addEventListener('click', () => {
    const text = prompt('Fächer, durch Komma getrennt:', shelfSet.list.join(', '));
    if (text === null) return;
    shelfSet = { list: shelfNames(text.split(',')), mod: Date.now() };
    store('kochbuch-faecher', JSON.stringify(shelfSet));
    render();
  });
  $('camBtn').addEventListener('click', () => stream ? stopCamera() : startCamera());
  $('ocrBtn').addEventListener('click', () => {
    const v = $('video');
    readText(toCanvas(v, v.videoWidth, v.videoHeight));
  });
  $('ocrFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    const bmp = await createImageBitmap(file);
    await readText(toCanvas(bmp, bmp.width, bmp.height));
    e.target.value = '';
  });
  $('isbnForm').addEventListener('submit', e => {
    e.preventDefault();
    const isbn = acceptIsbn($('isbnInput').value);
    if (!isbn) return say('Ungültige ISBN – bitte prüfen.', 'warn');
    $('isbnInput').value = '';
    addIsbn(isbn);
  });
  $('titleForm').addEventListener('submit', async e => {
    e.preventDefault();
    const words = $('titleInput').value.replace(/["=()<>/]/g, ' ').split(/\s+/).filter(w => w && !/^(and|or|not)$/i.test(w));
    if (!words.length) return;
    $('titleHits').replaceChildren(el('p', 'Suche …'));
    try {
      const found = await dnb(words.map(w => `woe="${w}"`).join(' and '), 15);
      $('titleHits').replaceChildren(...(found.length ? found.map(hit => button([hit.title, hit.author, hit.publisher, hit.year].filter(Boolean).join(' · '), async () => {
        $('titleHits').replaceChildren();
        if (hit.isbn) return addIsbn(hit.isbn);
        const b = { ...hit, id: newId(), cover: '', location: shelf(), status: 'ok', added: Date.now(), mod: Date.now() };
        undoId = b.id;
        await save([b]);
        beep(true);
        say('Eingetragen: ' + b.title, 'ok');
        showLast(b);
      })) : [el('p', 'Nichts gefunden.')]));
    } catch (err) { $('titleHits').replaceChildren(el('p', 'Suche nicht erreichbar.')); }
  });
  $('manualBtn').addEventListener('click', () => openEdit(null));
  $('search').addEventListener('input', render);
  $('todoOnly').addEventListener('change', render);
  $('retryBtn').addEventListener('click', retry);
  $('coverBtn').addEventListener('click', () => findCovers(true));
  window.addEventListener('online', retry);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopCamera(); });

  openDb().then(d => {
    db = d;
    db.transaction('books').objectStore('books').getAll().onsuccess = e => {
      for (const b of e.target.result) books.set(b.id, b);
      render();
      retry_new();
      queue = queue.then(() => findCovers(false)).catch(console.error);
    };
  }).catch(() => say('Speicher nicht verfügbar (privater Modus?)', 'warn'));
  // Beim Start nur das Unerledigte nachholen, „nicht gefunden“ bleibt stehen
  const retry_new = () => active().filter(b => b.isbn && (b.status === 'new' || b.status === 'offline')).forEach(b => enqueue(b.id));
  navigator.storage?.persist?.();
  // Updates: beim Zurückkehren in die App nachsehen und zum Neuladen anbieten
  if ('serviceWorker' in navigator) {
    const hadWorker = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadWorker) $('update').hidden = false; });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    });
  }
  $('updateBtn').addEventListener('click', () => location.reload());
})();
