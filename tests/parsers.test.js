// Tests for receipt / bank parsing. Run with: npm test
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const p = require('../www/js/parsers.js');

const REF = new Date(2026, 11, 7); // 7 Dec 2026, so relative dates are stable

describe('parseAmount', () => {
  test('handles Romanian and English formats', () => {
    assert.equal(p.parseAmount('45,67'), 4567);
    assert.equal(p.parseAmount('45.67'), 4567);
    assert.equal(p.parseAmount('1.234,56'), 123456);
    assert.equal(p.parseAmount('1,234.56'), 123456);
    assert.equal(p.parseAmount('1 234,56 lei'), 123456);
    assert.equal(p.parseAmount('RON 12.00'), 1200);
    assert.equal(p.parseAmount('1.234'), 123400);
  });

  test('keeps the sign', () => {
    assert.equal(p.parseAmount('-45,67'), -4567);
    assert.equal(p.parseAmount('−3,50 lei'), -350);
    assert.equal(p.parseAmount('-RON 5.00'), -500);
    assert.equal(p.parseAmount('+100,00'), 10000);
  });

  test('rejects text', () => {
    assert.ok(Number.isNaN(p.parseAmount('abc')));
    assert.ok(Number.isNaN(p.parseAmount('')));
  });

  test('findAmounts ignores dates and times', () => {
    assert.deepEqual(p.findAmounts('DATA 05.12.2026 ORA 14:32 TOTAL 45,67').map((a) => a.cents), [4567]);
  });
});

describe('parseDate', () => {
  test('numeric formats', () => {
    assert.equal(p.parseDate('Data: 05.12.2026', REF), '2026-12-05');
    assert.equal(p.parseDate('05/12/26 14:32', REF), '2026-12-05');
    assert.equal(p.parseDate('2026-11-30', REF), '2026-11-30');
  });

  test('month names in Romanian and English', () => {
    assert.equal(p.parseDate('5 decembrie 2026', REF), '2026-12-05');
    assert.equal(p.parseDate('3 noiembrie', REF), '2026-11-03');
    assert.equal(p.parseDate('Dec 5, 2026', REF), '2026-12-05');
  });

  test('no year -> most recent date not in the future', () => {
    assert.equal(p.parseDate('20 decembrie', REF), '2025-12-20');
  });

  test('relative words', () => {
    assert.equal(p.parseDate('Azi', REF), '2026-12-07');
    assert.equal(p.parseDate('Ieri', REF), '2026-12-06');
    assert.equal(p.parseDate('Yesterday', REF), '2026-12-06');
  });

  test('tolerates OCR misreading "Ieri" as "leri"', () => {
    assert.equal(p.parseDate('leri', REF), '2026-12-06');
  });

  test('invalid dates return null', () => {
    assert.equal(p.parseDate('31.02.2026', REF), null);
    assert.equal(p.parseDate('no date here', REF), null);
  });
});

describe('categorize', () => {
  test('known merchants', () => {
    assert.equal(p.categorize('KAUFLAND ROMANIA SCS'), 'food');
    assert.equal(p.categorize('OMV PETROM 1234'), 'transport');
    assert.equal(p.categorize('Netflix.com'), 'entertainment');
    assert.equal(p.categorize('Farmacia Catena'), 'health');
    assert.equal(p.categorize('eMAG.ro'), 'shopping');
    assert.equal(p.categorize('Cărturești Verona'), 'education');
    assert.equal(p.categorize('Enel Energie Muntenia'), 'housing');
  });

  test('matches whole words only', () => {
    assert.equal(p.categorize('Metrorex'), 'transport');   // not "metro" (food)
    assert.equal(p.categorize('Omega services'), 'other'); // not "mega"
  });

  test('unknown -> other', () => assert.equal(p.categorize('XYZ Consulting'), 'other'));

  test('learned corrections win over the rules', () => {
    const learned = { [p.merchantKey('LIDL DISCOUNT SRL')]: 'shopping' };
    assert.equal(p.categorize('Lidl Discount SRL 0042', learned), 'shopping');
  });
});

describe('cleanDescription', () => {
  test('turns raw bank text into a merchant name', () => {
    assert.equal(p.cleanDescription('Plata POS KAUFLAND 1042 BUCURESTI RO'), 'Kaufland');
    assert.equal(p.cleanDescription('PLATA LA POS OMV PETROM 5521'), 'OMV');
    assert.equal(p.cleanDescription('CUMPARARE POS EMAG.RO'), 'eMAG');
    assert.equal(p.cleanDescription('Plata POS OMV PETROM'), 'OMV');
    assert.equal(p.cleanDescription('Plata POS FARMACIA CATENA'), 'Farmacia Catena');
  });

  test('strips prefixes and numbers from unknown merchants', () => {
    assert.equal(p.cleanDescription('CARD PAYMENT TO LA BUNICA BISTRO 0042'), 'La Bunica Bistro');
  });

  test('leaves already readable text alone', () => {
    assert.equal(p.cleanDescription('Netflix.com'), 'Netflix.com');
    assert.equal(p.cleanDescription('OMV Petrom'), 'OMV Petrom');
  });
});

