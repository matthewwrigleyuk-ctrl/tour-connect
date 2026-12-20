import { onSnapshot, collection, query, orderBy } from 'firebase/firestore';
import { db } from '../firebase.js';
import { esc, $, $$, toast, hhmm, ago, byTime, subscriptions } from '../ui.js';
import * as data from '../data.js';

const subs = subscriptions();
const TABS = [['next', 'Next', '➜'], ['day', 'Itinerary', '☰'], ['count', 'Count', '#'], ['status', 'Status', '!'], ['contacts', 'Call', '☎']];
let root, me, tab = 'next';
let state = { tour: null, coach: null, stops: [], contacts: [], error: '' };

export function showCourier(appEl, staff) {
  root = appEl;
  me = staff;
  subs.clear();
  state = { tour: null, coach: null, stops: [], contacts: [], error: '' };
  const a = staff.assignment;
  if (!a?.tourId || !a?.coachId) {
    root.innerHTML = `<div class="card"><h2>Hello ${esc(first())}</h2><p>You haven't been put on a coach yet. Champion Brass will assign you before the tour.</p></div>`;
    return;
  }
  root.innerHTML = `<section id="cpane"></section>
    <nav class="bottom">${TABS.map(([id, label, icon]) => `<button data-tab="${id}"><span>${icon}</span>${label}</button>`).join('')}</nav>`;
  $$('.bottom button', root).forEach((b) => (b.onclick = () => { tab = b.dataset.tab; draw(); }));
  subs.add(onSnapshot(data.tourRef(a.tourId), (d) => { state.tour = d.data(); state.error = ''; draw(); },
    () => { state.error = 'Your tour has not started yet. It will appear here when Champion Brass starts it.'; draw(); }));
  subs.add(onSnapshot(data.coachRef(a.tourId, a.coachId), (d) => { state.coach = d.exists() ? { id: d.id, ...d.data() } : null; draw(); }));
  subs.add(onSnapshot(data.stopsCol(a.tourId, a.coachId), (snap) => {
    state.stops = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byTime);
    draw();
  }));
  subs.add(onSnapshot(query(collection(db, 'contacts'), orderBy('name')), (snap) => {
    state.contacts = snap.docs.map((d) => d.data());
    if (tab === 'contacts') draw();
  }));
}

export const stopCourier = () => subs.clear();
const first = () => me.name.split(' ')[0];
const ids = () => [me.assignment.tourId, me.assignment.coachId];
const live = () => state.tour?.status === 'live';

function draw() {
  const pane = $('#cpane', root);
  if (!pane) return;
  $$('.bottom button', root).forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  if (state.error) { pane.innerHTML = `<div class="card"><h2>Hello ${esc(first())}</h2><p>${esc(state.error)}</p></div>`; return; }
  if (!state.coach || !state.tour) { pane.innerHTML = '<p class="muted">Loading your coach…</p>'; return; }
  ({ next: drawNext, day: drawDay, count: drawCount, status: drawStatus, contacts: drawContacts })[tab](pane);
}

function header() {
  const c = state.coach;
  return `<div class="coach-head status-${esc(c.status).replace(' ', '-')}"><strong>${esc(c.name)}</strong>
    <span class="pill">${esc(c.status)}</span></div>`;
}

function drawNext(pane) {
  const next = state.stops.find((s) => !s.done);
  const doneCount = state.stops.filter((s) => s.done).length;
  const last = [...state.stops].filter((s) => s.done).sort((a, b) => (b.done.at?.seconds || 0) - (a.done.at?.seconds || 0))[0];
  pane.innerHTML = `${header()}
    ${next ? `<div class="card next">
        <p class="label">Next stop · Day ${next.day}</p>
        <p class="time">${esc(next.time)}</p>
        <p class="what">${esc(next.activity)}</p>
        ${next.location ? `<p class="where">📍 ${esc(next.location)}</p>` : ''}
        <button class="btn huge" id="done" ${live() ? '' : 'disabled'}>Done</button>
        ${live() ? '' : '<p class="muted">You can tick stops once the tour has started.</p>'}
      </div>`
      : `<div class="card next"><p class="what">All stops done 🎉</p></div>`}
    <p class="muted center">${doneCount} of ${state.stops.length} stops done${last ? ` · last: ${esc(last.activity)} by ${esc(last.done.byName)} at ${hhmm(last.done.at)}` : ''}</p>`;
  $('#done')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    data.markDone(me, ...ids(), next).catch(fail);
    toast(`${next.activity} done`, { action: 'Undo', onAction: () => data.undoDone(me, ...ids(), next).catch(fail), ms: 10000 });
  });
}

