/**
 * Receipt / bank screenshot scanning and bank statement import.
 *
 * Everything runs on the device:
 *   - OCR is done by Tesseract.js (WebAssembly), bundled in www/vendor/tesseract,
 *   - parsing and categorization by parsers.js.
 * No image or text ever leaves the phone, and there are no API keys.
 *
 * Results are never saved directly: the user always gets a review screen first.
 */
(function () {
  'use strict';

  const P = window.ExpenseParsers;
  const { CATEGORIES, CAT, toDateISO } = window.ExpenseLib;
  const $ = (id) => document.getElementById(id);

  let hooks = null;          // provided by app.js via Scanner.setup()
  let rows = [];             // rows currently in the review screen
  let lastTexts = [];        // OCR text of each scanned image, for re-parsing with another mode
  let progressCb = null;

  // ---------------------------------------------------------------- OCR engine

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load the OCR engine.'));
      document.head.append(s);
    });
  }

  let workerPromise = null;
  function getWorker() {
    if (!workerPromise) {
      workerPromise = (async () => {
        if (!window.Tesseract) await loadScript('vendor/tesseract/tesseract.min.js');
        const base = new URL('vendor/tesseract/', location.href).href;
        return window.Tesseract.createWorker(['ron', 'eng'], 1 /* LSTM only */, {
          workerPath: base + 'worker.min.js',
          corePath: base + 'core',
          langPath: base + 'lang',
          workerBlobURL: false,
          logger: (m) => progressCb && progressCb(m),
        });
      })().catch((err) => { workerPromise = null; throw err; });
    }
    return workerPromise;
  }

  /** Scale, straighten (EXIF) and boost contrast: makes OCR noticeably more accurate on phone photos. */
  async function prepareImage(file) {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const longest = Math.max(bmp.width, bmp.height);
    let scale = Math.min(1, 2400 / longest);
    if (bmp.width * scale < 1100) scale = Math.min(2.5, 1100 / bmp.width);
    const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close && bmp.close();

    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const v = Math.max(0, Math.min(255, (g - 128) * 1.35 + 128));
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  // ---------------------------------------------------------------- flows

  async function scanImages(files) {
    files = [...files].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    if (files.some((f) => f.size > MAX_IMAGE_BYTES)) { hooks.toast('Image too large (max 30 MB)'); return; }
    if (files.length > 10) { hooks.toast('Please scan up to 10 images at a time'); return; }
    openDialog();
    showBusy('Starting the scanner…', 0);

    try {
      const worker = await getWorker();
      const texts = [];
      for (let i = 0; i < files.length; i++) {
        const label = files.length > 1 ? `Reading image ${i + 1} of ${files.length}…` : 'Reading the text…';
        progressCb = (m) => {
          if (m.status === 'recognizing text') showBusy(label, m.progress);
          else if (/loading|initializ/.test(m.status)) showBusy('Loading the scanner (first time only)…', m.progress);
        };
        showBusy(label, 0);
        const canvas = await prepareImage(files[i]);
        const { data } = await worker.recognize(canvas);
        texts.push(data.text);
      }
      progressCb = null;
      lastTexts = texts;
      const mode = guessMode(texts);
      $('scanMode').value = mode;
      buildRowsFromText(mode, texts);
      hideBusy();
    } catch (err) {
      progressCb = null;
      hideBusy();
      closeDialog();
      hooks.toast(`Scan failed: ${err.message || err}`);
    }
  }

  /** A receipt has a TOTAL line; a banking app screenshot is a list of several amounts. */
  function guessMode(texts) {
    const ctx = { ref: new Date(), learned: hooks.getState().learned };
    let bankRows = 0, receipts = 0;
    for (const t of texts) {
      const r = P.parseReceipt(t, ctx);
      const b = P.parseBankScreenshot(t, ctx);
      if (b.length >= 2 && r.confidence !== 'high') bankRows += b.length; else receipts++;
    }
    return bankRows > 0 && receipts === 0 ? 'bank' : 'receipt';
  }

  function buildRowsFromText(mode, texts) {
    const ctx = { ref: new Date(), learned: hooks.getState().learned };
    const today = toDateISO(new Date());
    let found = [];
    if (mode === 'receipt') {
      for (const t of texts) {
        const r = P.parseReceipt(t, ctx);
        found.push({
          description: r.merchant, amount: r.amount, date: r.date || today, category: r.category,
          missingDate: !r.date, lowConfidence: r.confidence === 'low',
        });
      }
    } else {
      found = texts.flatMap((t) => P.parseBankScreenshot(t, ctx)).map((tx) => ({
        ...tx, date: tx.date || today, missingDate: !tx.date,
      }));
    }
    setRows(found, mode === 'receipt' ? 'Scanned receipt' : 'Scanned bank screenshot');
  }

  const MAX_CSV_BYTES = 5 * 1024 * 1024;
  const MAX_IMAGE_BYTES = 30 * 1024 * 1024;

  async function importBankCsv(file) {
    if (file.size > MAX_CSV_BYTES) { hooks.toast('This file is too large for a bank statement (max 5 MB)'); return; }
    let result;
    try {
      result = P.parseBankCsv(await file.text(), { ref: new Date(), learned: hooks.getState().learned });
    } catch (err) {
      hooks.toast(err.message);
      return;
    }
    if (!result.transactions.length) {
      hooks.toast('No spending found in this file');
      return;
    }
    lastTexts = [];
    openDialog();
    setRows(result.transactions,
      `Bank statement: ${result.transactions.length} payments${result.skipped ? `, ${result.skipped} skipped (income, failed or unreadable)` : ''}`);
  }

  // ---------------------------------------------------------------- review screen

  function setRows(found, source) {
    const existing = hooks.getState().expenses;
    rows = found.map((r) => {
      const dup = r.amount && P.isLikelyDuplicate(r, existing);
      return {
        ...r,
        suggested: r.category,
        selected: !!r.amount && !dup,
        duplicate: dup,
      };
    });
    $('scanSource').textContent = source;
    const text = lastTexts.join('\n\n────────\n\n');
    $('scanModeWrap').hidden = !text;
    $('scanText').textContent = text;
    $('scanTextWrap').hidden = !text;
    renderRows();
  }

  function renderRows() {
    const list = $('scanRows');
    list.replaceChildren();
    if (!rows.length) {
      const p = document.createElement('p');
      p.className = 'empty';
      p.textContent = 'Nothing recognized. Try a sharper, well-lit photo, or switch the "Read as" option.';
      list.append(p);
    }
    rows.forEach((r, i) => list.append(rowElement(r, i)));
    updateCount();
  }

  function rowElement(r, i) {
    const wrap = document.createElement('div');
    wrap.className = 'scan-row' + (r.selected ? '' : ' off');

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = r.selected;
    check.setAttribute('aria-label', 'Include this expense');
    check.addEventListener('change', () => { r.selected = check.checked; wrap.classList.toggle('off', !r.selected); updateCount(); });

    const fields = document.createElement('div');
    fields.className = 'scan-fields';

    const desc = input('text', r.description, 'Description');
    desc.className = 'scan-desc';
    desc.addEventListener('input', () => { r.description = desc.value; });

    const amount = input('text', r.amount ? (r.amount / 100).toFixed(2) : '', 'Amount');
    amount.inputMode = 'decimal';
    amount.className = 'scan-amount' + (r.amount ? '' : ' needs');
    amount.placeholder = '0.00';
    amount.addEventListener('input', () => {
      const c = window.ExpenseLib.toCents(amount.value);
      r.amount = Number.isFinite(c) && c > 0 ? c : null;
      amount.classList.toggle('needs', !r.amount);
      if (r.amount && !r.selected && !r.duplicate) { r.selected = check.checked = true; wrap.classList.remove('off'); }
      updateCount();
    });

    const date = input('date', r.date, 'Date');
    if (r.missingDate) date.classList.add('needs');
    date.addEventListener('change', () => { r.date = date.value; date.classList.remove('needs'); });

    const cat = document.createElement('select');
    cat.setAttribute('aria-label', 'Category');
    for (const c of CATEGORIES) cat.add(new Option(c.label, c.id));
    cat.value = r.category;
    cat.style.borderLeft = `4px solid ${CAT[r.category].color}`;
    cat.addEventListener('change', () => { r.category = cat.value; cat.style.borderLeft = `4px solid ${CAT[r.category].color}`; });

    fields.append(desc, amount, date, cat);

    const notes = [];
    if (r.duplicate) notes.push(['warn', 'Possible duplicate: you already have an expense with this date and amount']);
    if (!r.amount) notes.push(['warn', 'Amount not found: please type it']);
    if (r.missingDate) notes.push(['info', 'Date not found: set to today']);
    if (r.lowConfidence && r.amount) notes.push(['info', 'Low confidence: please double-check']);
    for (const [kind, text] of notes) {
      const n = document.createElement('div');
      n.className = `scan-note ${kind}`;
      n.textContent = text;
      fields.append(n);
    }

    wrap.append(check, fields);
    return wrap;

    function input(type, value, label) {
      const el = document.createElement('input');
      el.type = type;
      el.value = value || '';
      el.setAttribute('aria-label', label);
      return el;
    }
  }

  function updateCount() {
    const n = rows.filter((r) => r.selected && r.amount && r.description.trim() && r.date).length;
    $('scanSave').textContent = n ? `Add ${n} expense${n === 1 ? '' : 's'}` : 'Add expenses';
    $('scanSave').disabled = n === 0;
  }

  function save() {
    const chosen = rows.filter((r) => r.selected && r.amount && r.description.trim() && window.ExpenseLib.isValidDate(r.date));
    // Learn from corrections: next time this merchant gets the category the user picked.
    for (const r of rows) {
      if (r.selected && r.category !== r.suggested) hooks.learn(P.merchantKey(r.description), r.category);
    }
    hooks.addExpenses(chosen.map((r) => ({
      description: r.description.trim().slice(0, 80),
      amount: r.amount,
      date: r.date,
      category: r.category,
    })));
    closeDialog();
  }

  // ---------------------------------------------------------------- dialog helpers

  function openDialog() {
    rows = [];
    $('scanRows').replaceChildren();
    $('scanSave').disabled = true;
    if (!$('scanDialog').open) $('scanDialog').showModal();
  }

  function closeDialog() {
    if ($('scanDialog').open) $('scanDialog').close();
  }

  function showBusy(label, progress) {
    $('scanBusy').hidden = false;
    $('scanBusyLabel').textContent = label;
    $('scanProgress').style.width = Math.round((progress || 0) * 100) + '%';
  }

  function hideBusy() {
    $('scanBusy').hidden = true;
  }

  // ---------------------------------------------------------------- setup

  function setup(h) {
    hooks = h;
    $('scanInput').addEventListener('change', (e) => {
      const files = e.target.files;
      if (files && files.length) scanImages([...files]);
      e.target.value = '';
    });
    $('bankCsvInput').addEventListener('change', (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      if (f) importBankCsv(f);
    });
    $('scanCancel').addEventListener('click', closeDialog);
    $('scanSave').addEventListener('click', save);
    $('scanMode').addEventListener('change', (e) => {
      if (lastTexts.length) buildRowsFromText(e.target.value, lastTexts);
    });
    // Let people drop images or CSV files anywhere on the page (desktop).
    document.addEventListener('dragover', (e) => e.preventDefault());
    document.addEventListener('drop', (e) => {
      e.preventDefault();
      const files = [...(e.dataTransfer?.files || [])];
      const csv = files.find((f) => /\.csv$/i.test(f.name) || f.type === 'text/csv');
      if (csv) importBankCsv(csv);
      else if (files.some((f) => f.type.startsWith('image/'))) scanImages(files);
    });
  }

  window.Scanner = { setup, scanImages, importBankCsv };
})();
