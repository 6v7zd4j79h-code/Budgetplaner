// Monatsblick - nur erfundene Namen und Betraege.
import test from 'node:test';
import assert from 'node:assert/strict';
import { allMovements, monthView, movementName, setMovements, syncStatements, tickFromStatement } from '../src/movements.js';
import { addPending, moneyLeft, openPending, outlook, setPendingFromImport } from '../src/upcoming.js';

const data = () => ({ version: 1, months: {}, log: [], subscriptions: [], goals: [], imported: [], learned: {} });
const t = (date, amount, payee, purpose = '', source = 'Sparkasse') => ({ date, amount, payee, purpose, kind: '', source });
const line = (name, budget) => ({ id: name, name, budget, actual: null, done: false });
const month = (lines) => ({ startBalance: null, lines: { income: [], bills: [], expenses: [], savings: [], debts: [], ...lines } });

test('PayPal und Klarna zeigen den Haendler', () => {
  assert.equal(movementName(t('2026-12-01', -1, 'PayPal Europe', '10/PP.1.PP/. Musik AB, Ihr Einkauf bei Musik AB')), 'Musik AB (PayPal)');
  assert.equal(movementName(t('2026-12-01', -1, 'PayPal (Europe)', 'x, Ihr Einkauf bei PayPal (Europe) S.a r.l.')), 'PayPal-Rate');
  assert.equal(movementName(t('2026-12-01', -1, 'Klarna Bank AB', 'Purchase at Laden')), 'Laden (Klarna)');
});

test('Zweimal einlesen verdoppelt nichts, gleiche Buchungen am selben Tag bleiben', () => {
  const d = data();
  const list = [t('2026-12-01', -500, 'Kiosk'), t('2026-12-01', -500, 'Kiosk'), t('2026-12-02', -700, 'Kiosk')];
  setMovements(d, 'Sparkasse', list);
  setMovements(d, 'Sparkasse', list);
  setMovements(d, 'Sparkasse', [t('2026-12-01', -500, 'Kiosk')]);
  assert.equal(allMovements(d).length, 3);
});

test('Umbuchung zwischen eigenen Konten zaehlt nicht', () => {
  const d = data();
  setMovements(d, 'Sparkasse', [t('2026-12-01', -10000, 'Ich'), t('2026-12-01', -10000, 'Laden')]);
  setMovements(d, 'Revolut', [t('2026-12-02', 10000, 'Ich', '', 'Revolut')]);
  assert.equal(allMovements(d).length, 1);
});

const history = () => ['2026-09', '2026-10', '2026-11'].flatMap((m) => [
  t(`${m}-05`, -4500, 'Muster Versicherung'), t(`${m}-28`, 200000, 'Firma', 'Gehalt'), t(`${m}-20`, -1500, 'Musik'),
]);

test('Monatsblick: gebucht, reingekommen und erwartet', () => {
  const d = data();
  setMovements(d, 'Sparkasse', [...history(), t('2026-12-05', -4500, 'Muster Versicherung'), t('2026-12-08', -999, 'Laden')]);
  const v = monthView(d, '2026-12', { today: '2026-12-10' });
  assert.deepEqual(v.fixedOut.map((m) => m.name), ['Muster Versicherung']);
  assert.deepEqual(v.otherOut.map((m) => m.name), ['Laden']);
  assert.deepEqual(v.expectedOut.map((m) => m.name), ['Musik']);
  assert.equal(v.sums.expectedIn, 200000);
  // Naechster Monat: alles wieder erwartet. Vergangener: nichts.
  assert.equal(monthView(d, '2027-01', { today: '2026-12-10' }).sums.expectedOut, 6000);
  assert.equal(monthView(d, '2026-11', { today: '2026-12-10' }).sums.expectedOut, 0);
});