function drawDay(pane) {
  const days = [...new Set(state.stops.map((s) => s.day))];
  const firstOpen = state.stops.find((s) => !s.done)?.day ?? days[0];
  const day = drawDay.day && days.includes(drawDay.day) ? drawDay.day : firstOpen;
  pane.innerHTML = `${header()}
    ${days.length > 1 ? `<div class="daytabs">${days.map((d) => `<button data-day="${d}" class="${d === day ? 'active' : ''}">Day ${d}</button>`).join('')}</div>` : ''}
    <ol class="stops">${state.stops.filter((s) => s.day === day).map((s) => `
      <li class="${s.done ? 'done' : ''}" data-id="${s.id}">
        <span class="t">${esc(s.time)}</span>
        <span class="a">${esc(s.activity)}${s.location ? `<small>${esc(s.location)}</small>` : ''}
          ${s.done ? `<small>✓ ${esc(s.done.byName)} ${hhmm(s.done.at)}</small>` : ''}</span>
        <button class="tick" ${live() ? '' : 'disabled'} aria-label="${s.done ? 'Undo' : 'Mark done'}">${s.done ? '↺' : '✓'}</button>
      </li>`).join('')}</ol>`;
  $$('.daytabs button', pane).forEach((b) => (b.onclick = () => { drawDay.day = Number(b.dataset.day); draw(); }));
  $$('.stops li', pane).forEach((li) => {
    const s = state.stops.find((x) => x.id === li.dataset.id);
    $('.tick', li).onclick = () => (s.done ? data.undoDone(me, ...ids(), s) : data.markDone(me, ...ids(), s)).catch(fail);
  });
}

function drawCount(pane) {
  const c = state.coach;
  if (drawCount.value == null || !drawCount.dirty) drawCount.value = c.headcount || 0;
  pane.innerHTML = `${header()}
    <div class="card center">
      <p class="label">Passengers on board</p>
      <div class="counter"><button id="minus" aria-label="One fewer">−</button><span id="n">${drawCount.value}</span><button id="plus" aria-label="One more">+</button></div>
      <button class="btn huge" id="confirm" ${live() ? '' : 'disabled'}>Confirm count</button>
      <p class="muted">Last confirmed: ${c.headcount ?? 0} · ${ago(c.updatedAt)}</p>
    </div>`;
  const set = (v) => { drawCount.value = Math.max(0, v); drawCount.dirty = true; $('#n', pane).textContent = drawCount.value; };
  $('#minus', pane).onclick = () => set(drawCount.value - 1);
  $('#plus', pane).onclick = () => set(drawCount.value + 1);
  $('#confirm', pane).onclick = () => {
    data.setHeadcount(me, ...ids(), drawCount.value).catch(fail);
    drawCount.dirty = false;
    toast(`Headcount ${drawCount.value} sent`);
  };
}

function drawStatus(pane) {
  const c = state.coach;
  pane.innerHTML = `${header()}
    <div class="card">
      ${c.statusNote ? `<p class="note">${esc(c.statusNote)}</p>` : ''}
      ${data.COACH_STATUSES.map((s) => `<button class="btn huge st-${s.replace(' ', '-')} ${c.status === s ? 'current' : ''}" data-s="${s}" ${live() ? '' : 'disabled'}>${s}</button>`).join('')}
      <div id="note-box" hidden>
        <label for="note">What's happening? (short)</label>
        <input id="note" maxlength="140" placeholder="e.g. Traffic on M62, 20 min late" />
        <button class="btn" id="send-status">Send</button>
      </div>
    </div>`;
  let chosen;
  $$('[data-s]', pane).forEach((b) => (b.onclick = () => {
    chosen = b.dataset.s;
    if (chosen === 'On time') { data.setCoachStatus(me, ...ids(), chosen, '').catch(fail); toast('Status: On time'); return; }
    $('#note-box', pane).hidden = false;
    $('#note', pane).focus();
  }));
  $('#send-status', pane).onclick = () => {
    data.setCoachStatus(me, ...ids(), chosen, $('#note', pane).value.trim()).catch(fail);
    toast(`Status: ${chosen}`);
  };
}

function drawContacts(pane) {
  pane.innerHTML = `${header()}
    <div class="card">${state.contacts.map((c) => `<a class="call" href="tel:${esc(c.phone.replace(/\s/g, ''))}">
      <span><strong>${esc(c.name)}</strong><small>${esc(c.role)}</small></span><span class="dial">☎ Call</span></a>`).join('') || '<p class="muted">No contacts yet.</p>'}</div>`;
}

function fail(err) {
  console.error(err);
  toast(err?.code === 'permission-denied' ? 'Not allowed. Is the tour live?' : 'That did not save. Please try again.');
}
