// Stand, offen und neuer Stand je Konto - nur erfundene Betraege.
import test from 'node:test';
import assert from 'node:assert/strict';
import { accountOutlooks, accountForSource, currentBalance } from '../src/account-outlook.js';
import { setMovements } from '../src/movements.js';
import { addPending } from '../src/upcoming.js';

const acc = (id, name, balance, overdraft = 0) => ({ id, name, balance, overdraft, balanceDate: '2026-12-30', openings: {} });
const data = () => ({ version: 1, months: {}, log: [], subscriptions: [], goals: [], imported: [], learned: {},
  accounts: [acc('k', 'Klarna', -50000), acc('s', 'Sparkasse', -100000, 200000), acc('t', 'Consors Tagesgeld', 100), acc('c', 'Consors Giro', 1000)] });
const today = '2026-12-30';
const get = (rows, id) => rows.find((r) => r.account.id === id);

test('Neuer Stand je Konto, Klarna-Rate senkt auch die Klarna-Schulden', () => {
  const d = data();
  addPending(d, { name: 'Versicherung', amount: 7000, date: '2026-12-31' });
  addPending(d, { name: 'Klarna: Laden', amount: 5000, date: '2026-12-31' });
  addPending(d, { name: 'Gebühr', amount: 300, date: '2026-12-31', accountId: 'c' });
  const rows = accountOutlooks(d, '2026-12', { today });
  assert.equal(get(rows, 's').end, -112000);
  assert.equal(get(rows, 's').room, 88000);
  assert.equal(get(rows, 'k').end, -45000);
  assert.equal(get(rows, 'c').end, 700);
  assert.equal(get(rows, 't').items.length, 0);
});

test('Naechster Monat beginnt mit dem Stand am Ende dieses Monats', () => {
  const d = data();
  addPending(d, { name: 'A', amount: 7000, date: '2026-12-31' });
  addPending(d, { name: 'B', amount: 1000, date: '2027-01-10' });
  const s = get(accountOutlooks(d, '2027-01', { today }), 's');
  assert.deepEqual([s.start, s.openOut, s.end], [-107000, 1000, -108000]);
  assert.deepEqual(accountOutlooks(d, '2026-11', { today }), []);
});

test('Nach dem Stand Gebuchtes zaehlt mit, Auszuege finden ihr Konto', () => {
  const d = data();
  setMovements(d, 'Sparkasse', [['2026-12-30', -999], ['2027-01-04', -20000]].map(([date, amount]) => ({ date, amount, payee: 'X', purpose: '' })));
  assert.deepEqual(currentBalance(d, d.accounts[1]), { balance: -120000, date: '2027-01-04' });
  assert.equal(accountForSource(d.accounts, 'Consorsbank').id, 'c');
  assert.equal(accountForSource([acc('g', 'Gemeinschaftskonto', 0, 100)], 'Sparkasse').id, 'g');
});
