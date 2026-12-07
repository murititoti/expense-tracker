// Run with: npm test   (uses Node's built-in test runner, no dependencies)
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../www/js/lib.js');

let n = 0;
const makeId = () => `id${++n}`;

describe('toCents', () => {
  test('parses integers and decimals', () => {
    assert.equal(lib.toCents('12'), 1200);
    assert.equal(lib.toCents('12.5'), 1250);
    assert.equal(lib.toCents('0.01'), 1);
    assert.equal(lib.toCents(' 99.99 '), 9999);
  });

  test('accepts a comma as decimal separator', () => {
    assert.equal(lib.toCents('12,50'), 1250);
  });

  test('avoids floating-point rounding errors', () => {
    assert.equal(lib.toCents('0.1') + lib.toCents('0.2'), lib.toCents('0.3'));
    assert.equal(lib.toCents('1.005'), 101);
  });

  test('rejects invalid input', () => {
    for (const bad of ['', 'abc', '-5', '1e3', '12.3.4', null, undefined]) {
      assert.ok(Number.isNaN(lib.toCents(bad)), `expected NaN for ${bad}`);
    }
  });
});

describe('dates', () => {
  test('shiftMonth crosses year boundaries', () => {
    assert.equal(lib.shiftMonth('2026-01', -1), '2025-12');
    assert.equal(lib.shiftMonth('2026-12', 1), '2027-01');
    assert.equal(lib.shiftMonth('2026-06', -6), '2025-12');
  });

  test('daysInMonth handles leap years', () => {
    assert.equal(lib.daysInMonth('2024-02'), 29);
    assert.equal(lib.daysInMonth('2026-02'), 28);
    assert.equal(lib.daysInMonth('2026-12'), 31);
  });

  test('isValidDate rejects impossible dates', () => {
    assert.ok(lib.isValidDate('2026-02-28'));
    assert.ok(!lib.isValidDate('2026-02-30'));
    assert.ok(!lib.isValidDate('2026-13-01'));
    assert.ok(!lib.isValidDate('26-1-1'));
  });
});

describe('aggregation', () => {
  const expenses = [
    { id: 'a', description: 'Groceries', amount: 5000, category: 'food', date: '2026-11-03' },
    { id: 'b', description: 'Rent', amount: 180000, category: 'housing', date: '2026-11-01' },
    { id: 'c', description: 'Lunch', amount: 3000, category: 'food', date: '2026-11-15' },
    { id: 'd', description: 'Bus', amount: 500, category: 'transport', date: '2026-10-30' },
  ];

  test('inMonth filters by month', () => {
    assert.deepEqual(lib.inMonth(expenses, '2026-11').map(e => e.id), ['a', 'b', 'c']);
    assert.deepEqual(lib.inMonth(expenses, '2026-10').map(e => e.id), ['d']);
  });

  test('totalsByCategory groups and sorts largest first', () => {
    const totals = lib.totalsByCategory(lib.inMonth(expenses, '2026-11'));
    assert.deepEqual(totals.map(t => [t.id, t.value]), [['housing', 180000], ['food', 8000]]);
  });

  test('budgetStatus levels', () => {
    assert.equal(lib.budgetStatus(100, 0), null);
    assert.equal(lib.budgetStatus(50, 100).level, 'ok');
    assert.equal(lib.budgetStatus(80, 100).level, 'warn');
    assert.equal(lib.budgetStatus(100, 100).level, 'warn');
    const over = lib.budgetStatus(130, 100);
    assert.equal(over.level, 'over');
    assert.equal(over.remaining, -30);
    assert.equal(over.pct, 130);
  });
});

describe('isValidExpense', () => {
  const ok = { id: 'x', description: 'Coffee', amount: 1200, category: 'food', date: '2026-12-01' };

  test('accepts a well-formed expense', () => assert.ok(lib.isValidExpense(ok)));

  test('rejects bad fields', () => {
    assert.ok(!lib.isValidExpense({ ...ok, description: '  ' }));
    assert.ok(!lib.isValidExpense({ ...ok, amount: 12.5 }));
    assert.ok(!lib.isValidExpense({ ...ok, amount: -100 }));
    assert.ok(!lib.isValidExpense({ ...ok, category: 'crypto' }));
    assert.ok(!lib.isValidExpense({ ...ok, date: '2026-02-31' }));
    assert.ok(!lib.isValidExpense(null));
  });
});

describe('CSV', () => {
  test('parseCsv handles quotes, escaped quotes, commas and CRLF', () => {
    const rows = lib.parseCsv('a,b,c\r\n"x, y","say ""hi""",3\r\n\r\n');
    assert.deepEqual(rows, [['a', 'b', 'c'], ['x, y', 'say "hi"', '3']]);
  });

  test('parseCsv handles newlines inside quoted fields', () => {
    assert.deepEqual(lib.parseCsv('"line1\nline2",2'), [['line1\nline2', '2']]);
  });

  test('export -> import round trip keeps the data', () => {
    const original = [
      { id: '1', description: 'Dinner, "fancy" one', amount: 12345, category: 'food', date: '2026-12-02' },
      { id: '2', description: 'Train', amount: 4500, category: 'transport', date: '2026-12-01' },
    ];
    const { expenses, skipped } = lib.parseExpensesCsv(lib.toCsv(original), makeId);
    assert.equal(skipped, 0);
    const strip = ({ id, ...rest }) => rest;
    assert.deepEqual(expenses.map(strip).sort((a, b) => a.date.localeCompare(b.date)),
      original.map(strip).sort((a, b) => a.date.localeCompare(b.date)));
  });

  test('import maps category labels, defaults unknown ones and skips invalid rows', () => {
    const csv = [
      'Date,Description,Category,Amount',
      '2026-12-01,Pizza,Food & Groceries,40',
      '2026-12-02,Mystery,Unknown thing,10.5',
      '2026-12-03,,food,10',
      '2026-12-04,Bad amount,food,abc',
    ].join('\n');
    const { expenses, skipped } = lib.parseExpensesCsv(String.fromCharCode(0xFEFF) + csv, makeId); // file saved by Excel starts with a BOM
    assert.equal(skipped, 2);
    assert.deepEqual(expenses.map(e => [e.category, e.amount]), [['food', 4000], ['other', 1050]]);
  });

  test('export defuses spreadsheet formulas and import restores the text', () => {
    const evil = [{ id: '1', description: '=HYPERLINK("http://evil.example","click")', amount: 100, category: 'other', date: '2026-12-01' }];
    const csv = lib.toCsv(evil);
    assert.ok(!/,"?=/.test(csv), 'no cell may start with =');
    const { expenses } = lib.parseExpensesCsv(csv, makeId);
    assert.equal(expenses[0].description, evil[0].description);
  });

  test('import rejects files without the required columns', () => {
    assert.throws(() => lib.parseExpensesCsv('foo,bar\n1,2', makeId), /Expected columns/);
    assert.throws(() => lib.parseExpensesCsv('', makeId), /no data rows/);
  });
});
