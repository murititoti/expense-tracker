/**
 * Pure, DOM-free logic for the Expense Tracker.
 * Works in the browser (window.ExpenseLib) and in Node (require) so it can be unit-tested.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ExpenseLib = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CATEGORIES = [
    { id: 'food',          label: 'Food & Groceries', color: '#4f6bff' },
    { id: 'housing',       label: 'Housing & Bills',  color: '#f59f00' },
    { id: 'transport',     label: 'Transport',        color: '#12b5a5' },
    { id: 'entertainment', label: 'Entertainment',    color: '#e64980' },
    { id: 'shopping',      label: 'Shopping',         color: '#9775fa' },
    { id: 'health',        label: 'Health',           color: '#37b24d' },
    { id: 'education',     label: 'Education',        color: '#fd7e14' },
    { id: 'other',         label: 'Other',            color: '#868e96' },
  ];
  const CAT = Object.fromEntries(CATEGORIES.map(c => [c.id, c]));

  // ------------------------------------------------------------ dates

  const pad = (n) => String(n).padStart(2, '0');

  /** Date -> "YYYY-MM" */
  function toMonthKey(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  }

  /** Date -> "YYYY-MM-DD" (local time) */
  function toDateISO(d) {
    return `${toMonthKey(d)}-${pad(d.getDate())}`;
  }

  function shiftMonth(key, delta) {
    const [y, m] = key.split('-').map(Number);
    return toMonthKey(new Date(y, m - 1 + delta, 1));
  }

  function daysInMonth(key) {
    const [y, m] = key.split('-').map(Number);
    return new Date(y, m, 0).getDate();
  }

  function isValidDate(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }

  // ------------------------------------------------------------ money

  /**
   * Parse a user-entered amount into integer cents.
   * Accepts "12", "12.5", "12,50", " 1234.99 ". Returns NaN for anything else.
   * Works on the digits directly (no float multiplication), so "1.005" -> 101, not 100.
   */
  function toCents(value) {
    const s = String(value ?? '').trim().replace(',', '.');
    const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
    if (!m) return NaN;
    const frac = (m[2] || '').padEnd(3, '0');
    const roundUp = Number(frac[2]) >= 5 ? 1 : 0; // round half up on the 3rd decimal
    return Number(m[1]) * 100 + Number(frac.slice(0, 2)) + roundUp;
  }

  // ------------------------------------------------------------ expenses

  function isValidExpense(e) {
    return !!e && typeof e.id === 'string'
      && typeof e.description === 'string' && e.description.trim() !== ''
      && Number.isInteger(e.amount) && e.amount > 0
      && isValidDate(e.date)
      && CAT[e.category] !== undefined;
  }

  const sum = (list) => list.reduce((acc, e) => acc + e.amount, 0);
  const inMonth = (expenses, key) => expenses.filter(e => e.date.startsWith(key + '-'));

  /** Totals per category, largest first, only categories with spending. */
  function totalsByCategory(list) {
    const totals = {};
    for (const e of list) totals[e.category] = (totals[e.category] || 0) + e.amount;
    return CATEGORIES
      .filter(c => totals[c.id])
      .map(c => ({ ...c, value: totals[c.id] }))
      .sort((a, b) => b.value - a.value);
  }

  /**
   * Budget health for one category.
   * level: "ok" (< 80%), "warn" (80–100%), "over" (> 100%)
   */
  function budgetStatus(spent, budget) {
    if (!budget || budget <= 0) return null;
    const ratio = spent / budget;
    return {
      spent,
      budget,
      remaining: budget - spent,
      pct: Math.round(ratio * 100),
      level: ratio > 1 ? 'over' : ratio >= 0.8 ? 'warn' : 'ok',
    };
  }

  // ------------------------------------------------------------ CSV

  /** Files saved by Excel start with an invisible byte-order mark (U+FEFF). */
  const stripBom = (s) => (s.charCodeAt(0) === 0xFEFF ? s.slice(1) : s);

  /**
   * Spreadsheet apps run cells that start with = + - @ as formulas ("CSV injection").
   * Exported text cells get a leading apostrophe so they're always shown as plain text.
   */
  const FORMULA_RE = /^[=+\-@\t\r]/;
  const defuseFormula = (s) => (FORMULA_RE.test(s) ? `'${s}` : s);
  const restoreFormula = (s) => (/^'[=+\-@\t\r]/.test(s) ? s.slice(1) : s);

  function toCsv(expenses) {
    const esc = (v) => {
      const s = String(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = ['date,description,category,amount'];
    for (const e of [...expenses].sort((a, b) => a.date.localeCompare(b.date))) {
      lines.push([e.date, defuseFormula(e.description), e.category, (e.amount / 100).toFixed(2)].map(esc).join(','));
    }
    return lines.join('\n');
  }

  /** Minimal RFC 4180 parser: handles quoted fields, escaped quotes and CRLF. */
  function parseCsv(text) {
    const rows = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
        } else field += c;
      } else if (c === '"') quoted = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += c;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter(r => r.some(f => f.trim() !== ''));
  }

  /**
   * Turn CSV text into validated expenses.
   * Category may be an id ("food") or a label ("Food & Groceries"); unknown -> "other".
   * @returns {{ expenses: object[], skipped: number }}
   */
  function parseExpensesCsv(text, makeId) {
    const rows = parseCsv(stripBom(String(text)));
    if (rows.length < 2) throw new Error('The file has no data rows.');

    const header = rows[0].map(h => h.trim().toLowerCase());
    const iDate = header.indexOf('date');
    const iDesc = header.indexOf('description');
    const iCat = header.indexOf('category');
    const iAmt = header.indexOf('amount');
    if ([iDate, iDesc, iAmt].includes(-1)) {
      throw new Error('Expected columns: date, description, category, amount.');
    }

    const byLabel = Object.fromEntries(CATEGORIES.map(c => [c.label.toLowerCase(), c.id]));
    const expenses = [];
    let skipped = 0;
    for (const r of rows.slice(1)) {
      const rawCat = iCat === -1 ? '' : (r[iCat] || '').trim().toLowerCase();
      const e = {
        id: makeId(),
        date: (r[iDate] || '').trim(),
        description: restoreFormula((r[iDesc] || '').trim()),
        category: CAT[rawCat] ? rawCat : (byLabel[rawCat] || 'other'),
        amount: toCents(r[iAmt]),
      };
      if (isValidExpense(e)) expenses.push(e); else skipped++;
    }
    return { expenses, skipped };
  }

  return {
    CATEGORIES, CAT,
    pad, toMonthKey, toDateISO, shiftMonth, daysInMonth, isValidDate,
    toCents, isValidExpense, sum, inMonth, totalsByCategory, budgetStatus,
    toCsv, parseCsv, parseExpensesCsv,
  };
});
