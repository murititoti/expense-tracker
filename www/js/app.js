/**
 * Expense Tracker – UI layer.
 * Pure logic (calculations, CSV, validation) lives in lib.js; this file handles state, DOM and events.
 *
 * Data model (persisted in localStorage):
 *   {
 *     currency: 'RON',
 *     budgets:  { food: 150000, ... },   // monthly limit per category, in cents
 *     learned:  { 'lidl': 'food', ... }, // merchant -> category, learned from the user's corrections
 *     expenses: [{ id, description, amount, category, date }]
 *   }
 *   - amounts are integer cents to avoid floating-point rounding errors
 *   - date is an ISO string "YYYY-MM-DD"
 */
(function () {
  'use strict';

  const {
    CATEGORIES, CAT, pad, toMonthKey, toDateISO, shiftMonth, daysInMonth,
    toCents, isValidExpense, sum, inMonth, totalsByCategory, budgetStatus,
    toCsv, parseExpensesCsv,
  } = window.ExpenseLib;

  const STORAGE_KEY = 'expense-tracker:v1';
  const $ = (id) => document.getElementById(id);

  // ---------------------------------------------------------------- state

  let state = loadState();
  let currentMonth = toMonthKey(new Date());
  let editingId = null;

  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (raw && Array.isArray(raw.expenses)) {
        const budgets = {};
        for (const [k, v] of Object.entries(raw.budgets || {})) {
          if (CAT[k] && Number.isInteger(v) && v > 0) budgets[k] = v;
        }
        const learned = {};
        for (const [k, v] of Object.entries(raw.learned || {})) {
          if (typeof k === 'string' && CAT[v]) learned[k] = v;
        }
        return {
          currency: raw.currency || 'RON',
          budgets,
          learned,
          isDemo: raw.isDemo === true,
          expenses: raw.expenses.filter(isValidExpense),
        };
      }
    } catch (_) { /* corrupted storage -> start fresh */ }
    return emptyState();
  }

  function emptyState() {
    return { currency: 'RON', budgets: {}, learned: {}, isDemo: false, expenses: [] };
  }

  // In the native app, data is also kept in the OS key-value store (SharedPreferences on Android,
  // UserDefaults on iOS). The WebView's localStorage alone can be cleared by iOS when storage runs low.
  const isNative = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const NativePrefs = isNative ? window.Capacitor.Plugins.Preferences : null;

  function saveState() {
    const json = JSON.stringify(state);
    try {
      localStorage.setItem(STORAGE_KEY, json);
    } catch (_) {
      if (!NativePrefs) toast('Could not save: storage is full or disabled');
    }
    if (NativePrefs) NativePrefs.set({ key: STORAGE_KEY, value: json }).catch(() => toast('Could not save to the device'));
  }

  /** On app start: if the WebView storage was wiped, restore the data from the native store. */
  async function restoreFromNative() {
    if (!NativePrefs || localStorage.getItem(STORAGE_KEY)) return;
    try {
      const { value } = await NativePrefs.get({ key: STORAGE_KEY });
      if (!value) return;
      localStorage.setItem(STORAGE_KEY, value);
      state = loadState();
      render();
    } catch (_) { /* nothing to restore */ }
  }

  // ---------------------------------------------------------------- formatting

  const todayISO = () => toDateISO(new Date());
  const expensesIn = (key) => inMonth(state.expenses, key);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  function monthName(key, opts) {
    const [y, m] = key.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleString('en-US', opts);
  }

  function money(cents) {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: state.currency }).format(cents / 100);
  }

  function moneyRound(cents) {
    return new Intl.NumberFormat('en-US', {
      style: 'currency', currency: state.currency, maximumFractionDigits: 0, minimumFractionDigits: 0,
    }).format(Math.round(cents / 100));
  }

  function moneyShort(cents) {
    const v = cents / 100;
    if (v >= 1000) return (v / 1000).toFixed(v >= 10000 ? 0 : 1) + 'k';
    return Math.round(v).toString();
  }

  function formatDate(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { day: 'numeric', month: 'short' });
  }

  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'style') Object.assign(node.style, v);
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (k in node) node[k] = v;
      else node.setAttribute(k, v);
    }
    node.append(...children.filter(c => c !== null && c !== undefined));
    return node;
  }

  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
  }

  // ---------------------------------------------------------------- rendering

  function render() {
    $('monthPicker').value = currentMonth;
    $('currency').value = state.currency;
    $('demoBanner').hidden = !state.isDemo;
    renderStats();
    renderBudgets();
    renderCharts();
    renderTable();
  }

  function renderStats() {
    const list = expensesIn(currentMonth);
    const total = sum(list);
    const prevTotal = sum(expensesIn(shiftMonth(currentMonth, -1)));

    $('statTotal').textContent = money(total);
    const delta = $('statDelta');
    delta.className = 'stat-sub';
    if (prevTotal > 0) {
      const pct = Math.round(((total - prevTotal) / prevTotal) * 100);
      delta.textContent = `${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct)}% vs last month`;
      delta.classList.add(pct > 0 ? 'up' : 'down');
    } else {
      delta.textContent = 'No data for last month';
    }

    $('statCount').textContent = list.length;
    const largest = list.reduce((a, e) => (!a || e.amount > a.amount ? e : a), null);
    $('statLargest').textContent = largest ? `Largest: ${money(largest.amount)}` : '';

    // Average over elapsed days for the current month, full month otherwise.
    const isCurrent = currentMonth === toMonthKey(new Date());
    const days = isCurrent ? new Date().getDate() : daysInMonth(currentMonth);
    $('statAvg').textContent = money(Math.round(total / days));
    $('statDays').textContent = `over ${days} day${days === 1 ? '' : 's'}`;

    const top = totalsByCategory(list)[0];
    $('statTop').textContent = top ? top.label : '–';
    $('statTopShare').textContent = top ? `${Math.round((top.value / total) * 100)}% of spending` : '';
  }

  function renderBudgets() {
    const container = $('budgetList');
    container.replaceChildren();
    const spentBy = Object.fromEntries(totalsByCategory(expensesIn(currentMonth)).map(c => [c.id, c.value]));
    const budgeted = CATEGORIES.filter(c => state.budgets[c.id]);

    if (!budgeted.length) {
      container.append(h('p', { className: 'muted small' },
        'Set a monthly limit per category and see how close you are to it.'));
      $('budgetSummary').textContent = '';
      return;
    }

    let totalBudget = 0, totalSpent = 0;
    for (const c of budgeted) {
      const st = budgetStatus(spentBy[c.id] || 0, state.budgets[c.id]);
      totalBudget += st.budget;
      totalSpent += st.spent;
      const note = st.level === 'over'
        ? `${moneyRound(-st.remaining)} over`
        : `${moneyRound(st.remaining)} left`;
      container.append(
        h('div', { className: `budget ${st.level}`, title: `${money(st.spent)} of ${money(st.budget)}` },
          h('div', { className: 'budget-head' },
            h('span', { className: 'budget-name' }, h('span', { className: 'dot', style: { background: c.color } }), c.label),
            h('span', { className: 'budget-nums' }, `${st.pct}%`),
          ),
          h('div', {
            className: 'meter', role: 'progressbar',
            'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.min(st.pct, 100),
            'aria-label': `${c.label} budget used`,
          }, h('span', { style: { width: Math.min(st.pct, 100) + '%' } })),
          h('div', { className: 'budget-foot' }, h('span', {}, `${moneyRound(st.spent)} of ${moneyRound(st.budget)}`), h('span', {}, note)),
        ),
      );
    }
    const overall = budgetStatus(totalSpent, totalBudget);
    $('budgetSummary').textContent = `${moneyRound(totalSpent)} of ${moneyRound(totalBudget)} total (${overall.pct}%)`;
    $('budgetSummary').className = `budget-summary ${overall.level}`;
  }

  function renderCharts() {
    const list = expensesIn(currentMonth);
    const cats = totalsByCategory(list);
    const total = sum(list);

    Charts.donut(
      $('donut'),
      cats.map(c => ({ label: c.label, value: c.value, color: c.color, display: money(c.value) })),
      total ? moneyShort(total) : '0',
      state.currency,
    );

    const legend = $('legend');
    legend.replaceChildren();
    if (!cats.length) legend.append(h('li', { className: 'val' }, 'Nothing spent this month.'));
    for (const c of cats) {
      legend.append(h('li', { title: money(c.value) },
        h('span', { className: 'swatch', style: { background: c.color } }),
        h('span', { className: 'name' }, c.label),
        h('span', { className: 'val' }, `${Math.round((c.value / total) * 100)}%`),
      ));
    }

    const months = [];
    for (let i = 5; i >= 0; i--) {
      const key = shiftMonth(currentMonth, -i);
      const v = sum(expensesIn(key));
      months.push({ key, label: monthName(key, { month: 'short' }), value: v, display: money(v), short: moneyShort(v) });
    }
    Charts.bars($('bars'), months, currentMonth, (key) => { currentMonth = key; resetForm(); render(); });
  }

  function renderTable() {
    const q = $('search').value.trim().toLowerCase();
    const cat = $('filterCategory').value;
    const rows = expensesIn(currentMonth)
      .filter(e => !cat || e.category === cat)
      .filter(e => !q || e.description.toLowerCase().includes(q))
      .sort((a, b) => b.date.localeCompare(a.date) || b.amount - a.amount);

    const tbody = $('tbody');
    tbody.replaceChildren();
    for (const e of rows) {
      const c = CAT[e.category];
      tbody.append(h('tr', {},
        h('td', { className: 'date' }, formatDate(e.date)),
        h('td', {}, e.description),
        h('td', {}, h('span', { className: 'pill' }, h('span', { className: 'dot', style: { background: c.color } }), c.label)),
        h('td', { className: 'num' }, money(e.amount)),
        h('td', {}, h('div', { className: 'row-actions' },
          h('button', { type: 'button', textContent: 'Edit', 'aria-label': `Edit ${e.description}`, onclick: () => startEdit(e.id) }),
          h('button', { type: 'button', className: 'del', textContent: 'Delete', 'aria-label': `Delete ${e.description}`, onclick: () => removeExpense(e.id) }),
        )),
      ));
    }
    $('empty').hidden = rows.length > 0;
    $('empty').textContent = expensesIn(currentMonth).length
      ? 'No transactions match your filters.'
      : 'No expenses here yet. Add one, or load the demo data below.';
  }

  // ---------------------------------------------------------------- form / CRUD

  function readForm() {
    const description = $('description').value.trim();
    const amount = toCents($('amount').value);
    const date = $('date').value;
    const category = $('category').value;

    if (!description) return { error: 'Please enter a description.' };
    if (!Number.isFinite(amount) || amount <= 0) return { error: 'Amount must be a number greater than 0.' };
    if (amount > 100000000) return { error: 'Amount looks too large.' };
    if (!ExpenseLib.isValidDate(date)) return { error: 'Please pick a valid date.' };
    if (!CAT[category]) return { error: 'Please pick a category.' };
    return { value: { description, amount, date, category } };
  }

  function resetForm() {
    editingId = null;
    $('expenseForm').reset();
    $('date').value = currentMonth === toMonthKey(new Date()) ? todayISO() : `${currentMonth}-01`;
    $('category').value = 'food';
    $('formTitle').textContent = 'Add expense';
    $('submitBtn').textContent = 'Add expense';
    $('cancelEdit').hidden = true;
    $('formError').textContent = '';
    document.querySelector('.form-card').classList.remove('editing');
  }

  /** Warn when a change pushes a category over (or close to) its budget. */
  function budgetWarning(category, month) {
    const st = budgetStatus(sum(expensesIn(month).filter(e => e.category === category)), state.budgets[category]);
    if (!st) return null;
    if (st.level === 'over') return `${CAT[category].label} is over budget by ${money(-st.remaining)}`;
    if (st.level === 'warn') return `${CAT[category].label} budget is ${st.pct}% used`;
    return null;
  }

  function onSubmit(ev) {
    ev.preventDefault();
    const { value, error } = readForm();
    if (error) { $('formError').textContent = error; return; }

    let msg;
    if (editingId) {
      const idx = state.expenses.findIndex(e => e.id === editingId);
      if (idx !== -1) state.expenses[idx] = { ...state.expenses[idx], ...value };
      msg = 'Expense updated';
    } else {
      state.expenses.push({ id: uid(), ...value });
      msg = 'Expense added';
    }
    saveState();
    currentMonth = value.date.slice(0, 7); // jump to the month of the saved expense
    toast(budgetWarning(value.category, currentMonth) || msg);
    resetForm();
    render();
    $('description').focus();
  }

  function startEdit(id) {
    const e = state.expenses.find(x => x.id === id);
    if (!e) return;
    editingId = id;
    $('description').value = e.description;
    $('amount').value = (e.amount / 100).toFixed(2);
    $('date').value = e.date;
    $('category').value = e.category;
    $('formTitle').textContent = 'Edit expense';
    $('submitBtn').textContent = 'Save changes';
    $('cancelEdit').hidden = false;
    $('formError').textContent = '';
    document.querySelector('.form-card').classList.add('editing');
    document.querySelector('.form-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    $('description').focus({ preventScroll: true });
  }

  /** Delete with an "Undo" option instead of a blocking confirm dialog. */
  let lastDeleted = null;
  function removeExpense(id) {
    const idx = state.expenses.findIndex(x => x.id === id);
    if (idx === -1) return;
    lastDeleted = { expense: state.expenses[idx], index: idx };
    state.expenses.splice(idx, 1);
    if (editingId === id) resetForm();
    saveState();
    render();
    showUndo(`Deleted "${lastDeleted.expense.description}"`);
  }

  function showUndo(msg) {
    const t = $('toast');
    t.replaceChildren(msg + ' ', h('button', {
      type: 'button', className: 'toast-action', textContent: 'Undo',
      onclick: () => {
        if (!lastDeleted) return;
        state.expenses.splice(lastDeleted.index, 0, lastDeleted.expense);
        lastDeleted = null;
        saveState();
        render();
        toast('Restored');
      },
    }));
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 5000);
  }

  // ---------------------------------------------------------------- budgets dialog

  function openBudgets() {
    const fields = $('budgetFields');
    fields.replaceChildren();
    for (const c of CATEGORIES) {
      const v = state.budgets[c.id];
      fields.append(h('label', { className: 'budget-field' },
        h('span', {}, h('span', { className: 'dot', style: { background: c.color } }), c.label),
        h('input', {
          type: 'number', min: '0', step: '1', inputMode: 'decimal', name: c.id,
          placeholder: 'No limit', value: v ? String(v / 100) : '',
        }),
      ));
    }
    $('budgetCurrency').textContent = state.currency;
    $('budgetError').textContent = '';
    $('budgetDialog').showModal();
  }

  function saveBudgets(ev) {
    ev.preventDefault();
    const next = {};
    for (const input of $('budgetFields').querySelectorAll('input')) {
      const raw = input.value.trim();
      if (!raw) continue;
      const cents = toCents(raw);
      if (!Number.isFinite(cents)) {
        $('budgetError').textContent = `"${raw}" is not a valid amount for ${CAT[input.name].label}.`;
        input.focus();
        return;
      }
      if (cents > 0) next[input.name] = cents;
    }
    state.budgets = next;
    saveState();
    $('budgetDialog').close();
    render();
    toast('Budgets saved');
  }

  // ---------------------------------------------------------------- import / export

  function download(filename, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = h('a', { href: url, download: filename });
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  /**
   * Browser: download the file. Native app: WebViews can't download, so write the file to the
   * app's cache and open the system share sheet (save to Files / Drive, email it, ...).
   */
  async function exportBackup() {
    if (!state.expenses.length) return toast('Nothing to export yet');
    const name = `expenses-${todayISO()}.csv`;
    const csv = toCsv(state.expenses);
    if (!isNative) return download(name, csv, 'text/csv;charset=utf-8');
    try {
      const { Filesystem, Share } = window.Capacitor.Plugins;
      const { uri } = await Filesystem.writeFile({ path: name, data: csv, directory: 'CACHE', encoding: 'utf8' });
      await Share.share({ title: 'Expense Tracker backup', url: uri, dialogTitle: 'Save your backup' });
    } catch (err) {
      if (!/cancel/i.test(String(err && err.message))) toast('Could not export the backup');
    }
  }

  // ---------------------------------------------------------------- demo data

  function demoData() {
    // Deterministic pseudo-random generator so the demo always looks the same.
    let seed = 42;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const pick = (arr) => arr[Math.floor(rand() * arr.length)];

    const templates = {
      food: [['Weekly groceries', 180, 420], ['Lunch with colleagues', 35, 90], ['Bakery', 12, 30], ['Pizza night', 60, 140]],
      housing: [['Electricity bill', 120, 260], ['Internet', 55, 55], ['Gas bill', 80, 310]],
      transport: [['Monthly transit pass', 80, 80], ['Fuel', 180, 320], ['Taxi', 20, 55]],
      entertainment: [['Cinema tickets', 45, 90], ['Streaming subscription', 45, 45], ['Concert', 120, 250]],
      shopping: [['New sneakers', 250, 480], ['Books', 40, 120], ['Household supplies', 50, 150]],
      health: [['Pharmacy', 25, 110], ['Gym membership', 150, 150], ['Dentist', 200, 450]],
      education: [['Online course', 60, 200], ['Programming book', 50, 90]],
      other: [['Gift for a friend', 80, 200], ['Haircut', 50, 80]],
    };
    const perMonth = { food: 9, housing: 2, transport: 4, entertainment: 3, shopping: 2, health: 2, education: 1, other: 1 };

    const out = [];
    const now = new Date();
    for (let m = 5; m >= 0; m--) {
      const key = shiftMonth(toMonthKey(now), -m);
      const maxDay = m === 0 ? now.getDate() : daysInMonth(key);
      out.push({ id: uid(), description: 'Rent', amount: 180000, category: 'housing', date: `${key}-01` });
      for (const [cat, count] of Object.entries(perMonth)) {
        const n = Math.max(1, Math.round(count * (0.7 + rand() * 0.6)));
        for (let i = 0; i < n; i++) {
          const [desc, lo, hi] = pick(templates[cat]);
          const amount = Math.round((lo + rand() * (hi - lo)) * 100);
          const day = 1 + Math.floor(rand() * maxDay);
          out.push({ id: uid(), description: desc, amount, category: cat, date: `${key}-${pad(day)}` });
        }
      }
    }
    return out;
  }

  const DEMO_BUDGETS = { food: 200000, housing: 250000, transport: 50000, entertainment: 40000, shopping: 50000 };

  // ---------------------------------------------------------------- wiring

  function goToMonth(key) {
    currentMonth = key;
    resetForm();
    render();
  }

  function init() {
    for (const c of CATEGORIES) $('category').add(new Option(c.label, c.id));
    $('filterCategory').add(new Option('All categories', ''));
    for (const c of CATEGORIES) $('filterCategory').add(new Option(c.label, c.id));

    $('expenseForm').addEventListener('submit', onSubmit);
    $('cancelEdit').addEventListener('click', resetForm);

    $('prevMonth').addEventListener('click', () => goToMonth(shiftMonth(currentMonth, -1)));
    $('nextMonth').addEventListener('click', () => goToMonth(shiftMonth(currentMonth, 1)));
    $('monthPicker').addEventListener('change', (e) => { if (e.target.value) goToMonth(e.target.value); });

    $('currency').addEventListener('change', (e) => { state.currency = e.target.value; saveState(); render(); });
    $('search').addEventListener('input', renderTable);
    $('filterCategory').addEventListener('change', renderTable);

    $('editBudgets').addEventListener('click', openBudgets);
    $('budgetForm').addEventListener('submit', saveBudgets);
    $('budgetCancel').addEventListener('click', () => $('budgetDialog').close());

    $('exportCsv').addEventListener('click', exportBackup);

    $('importCsv').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      if (file.size > 5 * 1024 * 1024) return toast('This file is too large (max 5 MB)');
      try {
        const { expenses, skipped } = parseExpensesCsv(await file.text(), uid);
        state.expenses.push(...expenses);
        saveState();
        render();
        const n = expenses.length;
        toast(`Imported ${n} expense${n === 1 ? '' : 's'}${skipped ? `, skipped ${skipped} invalid` : ''}`);
      } catch (err) {
        // Not one of our backups? It's probably a bank statement: hand it to the bank importer.
        if (/Expected columns/.test(err.message)) window.Scanner.importBankCsv(file);
        else toast(`Import failed: ${err.message}`);
      }
    });

    $('loadDemo').addEventListener('click', () => {
      if (state.expenses.length && !state.isDemo && !confirm('Replace your current data with demo data?')) return;
      loadDemo();
      toast('Demo data loaded');
    });

    // "Start over": erase everything (expenses, budgets, learned categories, settings).
    $('startOver').addEventListener('click', () => {
      const msg = state.isDemo
        ? 'Remove the demo data and start with an empty tracker?'
        : 'Erase ALL your expenses, budgets and learned categories?\n\nTip: use "Export backup" first if you might want them back.';
      if (!confirm(msg)) return;
      startOver();
      toast('Fresh start: everything was erased');
    });
    $('demoBannerClear').addEventListener('click', () => { startOver(); toast('Demo data removed. Add your first expense!'); });

    // Keyboard shortcuts: "n" focuses the form, ← / → change month.
    document.addEventListener('keydown', (e) => {
      if (e.target.closest('input, select, textarea, dialog') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'n') { e.preventDefault(); $('description').focus(); }
      if (e.key === 'ArrowLeft') goToMonth(shiftMonth(currentMonth, -1));
      if (e.key === 'ArrowRight') goToMonth(shiftMonth(currentMonth, 1));
    });

    // Keep tabs in sync if the app is open in several windows.
    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEY) { state = loadState(); render(); }
    });

    // Receipt / bank scanning (scanner.js). It never saves directly: it calls addExpenses after the review screen.
    window.Scanner.setup({
      getState: () => state,
      toast,
      learn(key, category) {
        if (key && CAT[category]) { state.learned[key] = category; saveState(); }
      },
      addExpenses(list) {
        if (!list.length) return;
        for (const e of list) state.expenses.push({ id: uid(), ...e });
        saveState();
        const months = [...new Set(list.map((e) => e.date.slice(0, 7)))].sort();
        currentMonth = months[months.length - 1];
        resetForm();
        render();
        const warning = [...new Set(list.map((e) => e.category))]
          .map((c) => budgetWarning(c, currentMonth)).find(Boolean);
        toast(warning || `Added ${list.length} expense${list.length === 1 ? '' : 's'}`);
      },
    });

    // Offline support for the web version. Not needed inside the native app (files are already local).
    if (!isNative && 'serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('sw.js').catch(() => { /* offline mode is optional */ });
    }

    // Android back button: close an open screen first instead of leaving the app.
    if (isNative && window.Capacitor.Plugins.App) {
      window.Capacitor.Plugins.App.addListener('backButton', () => {
        const open = document.querySelector('dialog[open]');
        if (open) open.close();
        else if (editingId) resetForm();
        else window.Capacitor.Plugins.App.exitApp();
      });
    }

    // "?demo" in the URL fills an empty tracker with sample data (handy for screenshots and quick tries).
    if (new URLSearchParams(location.search).has('demo') && !state.expenses.length) {
      state.expenses = demoData();
      state.budgets = { ...DEMO_BUDGETS };
      state.isDemo = true;
      saveState();
    }

    resetForm();
    render();
    restoreFromNative();
  }

  function loadDemo() {
    state.expenses = demoData();
    state.budgets = { ...DEMO_BUDGETS };
    state.isDemo = true;
    currentMonth = toMonthKey(new Date());
    saveState();
    resetForm();
    render();
  }

  function startOver() {
    state = emptyState();
    lastDeleted = null;
    currentMonth = toMonthKey(new Date());
    $('search').value = '';
    $('filterCategory').value = '';
    saveState();
    resetForm();
    render();
  }

  init();
})();
