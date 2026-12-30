// "Kommt noch": vorgemerkte Umsaetze aus dem Kontoauszug (Sparkasse:
// Info "Umsatz vorgemerkt") und selbst eingetragene Posten, die sicher noch
// abgehen (Ueberweisung an den Partner, offene Rechnung). Zusammen mit den
// festen Abbuchungen ergibt das "Kontostand heute -> voraussichtlich am
// Monatsende" - wie bei Finanzguru (Mareike, 30.11.2026).
//
// data.pending: [{ id, name, amount (Cent, positiv = geht ab, negativ =
//   kommt rein), date, source?, payee? (normalisiert), manual? }]
// Vorgemerkte aus dem Auszug ersetzen beim naechsten Einlesen derselben Bank
// die alten und verschwinden von selbst, sobald sie gebucht eingelesen sind.
// Selbst eingetragene bleiben, bis sie geloescht werden.

import { intervalMonths, newId } from './budget.js';
import { normalizeName } from './import/classify.js';
import { addMonthsToDate, scheduled } from './recurring.js';
import { monthKey, todayISO } from './dates.js';
import { expectedFromSeries, settledPending } from './movements.js';

const DAY = 24 * 60 * 60 * 1000;
const toTime = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
// Gebucht wird oft ein paar Tage nach dem Vormerken, selten davor.
const BOOKED_BEFORE = 3;
const BOOKED_AFTER = 14;

// Vorgemerkte Umsaetze eines Auszugs uebernehmen. Ersetzt alle frueher
// eingelesenen Vorgemerkten derselben Quelle - die Bank zeigt immer den
// aktuellen Stand, Erledigtes faellt dort weg.
export function setPendingFromImport(data, source, transactions) {
  const kept = (data.pending || []).filter((p) => p.manual || p.source !== source);
  const fresh = transactions.map((t) => ({
    id: newId(),
    source,
    date: t.date,
    amount: -t.amount,
    payee: normalizeName(t.payee),
    // Ohne richtigen Empfaenger (z. B. nur "MO") sagt der Verwendungszweck mehr.
    name: (t.payee && t.payee.length >= 4 ? t.payee : (t.purpose || '').trim() || t.payee) || 'Vorgemerkt',
  }));
  data.pending = [...kept, ...fresh];
  return fresh.length;
}

// Schon gebucht eingelesen? Gleiche Quelle, gleicher Betrag, gleicher
// Empfaenger, Buchungstag kurz vor oder nach dem Vormerken.
function isBooked(p, booked) {
  if (p.manual || !p.source) return false;
  const from = toTime(p.date) - BOOKED_BEFORE * DAY;
  const to = toTime(p.date) + BOOKED_AFTER * DAY;
  return booked.some((b) => b.source === p.source && b.amount === p.amount && b.payee === p.payee
    && toTime(b.date) >= from && toTime(b.date) <= to);
}

function bookedFromImported(data) {
  const out = [];
  for (const fp of data.imported || []) {
    const parts = String(fp).split('|');
    if (parts.length < 4) continue;
    const [source, date, amountText] = parts;
    const amount = -Number(amountText);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(amount)) continue;
    out.push({ source, date, amount, payee: parts.slice(3).join('|') });
  }
  return out;
}

export function openPending(data) {
  const booked = bookedFromImported(data);
  const all = data.pending || [];
  // Laut Kontobewegungen gebucht - auch selbst Eingetragenes erledigt sich so.
  const settled = settledPending(data, all);
  // Selbst eingetragen und jetzt auch von der Bank vorgemerkt: nur einmal zeigen.
  const marked = all.filter((p) => !p.manual);
  const twice = (p) => {
    if (!p.manual || !p.date) return false;
    const i = marked.findIndex((m) => m.amount === p.amount && Math.abs(toTime(m.date) - toTime(p.date)) <= 5 * DAY);
    if (i >= 0) marked.splice(i, 1);
    return i >= 0;
  };
  return all
    .filter((p) => !settled.has(p.id) && !isBooked(p, booked) && !twice(p))
    .sort((a, b) => (a.date || '9').localeCompare(b.date || '9'));
}

export function addPending(data, { name, amount, date, accountId }) {
  data.pending = data.pending || [];
  const item = { id: newId(), manual: true, name, amount, date: date || null };
  if (accountId) item.accountId = accountId;
  data.pending.push(item);
  return item;
}

export function removePending(data, id) {
  data.pending = (data.pending || []).filter((p) => p.id !== id);
}

// Ein Vorgemerkter, der zu einer festen Abbuchung passt (gleicher Empfaenger,
// Betrag bis 25 % anders), ist dieselbe Abbuchung - nicht doppelt zaehlen.
function coveredBy(fixed, pending) {
  return pending.some((p) => p.source && `${p.source}|${p.payee}` === fixed.key
    && Math.abs(p.amount - fixed.amount) <= fixed.amount * 0.25);
}

