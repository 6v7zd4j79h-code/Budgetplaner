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
  return (data.pending || [])
    .filter((p) => !isBooked(p, booked))
    .sort((a, b) => (a.date || '9').localeCompare(b.date || '9'));
}

export function addPending(data, { name, amount, date }) {
  data.pending = data.pending || [];
  const item = { id: newId(), manual: true, name, amount, date: date || null };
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
  const total = pendingSum + fixedSum;
  return {
    key,
    pending,
    fixed,
    pendingSum,
    fixedSum,
    total,
    balance,
    after: balance == null ? null : balance - total,
  };
}
