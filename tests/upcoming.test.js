// "Kommt noch": Vorgemerktes und selbst Eingetragenes - nur erfundene Betraege.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readStatement } from '../src/import/csv.js';
import { addPending, openPending, outlook, removePending, setPendingFromImport } from '../src/upcoming.js';
import { confirmSuggestion } from '../src/recurring.js';

function data(imported = []) {
  return { version: 1, months: {}, log: [], subscriptions: [], goals: [], imported, learned: {}, payeeLabels: {} };
}

const HEAD = '"Auftragskonto";"Buchungstag";"Valutadatum";"Buchungstext";"Verwendungszweck";"Beguenstigter/Zahlungspflichtiger";"Betrag";"Waehrung";"Info"';
const row = (date, text, payee, amount, info) => `"DE00";"${date}";"${date}";"LASTSCHRIFT";"${text}";"${payee}";"${amount}";"EUR";"${info}"`;

test('Sparkasse: vorgemerkte Umsaetze zaehlen nicht, landen aber getrennt', () => {
  const csv = [HEAD,
    row('30.11.26', 'Beitrag', 'Muster Versicherung', '-50,00', 'Umsatz vorgemerkt'),
    row('29.11.26', 'Einkauf', 'Laden', '-12,34', 'Umsatz gebucht'),
  ].join('\n');
  const r = readStatement(csv, 'test.csv');
  assert.equal(r.transactions.length, 1);
  assert.equal(r.pending.length, 1);
  assert.equal(r.pending[0].amount, -5000);
  assert.equal(r.skipped, 0);
});

test('Einlesen ersetzt alte Vorgemerkte derselben Bank, Eigenes bleibt', () => {
  const d = data();
  addPending(d, { name: 'Überweisung Partner', amount: 20000 });
  setPendingFromImport(d, 'Sparkasse', [{ date: '2026-11-28', amount: -1000, payee: 'Alt' }]);
  setPendingFromImport(d, 'Sparkasse', [{ date: '2026-11-30', amount: -5000, payee: 'Muster Versicherung' }]);
  const names = openPending(d).map((p) => p.name).sort();
  assert.deepEqual(names, ['Muster Versicherung', 'Überweisung Partner']);
});

test('Gebucht eingelesen: Vorgemerktes verschwindet von selbst', () => {
  const d = data(['Sparkasse|2026-12-02|-5000|muster versicherung']);
  setPendingFromImport(d, 'Sparkasse', [{ date: '2026-11-30', amount: -5000, payee: 'Muster Versicherung' }]);
  assert.equal(openPending(d).length, 0);
  // Anderer Betrag ist eine andere Buchung
  setPendingFromImport(d, 'Sparkasse', [{ date: '2026-11-30', amount: -5100, payee: 'Muster Versicherung' }]);
  assert.equal(openPending(d).length, 1);
});

test('Loeschen und "kommt rein"', () => {
  const d = data();
  const a = addPending(d, { name: 'Rechnung', amount: 4108 });
  addPending(d, { name: 'Erstattung', amount: -5400 });
  removePending(d, a.id);
  const o = outlook(d, { today: '2026-11-30', balance: -100000 });
  assert.equal(o.total, -5400);
  assert.equal(o.after, -94600);
});

test('Prognose: Kontostand minus Vorgemerktes und feste Abbuchungen, ohne Doppelte', () => {
  const d = data([
    'Sparkasse|2026-08-26|-5000|muster versicherung',
    'Sparkasse|2026-09-26|-5000|muster versicherung',
    'Sparkasse|2026-10-26|-5000|muster versicherung',
    'Sparkasse|2026-08-10|-1000|streamingdienst',
    'Sparkasse|2026-09-10|-1000|streamingdienst',
    'Sparkasse|2026-10-10|-1000|streamingdienst',
  ]);
  confirmSuggestion(d, { key: 'Sparkasse|muster versicherung', name: 'Versicherung', amount: 5000, interval: 'monthly', last: '2026-10-26' });
  confirmSuggestion(d, { key: 'Sparkasse|streamingdienst', name: 'Streaming', amount: 1000, interval: 'monthly', last: '2026-10-10' });
  // Versicherung ist fuer November schon vorgemerkt -> nicht doppelt
  setPendingFromImport(d, 'Sparkasse', [{ date: '2026-11-26', amount: -5000, payee: 'Muster Versicherung' }]);
  addPending(d, { name: 'Überweisung Partner', amount: 20000 });
  // Vor dem 20.: nur bis Monatsende
  const early = outlook(d, { today: '2026-11-05', balance: -270000 });
  assert.equal(early.key, '2026-11');
  assert.equal(early.fixed.map((r) => r.name).join(), 'Streaming');
  assert.equal(early.total, 5000 + 20000 + 1000);
  assert.equal(early.after, -270000 - 26000);
  // Ab dem 20.: bis Ende naechsten Monats, jede Faelligkeit einzeln
  const late = outlook(d, { today: '2026-11-20', balance: -270000 });
  assert.equal(late.key, '2026-12');
  assert.deepEqual(late.fixed.map((r) => `${r.name} ${r.next}`), [
    'Streaming 2026-11-10', 'Streaming 2026-12-10', 'Versicherung 2026-12-26',
  ]);
  assert.equal(late.total, 5000 + 20000 + 1000 + 1000 + 5000);
});

test('Selbst Eingetragenes mit Datum nach dem Zeitraum zaehlt noch nicht', () => {
  const d = data();
  addPending(d, { name: 'Später', amount: 1000, date: '2027-02-01' });
  addPending(d, { name: 'Bald', amount: 2000, date: '2026-12-15' });
  assert.equal(outlook(d, { today: '2026-11-30' }).total, 2000);
});