test('Selbst Eingetragenes ersetzt die Erwartung und erledigt sich mit der Buchung', () => {
  const d = data();
  setMovements(d, 'Sparkasse', history());
  addPending(d, { name: 'Versicherung', amount: 4500, date: '2026-12-06' });
  const v = monthView(d, '2026-12', { today: '2026-12-01', pending: openPending(d) });
  assert.deepEqual(v.expectedOut.map((m) => m.name), ['Versicherung', 'Musik']);
  assert.equal(outlook(d, { today: '2026-12-01' }).total, 4500 + 1500 - 200000);
  setMovements(d, 'Sparkasse', [t('2026-12-05', -4500, 'Muster Versicherung')]);
  assert.equal(openPending(d).length, 0);
});

test('Von der Bank vorgemerkt und selbst eingetragen steht nur einmal da', () => {
  const d = data();
  addPending(d, { name: 'Strom', amount: 17900, date: '2026-12-31' });
  setPendingFromImport(d, 'Sparkasse', [{ date: '2026-12-30', amount: -17900, payee: 'Energie' }]);
  assert.deepEqual(openPending(d).map((p) => p.name), ['Energie']);
});

test('Budget-Posten haken sich selbst ab, Eigenes und Unklares bleibt', () => {
  const d = data();
  d.months['2026-12'] = month({
    income: [line('Gehalt alt', 190000)],
    bills: [line('Auto', 44300), line('Strom', 9000), line('Verein', 1000), { ...line('Handy', 1700), done: true }],
  });
  const list = [t('2026-12-28', 200000, 'Firma', 'GEHALT 12'), t('2026-12-12', -44300, 'Leasing'),
    t('2026-12-13', -1000, 'Kiosk'), t('2026-12-14', -1000, 'Laden'), t('2026-12-15', -1700, 'Mobil')];
  assert.deepEqual(tickFromStatement(d, '2026-12', list).sort(), ['Auto', 'Gehalt alt']);
  assert.equal(d.months['2026-12'].lines.income[0].actual, 200000);
  assert.equal(d.months['2026-12'].lines.bills[3].actual, null);
  assert.equal(d.imported.length, 2);
  assert.deepEqual(tickFromStatement(d, '2026-12', list), []);
});

test('PayPal-Export zaehlt nicht mit, das Geld steht schon auf dem Bankkonto', () => {
  const d = data();
  const r = syncStatements(d, [{ bank: 'PayPal', account: false, transactions: [t('2026-12-01', -100, 'X', '', 'PayPal')] }]);
  assert.equal(r.key, null);
  assert.equal(d.movements, undefined);
});

test('Was habe ich noch: Monatsende, tiefster Tag und Dispo-Grenze', () => {
  const d = data();
  addPending(d, { name: 'A', amount: 10000, date: '2026-12-31' });
  addPending(d, { name: 'B', amount: 50000, date: '2027-01-10' });
  addPending(d, { name: 'Gehalt', amount: -200000, date: '2027-01-29' });
  const m = moneyLeft(d, [{ name: 'Giro', balance: -300000, overdraft: 350000 }, { name: 'Klarna', balance: -9900 }], { today: '2026-12-30' });
  assert.equal(m.balance, -300000);
  assert.equal(m.endOfMonth, -310000);
  assert.equal(m.room, 40000);
  assert.deepEqual(m.low, { amount: -360000, date: '2027-01-10' });
  assert.equal(m.over, '2027-01-10');
  assert.equal(moneyLeft(d, [{ name: 'Klarna', balance: -1 }]), null);
});

test('Gehalt und Rate am selben Tag ergeben keinen falschen Tiefststand', () => {
  const d = data();
  addPending(d, { name: 'Rate', amount: 100000, date: '2027-01-29' });
  addPending(d, { name: 'Gehalt', amount: -200000, date: '2027-01-29' });
  const m = moneyLeft(d, [{ name: 'Giro', balance: -10000, overdraft: 50000 }], { today: '2026-12-30' });
  assert.deepEqual(m.low, { amount: -10000, date: '2026-12-30' });
  assert.equal(m.over, null);
});
