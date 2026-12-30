// Monatsblick: alle gebuchten Kontobewegungen so, wie sie auf dem Auszug
// stehen - was reingekommen ist, was abging, was noch erwartet wird. Der Haken
// kommt vom Kontoauszug, nicht von Hand (Mareike, 30.12.2026).
//
// data.movements: { [Bank]: [[Datum, Cent, Name, Verwendungszweck], ...] }
// Bewusst getrennt von data.log und data.imported: Hier wird nichts ins Budget
// gebucht, deshalb zaehlt auch ein erfasster Kassenbon nicht doppelt.

import { intervalMonths } from './budget.js';
import { addMonths, monthKey, todayISO } from './dates.js';
import { classify, fingerprint, normalizeName } from './import/classify.js';
import { addMonthsToDate, clusters, daysBetween, intervalId, rhythm, scheduled } from './recurring.js';

const KEEP_DAYS = 400;       // gut ein Jahr, damit auch Jaehrliches auffaellt
const TRANSFER_DAYS = 3;     // Umbuchung zwischen eigenen Konten
const SAME_DAYS = 8;         // Erwartetes und Eingetragenes meinen dasselbe
const LATE_DAYS = 10;        // laenger ueberfaellig: kommt wohl nicht mehr

// Hinter PayPal und Klarna steckt ein Haendler - der sagt mehr als "PayPal".
export function movementName(t) {
  const purpose = String(t.purpose || '').replace(/\s+/g, ' ').trim();
  const payee = String(t.payee || '').replace(/\s+/g, ' ').trim();
  if (/paypal/i.test(payee)) {
    const shop = purpose.match(/Ihr Einkauf bei (.+?)(?:\/ABBUCHUNG.*)?$/i)?.[1]?.trim();
    if (shop && /^paypal/i.test(shop)) return 'PayPal-Rate';
    return shop ? `${shop} (PayPal)` : 'PayPal';
  }
  if (/klarna/i.test(payee)) {
    const shop = purpose.match(/Purchase at (.+)$/i)?.[1]?.trim();
    return shop ? `${shop} (Klarna)` : 'Klarna';
  }
  if (/^entgeltabrechnung/i.test(payee || purpose)) return 'Kontoführung';
  if (/^abrechnung .*anlage/i.test(payee || purpose)) return 'Kontoabschluss / Zinsen';
  return (payee.split('/')[0].trim() || purpose || 'Ohne Namen').slice(0, 48);
}

// Auszug uebernehmen. Je Tag gilt die Fassung mit mehr Buchungen: So schadet
// weder dieselbe Datei noch einmal noch ein Auszug, der mitten am Tag endet.
export function setMovements(data, source, transactions) {
  const fresh = {};
  for (const t of transactions) {
    (fresh[t.date] = fresh[t.date] || []).push([t.date, t.amount, movementName(t), String(t.purpose || '').replace(/\s+/g, ' ').slice(0, 60)]);
  }
  const days = {};
  for (const m of data.movements?.[source] || []) (days[m[0]] = days[m[0]] || []).push(m);
  for (const [day, list] of Object.entries(fresh)) {
    if (!days[day] || list.length >= days[day].length) days[day] = list;
  }
  const all = Object.keys(days).sort().flatMap((d) => days[d]);
  const last = all[all.length - 1]?.[0];
  data.movements = { ...data.movements, [source]: all.filter((m) => daysBetween(m[0], last) <= KEEP_DAYS) };
}

export function movementsUntil(data, source) {
  const list = data.movements?.[source] || [];
  return list.length ? list[list.length - 1][0] : null;
}

// Alle Bewegungen als Objekte, ohne Umbuchungen zwischen eigenen Konten.
export function allMovements(data, sources = null) {
  const list = Object.entries(data.movements || {}).flatMap(([source, rows]) => rows
    .map(([date, amount, name, text]) => ({ source, date, amount, name, text })));
  list.sort((a, b) => a.date.localeCompare(b.date));
  const moved = new Set();
  for (const out of list) {
    if (out.amount >= 0) continue;
    const back = list.find((m) => !moved.has(m) && m.source !== out.source && m.amount === -out.amount
      && Math.abs(daysBetween(out.date, m.date)) <= TRANSFER_DAYS);
    if (back) { moved.add(out); moved.add(back); }
  }
  return list.filter((m) => !moved.has(m) && (!sources || sources.includes(m.source)));
}

