// Je Konto: Stand, was im Monat noch abgeht oder reinkommt, neuer Stand
// (Mareike, 30.12.2026). Rein rechnerisch, ohne Oberflaeche.

import { activeAccounts } from './accounts.js';
import { addMonths, monthKey, todayISO } from './dates.js';
import { monthView } from './movements.js';
import { openPending } from './upcoming.js';

const SAVINGS = /tagesgeld|sparbuch|sparkonto|topf/i;

// Das Konto, von dem im Zweifel alles abgeht: das Girokonto mit Dispo.
export function mainAccount(accounts) {
  return accounts.find((a) => a.overdraft > 0) || accounts.find((a) => !/klarna|paypal/i.test(a.name)) || accounts[0] || null;
}

// Zu welchem Konto gehoert ein Auszug ("Sparkasse", "Consorsbank" ...)?
export function accountForSource(accounts, source) {
  const word = String(source || '').toLowerCase().replace(/bank$/, '');
  const hits = word ? accounts.filter((a) => a.name.toLowerCase().includes(word)) : [];
  return hits.find((a) => a.overdraft > 0) || hits.find((a) => !SAVINGS.test(a.name)) || mainAccount(accounts);
}

export function accountForItem(accounts, item) {
  return accounts.find((a) => a.id === item.accountId) || accountForSource(accounts, item.source);
}

// Eingetragener Kontostand plus alles, was laut Auszug danach gebucht wurde.
// Sonst fehlte eine Abbuchung, die nach dem Stand kam, in der Rechnung.
export function currentBalance(data, account, accounts = activeAccounts(data)) {
  if (account.balance == null) return { balance: null, date: null };
  let { balance } = account;
  let date = account.balanceDate || null;
  if (!account.balanceDate) return { balance, date };
  for (const [source, rows] of Object.entries(data.movements || {})) {
    if (accountForSource(accounts, source)?.id !== account.id) continue;
    for (const [day, amount] of rows) {
      if (day <= account.balanceDate) continue;
      balance += amount;
      if (day > date) date = day;
    }
  }
  return { balance, date };
}

// Alle Konten fuer den Monat `key`. In einem kommenden Monat beginnt die
// Rechnung mit dem voraussichtlichen Stand am Ende des Monats davor.
export function accountOutlooks(data, key, { today = todayISO() } = {}) {
  const accounts = activeAccounts(data);
  const current = monthKey(today);
  if (key < current) return [];
  const rows = accounts.map((account) => {
    const { balance, date } = currentBalance(data, account, accounts);
    return { account, balance, date, start: balance, items: [], end: balance };
  });
  const pending = openPending(data);
  for (let m = current; m <= key; m = addMonths(m, 1)) {
    const v = monthView(data, m, { today, pending });
    const expected = [...v.expectedOut, ...v.expectedIn].sort((a, b) => (a.date || '0').localeCompare(b.date || '0'));
    for (const r of rows) { r.start = r.end; r.items = []; }
    for (const item of expected) {
      const payer = accountForItem(accounts, item);
      for (const r of rows) {
        if (r.account.id === payer?.id) r.items.push(item);
        // Eine Klarna-Rate geht vom Girokonto ab und macht die Schulden kleiner.
        else if (item.amount > 0 && /klarna/i.test(item.name) && /klarna/i.test(r.account.name)) r.items.push({ ...item, id: null, amount: -item.amount, payoff: true });
      }
    }
    for (const r of rows) if (r.start != null) r.end = r.start - r.items.reduce((s, i) => s + i.amount, 0);
  }
  return rows.map((r) => ({
    ...r,
    openOut: r.items.filter((i) => i.amount > 0).reduce((s, i) => s + i.amount, 0),
    openIn: r.items.filter((i) => i.amount < 0).reduce((s, i) => s - i.amount, 0),
    room: r.end != null && r.account.overdraft > 0 ? r.end + r.account.overdraft : null,
  }));
}