describe('parseReceipt', () => {
  const kaufland = `
    KAUFLAND ROMANIA SCS
    CIF: RO00000000
    Str. Barbu Vacarescu nr. 120
    BON FISCAL
    LAPTE ZUZU 1.5%        1 x 7,49     7,49 B
    PAINE FELIATA          1 x 4,99     4,99 B
    BANANE                 1,2 kg x 6,99 8,39 B
    SUBTOTAL                           20,87
    TOTAL                              20,87
    CARD                               20,87
    TOTAL TVA B                         1,72
    DATA: 05.12.2026  ORA: 18:42
  `;

  test('reads merchant, total, date and category', () => {
    const r = p.parseReceipt(kaufland, { ref: REF });
    assert.equal(r.merchant, 'Kaufland');
    assert.equal(r.amount, 2087);
    assert.equal(r.date, '2026-12-05');
    assert.equal(r.category, 'food');
    assert.equal(r.confidence, 'high');
  });

  test('total on the next line, unknown shop', () => {
    const r = p.parseReceipt(`
      LA BUNICA BISTRO SRL
      CUI 12345678
      Ciorba de burta    1 x 24,00
      Limonada           2 x 15,00
      TOTAL LEI
      54,00
      12/11/2026
    `, { ref: REF });
    assert.equal(r.amount, 5400);
    assert.equal(r.merchant, 'La Bunica Bistro');
    assert.equal(r.date, '2026-11-12');
    assert.equal(r.category, 'food'); // "bistro"
  });

  test('falls back to the largest amount when there is no TOTAL line', () => {
    const r = p.parseReceipt('Farmacia Catena\nNurofen 19,90\nVitamina C 32,50', { ref: REF });
    assert.equal(r.amount, 3250);
    assert.equal(r.confidence, 'low');
    assert.equal(r.category, 'health');
  });
});

describe('parseBankScreenshot', () => {
  test('Romanian banking app layout with date headers', () => {
    const text = `
      Sold disponibil 4.321,09 lei
      Azi
      Kaufland            -123,45 lei
      Bolt                 -18,90 lei
      Ieri
      Salariu           +6.500,00 lei
      Netflix.com
      -59,99 lei
      3 decembrie
      OMV Petrom          -250,00 lei
    `;
    const tx = p.parseBankScreenshot(text, { ref: REF });
    assert.deepEqual(tx.map((t) => [t.description, t.amount, t.date, t.category]), [
      ['Kaufland', 12345, '2026-12-07', 'food'],
      ['Bolt', 1890, '2026-12-07', 'transport'],
      ['Netflix.com', 5999, '2026-12-06', 'entertainment'],
      ['OMV Petrom', 25000, '2026-12-03', 'transport'],
    ]);
  });

  test('Revolut-style layout with times', () => {
    const tx = p.parseBankScreenshot('Lidl 14:32 -RON 45.20\nTop-Up by *1234 +RON 500.00', { ref: REF });
    assert.equal(tx.length, 1);
    assert.equal(tx[0].description, 'Lidl');
    assert.equal(tx[0].amount, 4520);
  });
});

describe('parseBankCsv', () => {
  test('Revolut export', () => {
    const csv = [
      'Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance',
      'CARD_PAYMENT,Current,2026-12-01 10:00:00,2026-12-02 09:00:00,Lidl,-45.20,0.00,RON,COMPLETED,954.80',
      'TOPUP,Current,2026-12-01 09:00:00,2026-12-01 09:00:00,Top-Up by *1234,500.00,0.00,RON,COMPLETED,1000.00',
      'CARD_PAYMENT,Current,2026-12-03 10:00:00,,Spotify,-24.99,0.00,RON,REVERTED,954.80',
    ].join('\n');
    const { transactions, skipped } = p.parseBankCsv(csv, { ref: REF });
    assert.deepEqual(transactions.map((t) => [t.description, t.amount, t.date, t.category]), [
      ['Lidl', 4520, '2026-12-02', 'food'],
    ]);
    assert.equal(skipped, 2);
  });

  test('Romanian bank export with ; delimiter, debit/credit columns and a preamble', () => {
    const csv = [
      'Extras de cont;;;;',
      'IBAN: RO00 TEST 0000 0000 0000 0000;;;;', // fake
      ';;;;',
      'Data tranzactiei;Descriere;Debit;Credit;Sold',
      '04.12.2026;Plata la POS EMAG.RO;"1.299,99";;"3.000,00"',
      '05.12.2026;Incasare salariu;;"6.500,00";"9.500,00"',
      '06.12.2026;Plata la POS FARMACIA CATENA;"45,50";;"9.454,50"',
    ].join('\n');
    const { transactions } = p.parseBankCsv(csv, { ref: REF });
    assert.deepEqual(transactions.map((t) => [t.amount, t.date, t.category]), [
      [129999, '2026-12-04', 'shopping'],
      [4550, '2026-12-06', 'health'],
    ]);
  });

  test('files without the needed columns are rejected', () => {
    assert.throws(() => p.parseBankCsv('foo,bar\n1,2'), /date and amount columns/);
  });
});

describe('isLikelyDuplicate', () => {
  test('same date and amount', () => {
    const existing = [{ date: '2026-12-01', amount: 4520 }];
    assert.ok(p.isLikelyDuplicate({ date: '2026-12-01', amount: 4520 }, existing));
    assert.ok(!p.isLikelyDuplicate({ date: '2026-12-02', amount: 4520 }, existing));
  });
});
