// Monatsblick in der Uebersicht: was ist reingekommen, was ist abgebucht, was
// wird noch erwartet. Haken setzt der Kontoauszug.

import { formatDay, monthName, todayISO } from '../dates.js';
import { monthView, movementsUntil } from '../movements.js';
import { moneyLeft, openPending } from '../upcoming.js';
import { ALL, activeAccounts } from '../accounts.js';
import { accountForItem, accountForSource, accountOutlooks, mainAccount } from '../account-outlook.js';
import { esc, eur, signClass } from './dom.js';

const day = (iso) => (iso ? formatDay(iso).slice(0, 6) : '');

// Kontofilter: nur die Auszuege, die zu diesem Konto gehoeren.
function sourcesFor(data, account) {
  if (!account || account === ALL) return null;
  const accounts = activeAccounts(data);
  return Object.keys(data.movements || {}).filter((s) => accountForSource(accounts, s)?.id === account);
}

// Verwendungszweck nur, wenn er etwas sagt ("Rate Haus", "Kfz-Steuer") - keine
// Kartennummern und Mandatsreferenzen.
function note(m) {
  const text = String(m.text || '').trim();
  if (!text || /\d{5,}|debitk|\bELV|PP\.|T\d\d:\d\d|siehe anlage/i.test(text) || m.name.includes('(')) return '';
  return ` · ${esc(text.slice(0, 40))}`;
}

function row(m, { open = false, today = '' } = {}) {
  const incoming = open ? m.amount < 0 : m.amount > 0;
  const late = open && m.date && m.date < today;
  const when = open && !m.date ? 'offen' : `${late ? 'fällig seit ' : ''}${day(m.date)}`;
  return `<li class="move${open ? ' is-open' : ''}">
    <span class="move-mark" aria-hidden="true">${open ? '○' : '✓'}</span>
    <span class="move-name">${esc(m.name)} <span class="muted small">${when}${note(m)}</span></span>
    <span class="move-sum ${incoming ? 'pos' : ''}">${incoming ? '+' : '−'}${eur(Math.abs(m.amount))}${open && m.id ? `<button type="button" class="del" data-action="pending-del" data-key="${esc(m.id)}" aria-label="${esc(m.name)} entfernen" title="Stimmt nicht mehr – entfernen">×</button>` : ''}</span></li>`;
}

function block(title, sum, rows, { collapsed = false, sign = '−' } = {}) {
  if (!rows.length) return '';
  const head = `<span>${title} <span class="muted small">${rows.length}</span></span><span>${sign}${eur(sum)}</span>`;
  const list = `<ul class="moves">${rows.join('')}</ul>`;
  return collapsed
    ? `<details class="move-block"><summary class="move-head">${head}</summary>${list}</details>`
    : `<section class="move-block"><h3 class="move-head">${head}</h3>${list}</section>`;
}

// Ganz oben: deine Konten. Antippen zeigt Stand, was im Monat noch offen ist
// und den neuen Stand. Das Hauptkonto ist von Anfang an aufgeklappt.
const closed = new Set();
const opened = new Set();
if (typeof document !== 'undefined') {
  document.addEventListener('toggle', (e) => {
    const id = e.target.dataset?.account;
    if (!id) return;
    (e.target.open ? opened : closed).add(id);
    (e.target.open ? closed : opened).delete(id);
  }, true);
}

function accountRow(data, r, { key, today, main, accounts }) {
  const { account: a } = r;
  const future = key > today.slice(0, 7);
  const month = monthName(key);
  const open = opened.has(a.id) || (r.account.id === main?.id && !closed.has(a.id));
  const change = r.openIn - r.openOut;
  const debt = /klarna/i.test(a.name);
  const warn = r.account.overdraft > 0 && r.balance != null
    ? moneyLeft(data, [{ ...a, balance: r.balance }], { today, mine: (i) => accountForItem(accounts, i)?.id === a.id }) : null;
  return `<details class="acct" data-account="${esc(a.id)}" ${open ? 'open' : ''}>
    <summary><span class="acct-name">${esc(a.name)}</span>
      <span class="acct-now ${signClass(r.start ?? 0)}">${r.start == null ? 'kein Stand' : eur(r.start)}</span>
      <span class="acct-sub muted small">${r.items.length ? `${r.items.length} offen` : 'nichts offen'}</span>
      <span class="acct-sub muted small">${r.end != null && r.items.length ? `neu: ${eur(r.end)}` : ''}</span></summary>
    <div class="acct-body">
      ${r.start == null ? '<p class="muted">Für dieses Konto ist noch kein Kontostand eingetragen.</p>' : ''}
      <ul class="mini money-steps">
        ${r.start != null ? `<li><span>${future ? `Voraussichtlich Anfang ${month}` : `Stand${r.date ? ` am ${day(r.date)}` : ''}`}</span><strong class="${signClass(r.start)}">${eur(r.start)}</strong></li>` : ''}
        ${r.openOut ? `<li><span>Geht im ${month} noch ab</span><strong>−${eur(r.openOut)}</strong></li>` : ''}
        ${r.openIn ? `<li><span>${debt ? `Wird im ${month} abbezahlt` : `Kommt im ${month} noch rein`}</span><strong class="pos">+${eur(r.openIn)}</strong></li>` : ''}
        ${r.end != null ? `<li class="acct-end"><span>Neuer Stand Ende ${month}</span><strong class="${signClass(r.end)}">${eur(r.end)}</strong></li>` : ''}
        ${r.room != null ? `<li><span>${r.room >= 0 ? 'Notfalls noch bis zur Dispo-Grenze' : 'Fehlt trotz Dispo'} (${eur(a.overdraft)})</span><strong class="${r.room < 0 ? 'neg' : ''}">${eur(Math.abs(r.room))}</strong></li>` : ''}
      </ul>
      ${warn?.over ? `<p class="warn">Achtung: Ab dem ${day(warn.over)} reicht der Dispo nicht mehr. Am ${day(warn.low.date)} fehlen ${eur(-warn.low.amount - warn.limit)}.</p>` : ''}
      ${r.items.length ? `<h3 class="move-head"><span>Noch offen im ${month}</span><span>${change > 0 ? '+' : ''}${eur(change)}</span></h3>
        <ul class="moves">${r.items.map((i) => row(i, { open: true, today })).join('')}</ul>`
    : `<p class="muted">Im ${month} geht hier nichts mehr ab.</p>`}
    </div>
  </details>`;
}

