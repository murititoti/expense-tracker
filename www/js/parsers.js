/**
 * Turns raw text into expenses:
 *   - parseReceipt:        OCR text of a shop receipt  -> one expense
 *   - parseBankScreenshot: OCR text of a banking app screenshot -> many expenses
 *   - parseBankCsv:        a bank statement export (CSV) -> many expenses
 *   - categorize:          guesses a category from a merchant / description
 *
 * Pure functions, no DOM, no network: works in the browser (window.ExpenseParsers) and in Node (tests).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ExpenseParsers = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ------------------------------------------------------------ text helpers

  /** lower-case, strip Romanian diacritics (ă â î ș ț), collapse whitespace */
  function normalize(s) {
    return String(s || '')
      .normalize('NFD').replace(/\p{M}/gu, '') // drop combining accent marks
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function titleCase(s) {
    return s.replace(/\S+/g, (w) => (w.length <= 3 && /^[a-z&.]+$/.test(w) && /&|\./.test(w))
      ? w.toUpperCase()
      : w[0].toUpperCase() + w.slice(1));
  }

  // ------------------------------------------------------------ categorization

  /** Keyword rules, checked in order. Matching is on whole words, case/diacritics-insensitive. */
  const RULES = [
    ['food', ['lidl', 'kaufland', 'carrefour', 'mega image', 'auchan', 'penny', 'profi', 'cora', 'selgros', 'metro',
      'la doi pasi', 'annabella', 'supeco', 'freshful', 'glovo', 'tazz', 'bolt food', 'foodpanda', 'mcdonald', "mcdonald's",
      'kfc', 'starbucks', '5 to go', 'salad box', 'restaurant', 'pizza', 'pizzeria', 'cafe', 'coffee', 'bistro',
      'bakery', 'brutaria', 'patiserie', 'spartan', 'subway', 'burger', 'shaorma', 'trattoria', 'grocery', 'supermarket',
      'market', 'alimentara', 'simigeria', 'luca']],
    ['transport', ['omv', 'petrom', 'mol', 'rompetrol', 'lukoil', 'socar', 'gazprom', 'uber', 'bolt', 'stb', 'metrorex',
      'cfr', 'tarom', 'wizz', 'wizz air', 'ryanair', 'parking', 'parcare', '24pay', 'benzina', 'motorina', 'carburant',
      'taxi', 'rovinieta', 'autogara', 'flixbus', 'blablacar', 'free now']],
    ['housing', ['enel', 'e.on', 'eon', 'engie', 'electrica', 'digi', 'rcs', 'rds', 'orange', 'vodafone', 'telekom',
      'apa nova', 'aquabis', 'chirie', 'rent', 'intretinere', 'hidroelectrica', 'ppc', 'termoenergetica',
      'asociatia de proprietari', 'utilitati', 'internet']],
    ['health', ['catena', 'dr. max', 'dr.max', 'dr max', 'help net', 'sensiblu', 'farmacia', 'farmacie', 'pharma',
      'regina maria', 'medlife', 'sanador', 'synevo', 'world class', '18gym', 'stay fit', 'gym', 'fitness', 'clinica',
      'dentist', 'stomatologie', 'pharmacy']],
    ['entertainment', ['netflix', 'spotify', 'hbo', 'hbo max', 'disney', 'disney+', 'youtube', 'steam', 'playstation',
      'xbox', 'cinema city', 'happy cinema', 'cinema', 'iabilet', 'eventim', 'ticketmaster', 'bilete', 'prime video',
      'twitch', 'nintendo', 'epic games', 'bowling', 'concert']],
    ['shopping', ['emag', 'altex', 'flanco', 'dedeman', 'ikea', 'leroy merlin', 'hornbach', 'jysk', 'zara', 'h&m',
      'reserved', 'decathlon', 'pepco', 'sinsay', 'temu', 'shein', 'aliexpress', 'amazon', 'about you', 'fashion days',
      'dm', 'dm drogerie', 'douglas', 'sephora', 'notino', 'action', 'jumbo', 'answear', 'mall', 'kik', 'tedi']],
    ['education', ['udemy', 'coursera', 'carturesti', 'libraria', 'librarie', 'humanitas', 'elefant', 'skillshare',
      'edx', 'pluralsight', 'universitatea', 'scoala', 'curs', 'course']],
  ];

  const COMPILED = RULES.map(([cat, words]) => [
    cat,
    words.map((w) => ({ word: w, re: new RegExp(`(^|[^a-z0-9])${escapeRe(w)}($|[^a-z0-9])`) })),
  ]);

  /** A stable key for a merchant ("LIDL DISCOUNT SRL 1234" -> "lidl discount"), used to remember corrections. */
  function merchantKey(description) {
    return normalize(description)
      .replace(/\b(s\.?c\.?|s\.?r\.?l\.?|s\.?a\.?|srl|sa|romania|ro|bucuresti|cluj|iasi|timisoara)\b/g, ' ')
      .replace(/[^a-z& ]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .split(' ')
      .filter((w) => w.length > 1)
      .slice(0, 2)
      .join(' ');
  }

  /**
   * Guess a category id.
   * @param {string} text
   * @param {Object<string,string>} [learned] merchantKey -> category, from the user's past corrections
   */
  function categorize(text, learned) {
    const key = merchantKey(text);
    if (learned && key && learned[key]) return learned[key];
    const t = normalize(text);
    for (const [cat, words] of COMPILED) {
      if (words.some(({ re }) => re.test(t))) return cat;
    }
    return 'other';
  }

  /** Known merchant name found in the text, nicely formatted (e.g. "Kaufland"), or null. */
  function findKnownMerchant(text) {
    const t = normalize(text);
    let best = null;
    for (const [, words] of COMPILED) {
      for (const { word, re } of words) {
        const m = re.exec(t);
        // Prefer the earliest match (merchant name is usually at the top), then the longest.
        if (m && (!best || m.index < best.index || (m.index === best.index && word.length > best.word.length))) {
          best = { word, index: m.index };
        }
      }
    }
    // Generic words ("restaurant", "farmacie") aren't merchant names.
    const GENERIC = new Set(['restaurant', 'pizza', 'cafe', 'coffee', 'bistro', 'bakery', 'market', 'supermarket',
      'farmacia', 'farmacie', 'pharmacy', 'cinema', 'parking', 'parcare', 'taxi', 'benzina', 'motorina', 'carburant',
      'chirie', 'rent', 'internet', 'gym', 'fitness', 'mall', 'curs', 'course', 'bilete', 'concert', 'utilitati']);
    if (!best || GENERIC.has(best.word)) return null;
    return PRETTY[best.word] || titleCase(best.word);
  }

  /** Brand spellings that Title Case would get wrong. */
  const PRETTY = {
    omv: 'OMV', mol: 'MOL', kfc: 'KFC', emag: 'eMAG', 'h&m': 'H&M', dm: 'dm', 'dm drogerie': 'dm drogerie',
    stb: 'STB', cfr: 'CFR', ikea: 'IKEA', tarom: 'TAROM', hbo: 'HBO', 'hbo max': 'HBO Max', rcs: 'RCS', rds: 'RDS',
    ppc: 'PPC', 'e.on': 'E.ON', eon: 'E.ON', '24pay': '24pay', mcdonald: "McDonald's", "mcdonald's": "McDonald's",
    'dr max': 'Dr. Max', 'dr.max': 'Dr. Max', 'dr. max': 'Dr. Max', '18gym': '18GYM', 'disney+': 'Disney+',
    youtube: 'YouTube', playstation: 'PlayStation', iabilet: 'iaBilet', '5 to go': '5 to go',
  };

  /**
   * Make a raw bank description readable:
   *   "Plata POS KAUFLAND 1042 BUCURESTI RO" -> "Kaufland"
   *   "CARD PAYMENT TO LA BUNICA SRL"        -> "La Bunica Srl"
   */
  function cleanDescription(raw) {
    const original = String(raw || '').replace(/\s+/g, ' ').trim();
    let s = original
      .replace(/^(plata|cumparare|tranzactie|tranzactia|card payment|payment|purchase)(\s+(la|cu|to|at))?(\s+(pos|card|online|ecommerce))?\s*[:-]?\s*/i, '')
      .replace(/^(pos|card)\s+/i, '')
      .replace(/\b(nr\.?|ref\.?)\s*\S+/gi, '')
      .replace(/\s+\d{3,}.*$/, '') // trailing terminal / card numbers and whatever follows
      .trim();
    if (!s) s = original;
    // Raw bank text is ALL CAPS: use the brand name if we know it, otherwise Title Case it.
    // Text that's already readable ("OMV Petrom", "Netflix.com") is left as is.
    if (s === s.toUpperCase() && /[A-Z]{3}/.test(s)) {
      return findKnownMerchant(s) || titleCase(s.toLowerCase());
    }
    return s;
  }

  // ------------------------------------------------------------ amounts

  /**
   * Parse a money amount in any common format into signed integer cents.
   * "45,67" "45.67" "1.234,56" "1,234.56" "1 234,56" "-45,67 lei" "RON 12.00" "−3,50"
   */
  function parseAmount(str) {
    let s = String(str || '').replace(/\s+/g, '').replace(/(lei|ron|eur|usd|gbp|€|\$|£)/gi, '');
    let sign = 1;
    if (/^[-−–]/.test(s)) { sign = -1; s = s.slice(1); } else if (s[0] === '+') s = s.slice(1);
    if (/^[-−–]/.test(s)) { sign = -1; s = s.slice(1); } // "-RON 5" -> after stripping currency
    if (!/^\d[\d.,]*$/.test(s)) return NaN;

    const lastSep = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
    const decimals = lastSep === -1 ? 0 : s.length - lastSep - 1;
    let intPart, frac;
    if (lastSep !== -1 && decimals > 0 && decimals <= 2) {
      intPart = s.slice(0, lastSep).replace(/[.,]/g, '');
      frac = s.slice(lastSep + 1).padEnd(2, '0');
    } else {
      intPart = s.replace(/[.,]/g, ''); // "1.234" -> thousands separator
      frac = '00';
    }
    if (!intPart) intPart = '0';
    return sign * (Number(intPart) * 100 + Number(frac));
  }

  /**
   * Money-looking numbers with exactly two decimals, e.g. "45,67", "1.234,56", "-12.00".
   * Not preceded/followed by more digits or separators, so dates like 05.12.2026 don't match.
   */
  const AMOUNT_RE = /(?<![\d.,])[-−–+]?\s?(?:\d{1,3}(?:[.\s]\d{3})+|\d+)\s?[.,]\s?\d{2}(?![\d]|[.,]\d)/g;

  function findAmounts(line) {
    return [...String(line).matchAll(AMOUNT_RE)].map((m) => ({
      text: m[0],
      index: m.index,
      cents: parseAmount(m[0]),
    })).filter((a) => Number.isFinite(a.cents));
  }

  // ------------------------------------------------------------ dates

  const MONTHS = {
    ian: 1, jan: 1, feb: 2, mar: 3, apr: 4, mai: 5, may: 5, iun: 6, jun: 6,
    iul: 7, jul: 7, aug: 8, sep: 9, oct: 10, noi: 11, nov: 11, dec: 12,
  };
  const MONTH_RE = '(ian|jan|feb|mar|apr|mai|may|iun|jun|iul|jul|aug|sep|oct|noi|nov|dec)[a-z]*\\.?';
  const pad = (n) => String(n).padStart(2, '0');

  function makeDate(y, m, d) {
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
    if (y < 2000 || y > 2100) return null;
    return `${y}-${pad(m)}-${pad(d)}`;
  }

  const toISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  /** Find a date in text. Supports 05.12.2026, 5/12/26, 2026-12-05, "5 decembrie 2026", "Dec 5", "azi", "ieri". */
  function parseDate(text, ref = new Date()) {
    const t = normalize(text);
    let m;
    if ((m = /(?<!\d)(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?!\d)/.exec(t))) return makeDate(+m[1], +m[2], +m[3]);
    if ((m = /(?<!\d)(\d{1,2})[-./](\d{1,2})[-./](\d{4}|\d{2})(?![\d])/.exec(t))) {
      let y = +m[3];
      if (y < 100) y += 2000;
      return makeDate(y, +m[2], +m[1]);
    }
    const withYear = (y, mo, d) => {
      if (y) return makeDate(y, mo, d);
      // No year given: assume the most recent such date that's not in the future.
      const thisYear = makeDate(ref.getFullYear(), mo, d);
      return thisYear && thisYear > toISO(ref) ? makeDate(ref.getFullYear() - 1, mo, d) : thisYear;
    };
    if ((m = new RegExp(`(?<![\\d])(\\d{1,2})\\s*${MONTH_RE}(?:,?\\s*(\\d{4}))?(?![a-z])`).exec(t))) {
      return withYear(m[3] ? +m[3] : null, MONTHS[m[2]], +m[1]);
    }
    if ((m = new RegExp(`(?<![a-z])${MONTH_RE}\\s+(\\d{1,2})(?!\\d)(?:,?\\s*(\\d{4}))?`).exec(t))) {
      return withYear(m[3] ? +m[3] : null, MONTHS[m[1]], +m[2]);
    }
    if (/(^|[^a-z])(azi|astazi|today)([^a-z]|$)/.test(t)) return toISO(ref);
    // OCR often reads the capital I of "Ieri" as l or 1.
    if (/(^|[^a-z])([il1|]eri|yesterday)([^a-z]|$)/.test(t)) {
      const d = new Date(ref);
      d.setDate(d.getDate() - 1);
      return toISO(d);
    }
    return null;
  }

  // ------------------------------------------------------------ receipts

  const TOTAL_RE = /(^|[^a-z])(total|suma totala|total de plata|de plata|total lei|amount due|grand total)([^a-z]|$)/;
  const NOT_TOTAL_RE = /(sub ?total|tva|t\.v\.a|vat|rest|discount|reducere|economisit|puncte|card|numerar|cash|baza)/;
  const NOISE_LINE_RE = /(s\.?c\.?\s|cif|cui|c\.i\.f|nr\.? ?reg|j\d+|str\.|strada|bon fiscal|casa|operator|tel|www|@|judet|jud\.|sector|bl\.|loc\.)/;

  /**
   * Parse OCR text from a shop receipt.
   * @returns {{merchant:string, date:string|null, amount:number|null, category:string, confidence:'high'|'low'}}
   */
  function parseReceipt(text, opts = {}) {
    const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const norm = lines.map(normalize);

    // 1) Total: amounts on lines that say TOTAL (but not SUBTOTAL / TOTAL TVA ...), or on the line right after.
    const candidates = [];
    norm.forEach((l, i) => {
      if (!TOTAL_RE.test(l) || NOT_TOTAL_RE.test(l)) return;
      let amounts = findAmounts(lines[i]);
      if (!amounts.length && lines[i + 1]) amounts = findAmounts(lines[i + 1]);
      for (const a of amounts) if (a.cents > 0) candidates.push(a.cents);
    });
    let amount = candidates.length ? Math.max(...candidates) : null;
    let confidence = amount ? 'high' : 'low';
    if (!amount) {
      // Fallback: the largest amount on the receipt.
      const all = lines.flatMap(findAmounts).map((a) => Math.abs(a.cents)).filter((c) => c > 0 && c < 10000000);
      amount = all.length ? Math.max(...all) : null;
    }

    // 2) Merchant: a known brand anywhere, otherwise the first "name-like" line at the top.
    let merchant = findKnownMerchant(lines.slice(0, 8).join('\n')) || findKnownMerchant(text);
    if (!merchant) {
      const nameLine = lines.slice(0, 6).find((l, i) => /[a-z]{3,}/i.test(l)
        && !NOISE_LINE_RE.test(norm[i]) && !findAmounts(l).length && !parseDate(l, opts.ref));
      merchant = nameLine
        ? titleCase(normalize(nameLine).replace(/\b(s\.?r\.?l\.?|s\.?a\.?)\b/g, '').replace(/[^a-z0-9&.' -]/g, '').trim())
        : 'Receipt';
      confidence = 'low';
    }

    // 3) Date
    const date = parseDate(text, opts.ref) || null;
    if (!date) confidence = 'low';

    const category = categorize(merchant, opts.learned) !== 'other'
      ? categorize(merchant, opts.learned)
      : categorize(text, opts.learned);

    return { merchant, date, amount, category, confidence };
  }

  // ------------------------------------------------------------ bank app screenshots

  const SKIP_LINE_RE = /(sold|balance|disponibil|available|total cheltuit|spent this|venituri|income|limita|limit|cashback|economii|savings|dobanda|interest)/;
  const INCOME_RE = /(incasare|primit|received|salariu|salary|top-?up|alimentare cont|refund|rambursare|transfer de la|from )/;

  /**
   * Parse OCR text from a screenshot of a banking app's transaction list.
   * Typical layouts:   "Kaufland        -123,45 lei"   or   "Kaufland" newline "-123,45 RON"
   * with date headers like "Azi", "Ieri", "5 decembrie", "05.12.2026".
   * Only spending is returned (amounts with "+" or income keywords are skipped).
   */
  function parseBankScreenshot(text, opts = {}) {
    const ref = opts.ref || new Date();
    const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const out = [];
    let currentDate = null;
    let pendingDesc = null;

    for (const line of lines) {
      const n = normalize(line);
      const amounts = findAmounts(line);
      const lineDate = parseDate(line, ref);

      if (!amounts.length) {
        if (lineDate && n.replace(/[^a-z]/g, '').length <= 14) { currentDate = lineDate; pendingDesc = null; continue; }
        if (/[a-z]{3,}/.test(n) && !SKIP_LINE_RE.test(n)) pendingDesc = line;
        continue;
      }
      if (SKIP_LINE_RE.test(n)) { pendingDesc = null; continue; }

      const a = amounts[amounts.length - 1]; // the transaction amount is usually right-most
      let before = line.slice(0, a.index);
      // Sign written before the currency: "-RON 45.20", "+ € 10,00"
      let sign = (a.text.match(/^[-−–+]/) || [''])[0];
      const signed = /([-−–+])\s*(?:lei|ron|eur|usd|gbp|€|\$|£)\s*$/i.exec(before);
      if (signed) { sign = sign || signed[1]; before = before.slice(0, signed.index); }
      let desc = (before + ' ' + line.slice(a.index + a.text.length))
        .replace(/(lei|ron|eur|usd|€|\$)/gi, '')
        .replace(/\b\d{1,2}:\d{2}\b/g, '') // times
        .replace(/\s+/g, ' ')
        .trim();
      if (!/[a-z]{3,}/i.test(desc) && pendingDesc) desc = pendingDesc;
      pendingDesc = null;

      const isIncome = sign === '+' || INCOME_RE.test(normalize(desc));
      if (isIncome || a.cents === 0 || !/[a-z]{2,}/i.test(desc)) continue;

      desc = desc.replace(/^[-–•·*|]+\s*/, '');
      out.push({
        description: cleanDescription(desc),
        amount: Math.abs(a.cents),
        date: lineDate || currentDate,
        category: categorize(desc, opts.learned),
      });
    }
    return out;
  }

  // ------------------------------------------------------------ bank statement CSV

  function parseDelimited(text, delim) {
    const rows = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
        } else field += c;
      } else if (c === '"') quoted = true;
      else if (c === delim) { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += c;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter((r) => r.some((f) => f.trim() !== ''));
  }

  const HEADERS = {
    date: ['completed date', 'data tranzactiei', 'data tranzactie', 'data operatiunii', 'data operatiei',
      'data inregistrarii', 'data procesarii', 'transaction date', 'booking date', 'started date', 'data', 'date'],
    desc: ['description', 'descriere', 'detalii tranzactie', 'detalii', 'beneficiar', 'merchant', 'comerciant',
      'explicatii', 'details', 'payee', 'narrative', 'name', 'denumire'],
    amount: ['amount', 'suma', 'valoare', 'suma tranzactiei', 'sum'],
    debit: ['debit', 'suma debit', 'iesiri', 'plati'],
    credit: ['credit', 'suma credit', 'intrari', 'incasari'],
    state: ['state', 'stare', 'status'],
  };

  function findCol(header, names) {
    for (const name of names) {
      const i = header.indexOf(name);
      if (i !== -1) return i;
    }
    for (const name of names) {
      const i = header.findIndex((h) => h.startsWith(name + ' ') || h.endsWith(' ' + name));
      if (i !== -1) return i;
    }
    return -1;
  }

  /**
   * Parse a bank statement exported as CSV (Revolut, ING, BT, BCR, Raiffeisen and most others).
   * Columns are detected by name; ; , and tab delimiters are supported. Only spending is returned.
   * @returns {{transactions: object[], skipped: number}}
   */
  function parseBankCsv(text, opts = {}) {
    let clean = String(text || '');
    if (clean.charCodeAt(0) === 0xFEFF) clean = clean.slice(1); // byte-order mark from Excel
    const firstLines = clean.split(/\r?\n/).slice(0, 40).join('\n');
    const counts = { ';': 0, ',': 0, '\t': 0 };
    for (const c of firstLines) if (c in counts) counts[c]++;
    const delim = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
    const rows = parseDelimited(clean, delim);

    // Banks often put account info above the table: find the real header row.
    let hIdx = -1, cols;
    for (let i = 0; i < Math.min(rows.length, 40); i++) {
      const header = rows[i].map(normalize);
      const c = {
        date: findCol(header, HEADERS.date),
        desc: findCol(header, HEADERS.desc),
        amount: findCol(header, HEADERS.amount),
        debit: findCol(header, HEADERS.debit),
        credit: findCol(header, HEADERS.credit),
        state: findCol(header, HEADERS.state),
      };
      if (c.date !== -1 && (c.amount !== -1 || c.debit !== -1)) { hIdx = i; cols = c; break; }
    }
    if (hIdx === -1) {
      throw new Error('Could not find the date and amount columns in this file. Is it a bank statement exported as CSV?');
    }

    const data = rows.slice(hIdx + 1);
    // If amounts are never negative, the bank doesn't use signs: treat every row as spending.
    const anyNegative = cols.amount !== -1 && data.some((r) => parseAmount(r[cols.amount]) < 0);

    const transactions = [];
    let skipped = 0;
    for (const r of data) {
      const state = cols.state !== -1 ? normalize(r[cols.state]) : '';
      if (/(reverted|declined|failed|anulat|respins)/.test(state)) { skipped++; continue; }

      let cents = NaN;
      if (cols.debit !== -1 && r[cols.debit] && r[cols.debit].trim()) {
        cents = Math.abs(parseAmount(r[cols.debit]));
      } else if (cols.amount !== -1) {
        const v = parseAmount(r[cols.amount]);
        if (Number.isFinite(v)) cents = anyNegative ? (v < 0 ? -v : NaN) : Math.abs(v);
      }
      const date = parseDate(r[cols.date] || '', opts.ref);
      const description = (cols.desc !== -1 ? r[cols.desc] : '').replace(/\s+/g, ' ').trim();

      if (!Number.isFinite(cents) || cents <= 0 || !date) { skipped++; continue; }
      transactions.push({
        description: description ? cleanDescription(description) : 'Bank transaction',
        amount: cents,
        date,
        category: categorize(description, opts.learned),
      });
    }
    return { transactions, skipped };
  }

  // ------------------------------------------------------------ duplicates

  /** True if an expense with the same date and amount already exists. */
  function isLikelyDuplicate(tx, existing) {
    return existing.some((e) => e.date === tx.date && e.amount === tx.amount);
  }

  return {
    normalize, merchantKey, categorize, findKnownMerchant, cleanDescription,
    parseAmount, findAmounts, parseDate,
    parseReceipt, parseBankScreenshot, parseBankCsv, isLikelyDuplicate,
    RULES,
  };
});
