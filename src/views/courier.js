import { onSnapshot, collection, query, orderBy, where } from 'firebase/firestore';
import { db } from '../firebase.js';
import { esc, $, $$, toast, hhmm, ago, byTime, subscriptions } from '../ui.js';
import * as data from '../data.js';
import { openThread, watchUnread } from './chat.js';
import * as loc from '../location.js';

const QUICK = ['Arrived', 'Running 10 min late', 'All on board', 'Need a call please'];

const subs = subscriptions();
const TABS = [['next', 'Next', '➜'], ['day', 'Itinerary', '☰'], ['coach', 'Coach', '!'], ['messages', 'Messages', '✉'], ['contacts', 'Call', '☎']];
let root, me, tab = 'next';
let state = { tour: null, coach: null, stops: [], contacts: [], error: '' };
let chats = { unread: {}, broadcasts: [], direct: [], couriers: [] };
let openChat = null; // { id, title, quick } while a conversation is open
let stopThread = null;
const chatSubs = subscriptions();

export function showCourier(appEl, staff) {
  root = appEl;
  me = staff;
  subs.clear();
  chatSubs.clear();
  stopThread?.();
  state = { tour: null, coach: null, stops: [], contacts: [], error: '' };
  chats = { unread: {}, broadcasts: [], direct: [], couriers: [] };
  openChat = null;
  const a = staff.assignment;
  if (!a?.tourId || !a?.coachId) {
    root.innerHTML = `<div class="card"><h2>Hello ${esc(first())}</h2><p>You haven't been put on a coach yet. Champion Brass will assign you before the tour.</p></div>`;
    return;
  }
  root.innerHTML = `<div id="sharing" hidden>📍 Sharing coach location · keep this app open</div><div id="banner"></div><section id="cpane"></section>
    <nav class="bottom">${TABS.map(([id, label, icon]) => `<button data-tab="${id}"><span>${icon}</span>${label}</button>`).join('')}</nav>`;
  $$('.bottom button', root).forEach((b) => (b.onclick = () => { tab = b.dataset.tab; openChat = null; draw(); }));
  subs.add(onSnapshot(data.tourRef(a.tourId), (d) => {
    const wasLive = live();
    state.tour = d.data();
    state.error = '';
    if (live() && !wasLive) {
      watchChats();
      if (loc.wantsSharing()) loc.startSharing(me).catch(() => {});
    }
    if (!live() && loc.isSharing()) loc.stopSharing();
    draw();
  },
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

export const stopCourier = () => { subs.clear(); chatSubs.clear(); stopThread?.(); stopThread = null; loc.stopSharing(); };

loc.onSharingChange((on) => {
  const el = $('#sharing');
  if (el) el.hidden = !on;
  if (tab === 'coach') draw();
});

// Coach chat, broadcasts and private chats with other couriers on this tour.
function watchChats() {
  chatSubs.clear();
  const t = me.assignment.tourId;
  const coachChat = data.coachChatId(me.assignment.coachId);
  const track = (chat) => chatSubs.add(watchUnread(me, t, chat, (n, msgs) => {
    if (openChat?.id === chat && tab === 'messages') { data.markSeen(t, chat); n = 0; }
    chats.unread[chat] = n;
    if (chat === data.BROADCAST) { chats.broadcasts = msgs; drawBanner(); }
    drawBadge();
    if (tab === 'messages' && !openChat) draw();
  }));
  track(coachChat);
  track(data.BROADCAST);
  const directSeen = new Set();
  chatSubs.add(onSnapshot(query(collection(db, 'tours', t, 'chats'), where('members', 'array-contains', me.uid)), (snap) => {
    chats.direct = snap.docs.filter((d) => d.data().type === 'direct').map((d) => ({ id: d.id, ...d.data() }));
    chats.direct.forEach((c) => { if (!directSeen.has(c.id)) { directSeen.add(c.id); track(c.id); } });
  }));
  chatSubs.add(onSnapshot(query(collection(db, 'staff'), where('assignment.tourId', '==', t)), (snap) => {
    chats.couriers = snap.docs.filter((d) => d.id !== me.uid && d.data().active).map((d) => ({ id: d.id, ...d.data() }))
      .sort((x, y) => x.name.localeCompare(y.name));
  }));
}

function drawBadge() {
  const total = Object.values(chats.unread).reduce((a, b) => a + b, 0);
  const btn = $('.bottom [data-tab=messages]', root);
  if (!btn) return;
  btn.querySelector('.badge')?.remove();
  if (total) btn.insertAdjacentHTML('beforeend', `<b class="badge">${total}</b>`);
  if (total > (drawBadge.last || 0)) navigator.vibrate?.(200);
  drawBadge.last = total;
}

// A broadcast stays pinned at the top until the courier taps "Got it".
function drawBanner() {
  const el = $('#banner', root);
  if (!el) return;
  const pending = chats.broadcasts.filter((m) => !(m.readBy || []).includes(me.uid));
  const m = pending[pending.length - 1];
  el.innerHTML = m ? `<div class="broadcast" role="alert"><small>Message to all coaches · ${esc(m.senderName)} ${hhmm(m.sentAt)}</small>
    <p>${esc(m.text)}</p><button class="btn small" id="ack">Got it</button></div>` : '';
  $('#ack', el)?.addEventListener('click', () => {
    pending.forEach((p) => data.acknowledge(me, me.assignment.tourId, data.BROADCAST, p.id).catch(() => {}));
    data.markSeen(me.assignment.tourId, data.BROADCAST);
    chats.unread[data.BROADCAST] = 0;
    drawBadge();
    el.innerHTML = '';
  });
}
const first = () => me.name.split(' ')[0];
const ids = () => [me.assignment.tourId, me.assignment.coachId];
const live = () => state.tour?.status === 'live';

function draw() {
  const pane = $('#cpane', root);
  if (!pane) return;
  $$('.bottom button', root).forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  if (state.error) { pane.innerHTML = `<div class="card"><h2>Hello ${esc(first())}</h2><p>${esc(state.error)}</p></div>`; return; }
  if (!state.coach || !state.tour) { pane.innerHTML = '<p class="muted">Loading your coach…</p>'; return; }
  if (tab !== 'messages') { stopThread?.(); stopThread = null; }
  ({ next: drawNext, day: drawDay, coach: drawCoach, messages: drawMessages, contacts: drawContacts })[tab](pane);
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

function drawCoach(pane) {
  pane.innerHTML = `${header()}<div id="status-part"></div><div id="count-part"></div><div id="loc-part"></div>`;
  drawStatus($('#status-part', pane), false);
  drawCount($('#count-part', pane), false);
  drawLocation($('#loc-part', pane));
}

function drawLocation(pane) {
  const l = state.coach.lastLocation;
  const recent = l?.at?.toMillis && Date.now() - l.at.toMillis() < 120_000;
  const other = recent && l.by !== me.uid && !loc.isSharing();
  pane.innerHTML = `<div class="card">
    <p class="label">Coach location</p>
    ${loc.isSharing()
      ? `<p>📍 Your phone is sharing the coach's location. Keep Tour Connect open on screen.</p>
         <button class="btn secondary" id="loc-off">Stop sharing</button>`
      : `${other ? `<p>${esc(l.byName)} is already sharing this coach's location (${ago(l.at)}).</p>` : '<p>Let the office see where the coach is on the map.</p>'}
         <button class="btn" id="loc-on" ${live() ? '' : 'disabled'}>${other ? 'Share from my phone instead' : 'Share location'}</button>`}
  </div>`;
  $('#loc-off', pane)?.addEventListener('click', () => loc.stopSharing());
  $('#loc-on', pane)?.addEventListener('click', (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Asking your phone…';
    loc.startSharing(me).catch((err) => {
      toast(err?.code === 1 ? 'Location is blocked. Allow it for this app in your phone settings.' : 'Could not get your location.');
      draw();
    });
  });
}

function drawMessages(pane) {
  if (!live()) { pane.innerHTML = `${header()}<div class="card"><p>Messages open when the tour starts.</p></div>`; return; }
  const t = me.assignment.tourId;
  if (openChat) {
    if (stopThread && drawMessages.current === openChat.id) return;
    stopThread?.();
    drawMessages.current = openChat.id;
    stopThread = openThread(pane, { me, t, chat: openChat.id, title: openChat.title, quick: openChat.quick || [], canSend: !openChat.readOnly,
      onBack: () => { openChat = null; stopThread?.(); stopThread = null; drawMessages.current = null; draw(); } });
    return;
  }
  const dot = (id) => (chats.unread[id] ? `<b class="badge">${chats.unread[id]}</b>` : '');
  const coachChat = data.coachChatId(me.assignment.coachId);
  pane.innerHTML = `${header()}
    <div class="card chat-list">
      <button data-chat="${coachChat}" data-title="Champion Brass" data-quick="1"><span><strong>Champion Brass</strong><small>Your coach and the office</small></span>${dot(coachChat)}</button>
      <button data-chat="${data.BROADCAST}" data-title="Messages to all coaches"><span><strong>Messages to all coaches</strong><small>From the office</small></span>${dot(data.BROADCAST)}</button>
    </div>
    <h3>Other couriers</h3>
    <div class="card chat-list">${chats.couriers.map((c) => {
      const id = data.directChatId(me.uid, c.id);
      return `<button data-user="${c.id}" data-title="${esc(c.name)}"><span><strong>${esc(c.name)}</strong></span>${dot(id)}</button>`;
    }).join('') || '<p class="muted">No other couriers on this tour yet.</p>'}</div>`;
  pane.querySelectorAll('[data-chat]').forEach((b) => (b.onclick = () => {
    openChat = { id: b.dataset.chat, title: b.dataset.title, quick: b.dataset.quick ? QUICK : [] };
    if (b.dataset.chat === data.BROADCAST) openChat.readOnly = true;
    draw();
  }));
  pane.querySelectorAll('[data-user]').forEach((b) => (b.onclick = async () => {
    try {
      openChat = { id: await data.openDirectChat(me, t, b.dataset.user), title: b.dataset.title };
      draw();
    } catch (err) { fail(err); }
  }));
}

function drawCount(pane, withHeader = true) {
  const c = state.coach;
  if (drawCount.value == null || !drawCount.dirty) drawCount.value = c.headcount || 0;
  pane.innerHTML = `${withHeader ? header() : ''}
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

function drawStatus(pane, withHeader = true) {
  const c = state.coach;
  pane.innerHTML = `${withHeader ? header() : ''}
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