// Bis wann schauen? Bis Monatsende - ab dem 20. bis Ende des naechsten
// Monats, sonst sieht man am 30. nur noch einen Tag (Mareike, 30.11.2026).
export const LOOK_AHEAD_FROM_DAY = 20;

export function horizonFor(today) {
  const months = Number(today.slice(8, 10)) >= LOOK_AHEAD_FROM_DAY ? 1 : 0;
  const key = monthKey(addMonthsToDate(`${today.slice(0, 7)}-01`, months));
  return { key, end: addMonthsToDate(`${key}-01`, 1) };
}

// Feste Abbuchungen bis zum Ende des Zeitraums, jede Faelligkeit einzeln
// (monatlich bis Ende naechsten Monats = bis zu zweimal). Ueberfaelliges
// (vielleicht noch nicht eingelesen) bleibt drin, gefolgt von den naechsten.
function fixedUntil(data, today, end) {
  const out = [];
  for (const r of scheduled(data)) {
    let next = r.next;
    let guard = 0;
    while (next && next < end && guard < 24) {
      out.push({ ...r, next });
      next = addMonthsToDate(next, intervalMonths(r.interval));
      guard += 1;
    }
  }
  return out.sort((a, b) => a.next.localeCompare(b.next));
}

// Was kommt noch? Feste Abbuchungen + Vorgemerktes + selbst Eingetragenes,
// und - wenn Kontostaende bekannt sind - wo das endet.
export function outlook(data, { today = todayISO(), balance = null } = {}) {
  const { key, end } = horizonFor(today);
  const pending = openPending(data).filter((p) => !p.date || p.date < end);
  const fixed = [];
  const seen = new Set();
  for (const r of fixedUntil(data, today, end)) {
    // Die erste Faelligkeit kann schon vorgemerkt sein - dann nicht doppelt.
    const first = !seen.has(r.id);
    seen.add(r.id);
    if (first && coveredBy(r, pending)) continue;
    fixed.push(r);
  }
  const pendingSum = pending.reduce((s, p) => s + p.amount, 0);
  const fixedSum = fixed.reduce((s, r) => s + r.amount, 0);
  // Regelmaessiges laut Kontobewegungen, das noch niemand eingetragen hat.
  const known = [...pending, ...fixed.map((r) => ({ amount: r.amount, date: r.next }))];
  const auto = expectedFromSeries(data, { today, end, known });
  const autoSum = auto.reduce((s, r) => s + r.amount, 0);
  const total = pendingSum + fixedSum + autoSum;
  return {
    key,
    pending,
    fixed,
    auto,
    autoSum,
    pendingSum,
    fixedSum,
    total,
    balance,
    after: balance == null ? null : balance - total,
  };
}

// "Was habe ich noch?" fuer das Girokonto: Kontostand, Stand am Monatsende,
// der tiefste Tag im Zeitraum und was bis zur Dispo-Grenze bleibt. Der Dispo
// ist nur die Notfall-Zahl, kein eigenes Geld (Mareike, 30.12.2026).
export function moneyLeft(data, accounts, { today = todayISO(), mine = () => true } = {}) {
  const giro = accounts.filter((a) => a.overdraft > 0 && a.balance != null);
  if (!giro.length) return null;
  const balance = giro.reduce((s, a) => s + a.balance, 0);
  const limit = giro.reduce((s, a) => s + a.overdraft, 0);
  const o = outlook(data, { today, balance });
  const items = [...o.pending, ...o.fixed.map((r) => ({ amount: r.amount, date: r.next, source: r.key?.split('|')[0] })), ...o.auto]
    .filter(mine)
    .map((i) => ({ amount: i.amount, date: !i.date || i.date < today ? today : i.date }))
    // Am selben Tag erst das Gehalt, dann die Abgaenge - sonst meldet die App
    // einen Tiefststand, den es nur auf dem Papier gibt.
    .sort((a, b) => a.date.localeCompare(b.date) || a.amount - b.amount);
  const monthEnd = addMonthsToDate(`${today.slice(0, 7)}-01`, 1);
  let running = balance;
  let endOfMonth = balance;
  let low = { amount: balance, date: today };
  let over = balance < -limit ? today : null;
  for (const i of items) {
    running -= i.amount;
    if (i.date < monthEnd) endOfMonth = running;
    if (running < low.amount) low = { amount: running, date: i.date };
    if (!over && running < -limit) over = i.date;
  }
  return {
    names: giro.map((a) => a.name), balance, limit, endOfMonth, low, over,
    date: giro.map((a) => a.balanceDate).filter(Boolean).sort()[0] || null,
    room: endOfMonth + limit, horizon: o.key,
  };
}