export function accountsOverview(data, key, account = ALL) {
  const today = todayISO();
  const accounts = activeAccounts(data);
  const main = mainAccount(accounts);
  const rows = accountOutlooks(data, key, { today }).filter((r) => account === ALL || r.account.id === account);
  if (!rows.length) return '';
  rows.sort((a, b) => (b.account.id === main?.id) - (a.account.id === main?.id));
  return `<article class="card accts-card">
    <h2>Deine Konten im ${monthName(key)}</h2>
    ${rows.map((r) => accountRow(data, r, { key, today, main, accounts })).join('')}
    <button type="button" class="btn ghost" data-action="goto" data-view="accounts">Kontostände aktualisieren</button>
  </article>`;
}

export function monthCard(data, key, account = ALL) {
  const today = todayISO();
  if (!Object.keys(data.movements || {}).length) {
    return `<article class="card month-card">
      <h2>Dein ${monthName(key)} auf einen Blick</h2>
      <p class="muted">Lies deine Kontoauszüge ein, am besten die letzten 12 Monate. Dann siehst du hier, was reingekommen und abgebucht ist und was noch kommt. Die Haken setzt die App.</p>
      <button type="button" class="btn primary" data-action="goto" data-view="import">Kontoauszug einlesen</button>
    </article>`;
  }
  const sources = sourcesFor(data, account);
  const v = monthView(data, key, { today, pending: openPending(data).filter((p) => account === ALL || accountForItem(activeAccounts(data), p)?.id === account), sources });
  const { sums } = v;
  const rest = sums.expectedIn - sums.expectedOut;
  const until = Object.keys(data.movements).filter((s) => !sources || sources.includes(s))
    .map((s) => `${esc(s)} bis ${formatDay(movementsUntil(data, s))}`).join(' · ');
  const openRows = (list) => list.map((m) => row(m, { open: true, today }));
  const empty = !v.incoming.length && !v.fixedOut.length && !v.otherOut.length && !v.expectedIn.length && !v.expectedOut.length;
  return `<article class="card month-card">
    <h2>Dein ${monthName(key)} auf einen Blick</h2>
    <dl class="month-tiles">
      <div><dt>Reingekommen</dt><dd class="pos">${eur(sums.incoming)}</dd></div>
      <div><dt>Abgegangen</dt><dd>${eur(sums.out)}</dd></div>
      <div><dt>Kommt noch</dt><dd class="${rest < 0 ? 'neg' : 'pos'}">${rest > 0 ? '+' : ''}${eur(rest)}</dd></div>
    </dl>
    ${block('Geht noch ab', sums.expectedOut, openRows(v.expectedOut))}
    ${block('Kommt noch rein', sums.expectedIn, openRows(v.expectedIn), { sign: '+' })}
    ${block('Regelmäßiges, schon abgebucht', sums.fixedOut, v.fixedOut.map((m) => row(m)))}
    ${block('Reingekommen', sums.incoming, v.incoming.map((m) => row(m)), { sign: '+' })}
    ${block('Weitere Ausgaben', sums.otherOut, v.otherOut.map((m) => row(m)), { collapsed: true })}
    ${empty ? `<p class="muted">Für ${monthName(key)} ist noch nichts gebucht und nichts erwartet.</p>` : ''}
    <p class="muted small">Auszüge: ${until || 'für dieses Konto noch keine'}</p>
    <button type="button" class="btn ghost" data-action="goto" data-view="import">Neuen Kontoauszug einlesen</button>
  </article>`;
}