const near = (a, b, tolerance) => Math.abs(Math.abs(a) - Math.abs(b)) <= Math.abs(b) * tolerance;

// Regelmaessiges in den Bewegungen: gleicher Name, aehnlicher Betrag, fester
// Abstand. Ein Laden mit vielen anderen Buchungen ist kein Vertrag.
export function detectSeries(list) {
  const groups = new Map();
  for (const m of list) {
    const key = `${m.source}|${m.amount > 0 ? '+' : '-'}|${normalizeName(m.name) || m.name}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...m, amount: Math.abs(m.amount), movement: m });
  }
  const out = [];
  for (const items of groups.values()) {
    for (const c of clusters(items, 0.10)) {
      const months = rhythm(c);
      if (!months) continue;
      if ((items.length - c.length) * 2 > c.length) continue;
      const last = c[c.length - 1];
      out.push({ source: last.source, name: last.name, amount: last.movement.amount, months, last: last.date, items: c.map((i) => i.movement) });
    }
  }
  return out;
}

// Offene Eintraege aus "Kommt noch", die inzwischen gebucht sind. Jede Buchung
// erledigt hoechstens einen Eintrag. (Betrag im Eintrag: positiv = geht ab.)
export function settledPending(data, pending) {
  const free = allMovements(data);
  const done = new Set();
  for (const p of pending) {
    if (!p.date) continue;
    const i = free.findIndex((m) => m.amount === -p.amount && (!p.source || p.source === m.source)
      && daysBetween(p.date, m.date) >= -5 && daysBetween(p.date, m.date) <= 14);
    if (i < 0) continue;
    free.splice(i, 1);
    done.add(p.id);
  }
  return done;
}

// Erwartete Buchungen laut Kontoauszug von heute bis vor `end`, ohne das, was
// schon eingetragen ist (`known`: [{ amount, date }], positiv = geht ab).
export function expectedFromSeries(data, { today, end, known = [], sources = null }) {
  const free = [...known];
  const out = [];
  for (const s of detectSeries(allMovements(data, sources))) {
    let guard = 0;
    for (let n = 1; guard < 24; n += 1, guard += 1) {
      const date = addMonthsToDate(s.last, s.months * n);
      if (date >= end) break;
      if (daysBetween(date, today) > LATE_DAYS) { if (n === 1 && s.months === 1) break; continue; }
      const i = free.findIndex((k) => k.date && Math.sign(k.amount) === -Math.sign(s.amount)
        && near(k.amount, s.amount, 0.10) && Math.abs(daysBetween(k.date, date)) <= SAME_DAYS);
      if (i >= 0) { free.splice(i, 1); continue; }
      out.push({ name: s.name, amount: -s.amount, date, interval: intervalId(s.months), source: s.source, auto: true });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// Der Monatsblick. pending: noch offene Eintraege aus "Kommt noch".
export function monthView(data, key, { today = todayISO(), pending = [], sources = null } = {}) {
  const all = allMovements(data, sources);
  const regular = new Set(detectSeries(all).flatMap((s) => s.items));
  const booked = all.filter((m) => m.date.startsWith(key)).reverse();
  const current = monthKey(today);
  let expected = [];
  if (key >= current) {
    const end = `${addMonths(key, 1)}-01`;
    const fixed = [];
    for (const r of scheduled(data)) {
      let guard = 0;
      for (let next = r.next; next && next < end && guard < 24; next = addMonthsToDate(next, intervalMonths(r.interval)), guard += 1) {
        // Aus dem Auszug bekannt und in den Bewegungen schon gebucht.
        const paid = all.some((m) => m.amount < 0 && near(m.amount, r.amount, 0.10) && Math.abs(daysBetween(next, m.date)) <= SAME_DAYS);
        const listed = pending.some((p) => p.date && near(p.amount, r.amount, 0.10) && Math.abs(daysBetween(next, p.date)) <= SAME_DAYS);
        if (!paid && !listed) fixed.push({ name: r.name, amount: r.amount, date: next, source: r.key?.split('|')[0] });
      }
    }
    const known = [...pending, ...fixed];
    expected = [...known, ...expectedFromSeries(data, { today, end, known, sources })]
      .map((e) => ({ ...e, month: !e.date || e.date < today ? current : monthKey(e.date) }))
      .filter((e) => e.month === key)
      .sort((a, b) => (a.date || '0').localeCompare(b.date || '0'));
  }
  const sum = (list) => list.reduce((s, x) => s + Math.abs(x.amount), 0);
  const incoming = booked.filter((m) => m.amount > 0);
  const fixedOut = booked.filter((m) => m.amount < 0 && regular.has(m));
  const otherOut = booked.filter((m) => m.amount < 0 && !regular.has(m));
  const expectedIn = expected.filter((e) => e.amount < 0);
  const expectedOut = expected.filter((e) => e.amount > 0);
  return {
    key, incoming, fixedOut, otherOut, expectedIn, expectedOut,
    sums: {
      incoming: sum(incoming), out: sum(fixedOut) + sum(otherOut), fixedOut: sum(fixedOut), otherOut: sum(otherOut),
      expectedIn: sum(expectedIn), expectedOut: sum(expectedOut),
    },
  };
}

const words = (text) => normalizeName(text).split(' ').filter((w) => w.length >= 4 && !['rate', 'abos', 'rechnung', 'monatliche', 'kosten'].includes(w));

// Budget-Posten abhaken, die laut Auszug gebucht sind. Es zaehlt: gleicher
// Betrag auf den Cent (und nur eine Buchung kommt infrage) oder gemeinsames
// Wort und hoechstens 25 % Unterschied. Eigenes (Haken, Ist-Betrag) bleibt.
// Abgehakte Buchungen gelten als uebernommen, damit "Pruefen und uebernehmen"
// sie nicht ein zweites Mal ins Budget schreibt.
export function tickFromStatement(data, key, transactions) {
  const month = data.months[key];
  if (!month) return [];
  const seen = new Set(data.imported || []);
  const free = transactions.filter((t) => t.date.startsWith(key) && !seen.has(fingerprint(t)) && classify(t).section !== 'ignore');
  const ticked = [];
  const open = ['income', 'bills', 'savings', 'debts'].flatMap((section) => (month.lines[section] || [])
    .filter((l) => !l.done && l.actual == null && l.budget > 0)
    .map((line) => ({ line, sign: section === 'income' ? 1 : -1 })));
  const take = (line, t) => {
    line.actual = Math.abs(t.amount);
    line.done = true;
    free.splice(free.indexOf(t), 1);
    seen.add(fingerprint(t));
    ticked.push(line.name);
  };
  const shares = (line, t) => {
    const text = normalizeName(`${t.payee} ${t.purpose || ''}`);
    return words(line.name).some((w) => text.includes(w));
  };
  // Erst die sicheren Treffer, dann die ungefaehren.
  const passes = [
    (line, t) => Math.abs(t.amount) === line.budget && shares(line, t),
    (line, t, fits) => Math.abs(t.amount) === line.budget && fits.length === 1
      && open.filter((o) => o.line.budget === line.budget).length === 1,
    (line, t) => near(t.amount, line.budget, 0.25) && shares(line, t),
  ];
  for (const pass of passes) {
    for (const { line, sign } of open) {
      if (line.done) continue;
      const side = free.filter((t) => Math.sign(t.amount) === sign);
      const fits = side.filter((t) => Math.abs(t.amount) === line.budget);
      const hit = side.find((t) => pass(line, t, fits));
      if (hit) take(line, hit);
    }
  }
  data.imported = [...seen];
  return ticked;
}

// Eingelesene Dateien abgleichen: Bewegungen merken und die Haken setzen, im
// neuesten Monat der Auszuege und im Monat davor.
export function syncStatements(data, files) {
  const result = { ticked: [], key: null };
  const bySource = new Map();
  for (const f of files) {
    if (f.error || !f.account || !f.transactions.length) continue;
    setMovements(data, f.bank, f.transactions);
    bySource.set(f.bank, [...(bySource.get(f.bank) || []), ...f.transactions]);
    const last = f.transactions.reduce((m, t) => (t.date > m ? t.date : m), '');
    if (!result.key || monthKey(last) > result.key) result.key = monthKey(last);
  }
  if (!result.key) return result;
  // Ueberlappende Dateien: jede Buchung nur einmal anbieten.
  const once = [...new Map([...bySource.values()].flat().map((t) => [fingerprint(t), t])).values()];
  for (const key of [addMonths(result.key, -1), result.key]) {
    for (const name of tickFromStatement(data, key, once)) result.ticked.push({ key, name });
  }
  return result;
}
