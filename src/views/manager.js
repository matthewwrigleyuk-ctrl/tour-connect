import { collection, query, where, orderBy, onSnapshot } from 'firebase/firestore';
import { signOut } from 'firebase/auth';
import { auth, db } from '../firebase.js';
import { esc, $, $$, toast, ago, byTime, subscriptions } from '../ui.js';
import * as data from '../data.js';
import { openThread, watchUnread } from './chat.js';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

const TABS = [['board', 'Live board'], ['map', 'Map'], ['messages', 'Messages'], ['tours', 'Tours'], ['staff', 'Staff'], ['contacts', 'Contacts']];
const subs = subscriptions();
let root, me, staffList = [];

export function showManager(appEl, staff) {
  root = appEl;
  me = staff;
  subs.clear();
  // Staff list is used by several tabs (assigning couriers, names on the board).
  subs.add(onSnapshot(collection(db, 'staff'), (snap) => {
    staffList = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name));
    if (current === 'staff') renderStaff();
  }));
  root.innerHTML = `
    <nav class="tabs">${TABS.map(([id, label]) => `<button data-tab="${id}">${label}</button>`).join('')}
      <button class="right" id="out">Sign out</button></nav>
    <section id="pane"></section>`;
  $$('.tabs [data-tab]', root).forEach((b) => (b.onclick = () => go(b.dataset.tab)));
  $('#out', root).onclick = () => { subs.clear(); signOut(auth); };
  go('board');
}

let current;
const paneSubs = subscriptions();
function go(tab, arg) {
  current = tab;
  paneSubs.clear();
  $$('.tabs [data-tab]', root).forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  ({ board: renderBoard, map: renderMap, messages: renderMessages, thread: renderThread, tours: renderTours, tour: renderTour, history: renderHistory, staff: renderStaff, contacts: renderContacts })[tab](arg);
}
const pane = () => $('#pane', root);
const nameOf = (uid) => staffList.find((s) => s.id === uid)?.name || '—';

// ---------- Live board ----------
function renderBoard() {
  pane().innerHTML = '<p class="muted">Loading live tours…</p>';
  const boardSubs = subscriptions();
  paneSubs.add(() => boardSubs.clear());
  paneSubs.add(onSnapshot(query(collection(db, 'tours'), where('status', '==', 'live')), (snap) => {
    boardSubs.clear();
    if (snap.empty) { pane().innerHTML = '<div class="card"><h2>No live tours</h2><p>Start a tour from the Tours tab to see coaches here.</p></div>'; return; }
    pane().innerHTML = snap.docs.map((t) => `<h2>${esc(t.data().name)}</h2><div class="board" id="b-${t.id}"></div>`).join('');
    snap.docs.forEach((t) => watchBoard(t.id, boardSubs));
  }));
}

function watchBoard(t, group) {
  const coaches = new Map();
  const stops = new Map();
  const draw = () => {
    const el = $(`#b-${t}`);
    if (!el) return;
    const rank = { Problem: 0, Delayed: 1, 'On time': 2 };
    const list = [...coaches.values()].sort((a, b) => (rank[a.status] - rank[b.status]) || a.name.localeCompare(b.name, 'en', { numeric: true }));
    el.innerHTML = list.map((c) => {
      const s = (stops.get(c.id) || []).sort(byTime);
      const done = s.filter((x) => x.done).length;
      const next = s.find((x) => !x.done);
      return `<article class="card coach status-${esc(c.status).replace(' ', '-')}">
        <header><strong>${esc(c.name)}</strong><span class="pill">${esc(c.status)}</span></header>
        ${c.statusNote ? `<p class="note">${esc(c.statusNote)}</p>` : ''}
        <p>Next: ${next ? `<b>Day ${next.day} ${esc(next.time)}</b> ${esc(next.activity)}` : 'All stops done'}</p>
        <div class="progress"><span style="width:${s.length ? (done / s.length) * 100 : 0}%"></span></div>
        <p class="muted">${done} of ${s.length} done · Headcount ${c.headcount ?? 0} · Updated ${ago(c.updatedAt)}</p>
        <p class="muted">Lead ${esc(nameOf(c.leadId))} · Alt ${esc(nameOf(c.altLeadId))} · Asst ${esc(nameOf(c.assistantId))}</p>
      </article>`;
    }).join('') || '<p class="muted">No coaches on this tour yet.</p>';
  };
  group.add(onSnapshot(data.coachesCol(t), (snap) => {
    snap.docChanges().forEach((ch) => {
      if (ch.type === 'removed') { coaches.delete(ch.doc.id); return; }
      if (!coaches.has(ch.doc.id)) {
        group.add(onSnapshot(data.stopsCol(t, ch.doc.id), (ss) => { stops.set(ch.doc.id, ss.docs.map((d) => ({ id: d.id, ...d.data() }))); draw(); }));
      }
      coaches.set(ch.doc.id, { id: ch.doc.id, ...ch.doc.data() });
    });
    draw();
  }));
}

// ---------- Map ----------
// One pin per coach that has shared its location. Pins fade if not updated for 5 minutes.
function renderMap() {
  pane().innerHTML = `<div id="map"></div><p class="muted">Locations come from couriers' phones while Tour Connect is open on them.
    A faded pin has not updated for over 5 minutes.</p>`;
  const map = L.map('map').setView([53.545, -2.0], 12); // Saddleworth
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  }).addTo(map);
  paneSubs.add(() => map.remove());
  const markers = new Map();
  let fitted = false;
  const groups = subscriptions();
  paneSubs.add(() => groups.clear());
  paneSubs.add(onSnapshot(query(collection(db, 'tours'), where('status', '==', 'live')), (snap) => {
    groups.clear();
    snap.docs.forEach((t) => groups.add(onSnapshot(data.coachesCol(t.id), (cs) => {
      cs.docs.forEach((d) => {
        const c = d.data();
        const l = c.lastLocation;
        if (!l?.lat) return;
        const stale = !l.at?.toMillis || Date.now() - l.at.toMillis() > 300_000;
        const icon = L.divIcon({ className: '', html: `<div class="coach-pin ${esc(c.status).replace(' ', '-')} ${stale ? 'stale' : ''}">🚌 ${esc(c.name)}</div>`, iconAnchor: [20, 12] });
        const popup = `<b>${esc(c.name)}</b> · ${esc(c.status)}<br>${c.statusNote ? `${esc(c.statusNote)}<br>` : ''}Seen ${ago(l.at)} via ${esc(l.byName)}<br>Headcount ${c.headcount ?? 0}`;
        const key = `${t.id}/${d.id}`;
        if (markers.has(key)) markers.get(key).setLatLng([l.lat, l.lng]).setIcon(icon).setPopupContent(popup);
        else markers.set(key, L.marker([l.lat, l.lng], { icon }).addTo(map).bindPopup(popup));
      });
      if (!fitted && markers.size) {
        fitted = true;
        map.fitBounds(L.featureGroup([...markers.values()]).getBounds().pad(0.3), { maxZoom: 14 });
      }
    })));
  }));
}

// ---------- Messages ----------
// Live tours: one chat per coach plus the broadcast. Courier-to-courier chats are not shown here.
function renderMessages() {
  pane().innerHTML = '<p class="muted">Loading…</p>';
  const groups = subscriptions();
  paneSubs.add(() => groups.clear());
  paneSubs.add(onSnapshot(query(collection(db, 'tours'), where('status', '==', 'live')), (snap) => {
    groups.clear();
    if (snap.empty) { pane().innerHTML = '<div class="card"><h2>No live tours</h2><p>Messages open when a tour starts. Past messages are under Tours.</p></div>'; return; }
    pane().innerHTML = snap.docs.map((t) => `
      <h2>${esc(t.data().name)}</h2>
      <form class="card" data-bc="${t.id}"><h3>Message all coaches</h3>
        <input name="text" required maxlength="500" placeholder="e.g. Results at 22:00, all coaches back to Uppermill" />
        <button class="btn">Send to everyone</button>
        <p class="muted" id="bc-last-${t.id}"></p></form>
      <div class="card chat-list" id="cl-${t.id}"></div>`).join('');
    snap.docs.forEach((t) => {
      const tid = t.id;
      $(`[data-bc="${tid}"]`).onsubmit = (e) => {
        e.preventDefault();
        data.sendMessage(me, tid, data.BROADCAST, e.target.text.value.trim()).catch(fail);
        toast('Sent to all coaches');
        e.target.reset();
      };
      let couriersOnTour = 0;
      groups.add(onSnapshot(query(collection(db, 'staff'), where('assignment.tourId', '==', tid)), (s2) => { couriersOnTour = s2.size; }));
      groups.add(watchUnread(me, tid, data.BROADCAST, (n, msgs) => {
        const last = msgs[msgs.length - 1];
        const el = $(`#bc-last-${tid}`);
        if (!el) return;
        el.innerHTML = last ? `Last: "${esc(last.text)}" · seen by ${Math.max(0, (last.readBy?.length || 1) - 1)} of ${couriersOnTour} couriers
          · <button class="link" type="button" data-open-bc>See all</button>` : '';
        $('[data-open-bc]', el)?.addEventListener('click', () => go('thread', { t: tid, chat: data.BROADCAST, title: 'Messages to all coaches', showReads: true, audience: couriersOnTour }));
      }));
      const unread = {};
      let coachList = [];
      const drawList = () => {
        const el = $(`#cl-${tid}`);
        if (!el) return;
        el.innerHTML = coachList.map((c) => {
          const id = data.coachChatId(c.id);
          return `<button data-chat="${id}" data-title="${esc(c.name)}"><span><strong>${esc(c.name)}</strong>
            <small>${esc([c.leadId, c.altLeadId, c.assistantId].filter(Boolean).map(nameOf).join(', ') || 'No couriers yet')}</small></span>
            ${unread[id] ? `<b class="badge">${unread[id]}</b>` : ''}</button>`;
        }).join('') || '<p class="muted">No coaches yet.</p>';
        el.querySelectorAll('[data-chat]').forEach((b) => (b.onclick = () => go('thread', { t: tid, chat: b.dataset.chat, title: b.dataset.title })));
      };
      const watched = new Set();
      groups.add(onSnapshot(data.coachesCol(tid), (cs) => {
        coachList = cs.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
        coachList.forEach((c) => {
          const id = data.coachChatId(c.id);
          if (watched.has(id)) return;
          watched.add(id);
          groups.add(watchUnread(me, tid, id, (n) => { unread[id] = n; drawList(); }));
        });
        drawList();
      }));
    });
  }));
}

function renderThread({ t, chat, title, showReads, audience, back = 'messages', readOnly = false }) {
  paneSubs.add(openThread(pane(), { me, t, chat, title, showReads, audience, canSend: !readOnly,
    quick: chat === data.BROADCAST || readOnly ? [] : ['Thanks', 'Call me when you can', 'Noted'],
    onBack: () => go(back.tab || back, back.arg) }));
}

// Every conversation from a finished tour, including courier-to-courier chats.
function renderHistory(t) {
  pane().innerHTML = '<p class="muted">Loading…</p>';
  paneSubs.add(onSnapshot(collection(db, 'tours', t, 'chats'), (snap) => {
    const label = (c) => c.type === 'broadcast' ? 'Messages to all coaches'
      : c.type === 'coach' ? `${c.name || 'Coach'} chat` : `Couriers: ${c.members.map(nameOf).join(' and ')}`;
    pane().innerHTML = `<button class="link" id="back">← Back to tour</button>
      <div class="card chat-list">${snap.docs.map((d) => `<button data-chat="${d.id}" data-title="${esc(label(d.data()))}"><span><strong>${esc(label(d.data()))}</strong></span></button>`).join('') || '<p class="muted">No messages.</p>'}</div>`;
    $('#back').onclick = () => go('tour', t);
    $$('[data-chat]').forEach((b) => (b.onclick = () => go('thread', { t, chat: b.dataset.chat, title: b.dataset.title, readOnly: true, back: { tab: 'history', arg: t } })));
  }, () => { pane().innerHTML = '<div class="card"><p>Courier-to-courier messages can be viewed once the tour is archived.</p></div>'; }));
}

// ---------- Tours list ----------
function renderTours() {
  pane().innerHTML = `
    <form class="card" id="new-tour">
      <h2>New tour</h2>
      <label for="tn">Tour name</label><input id="tn" required placeholder="Whit Friday 2027" />
      <label for="td">Start date</label><input id="td" type="date" required />
      <button class="btn" type="submit">Create tour</button>
    </form>
    <input id="tour-search" type="search" placeholder="Search tours" aria-label="Search tours" />
    <div id="tour-list"></div>`;
  $('#new-tour').onsubmit = async (e) => {
    e.preventDefault();
    const id = await data.createTour($('#tn').value.trim(), $('#td').value);
    go('tour', id);
  };
  let tours = [];
  const drawList = () => {
    const q = ($('#tour-search')?.value || '').toLowerCase();
    $('#tour-list').innerHTML = tours.filter((d) => `${d.data().name} ${d.data().startDate} ${d.data().status}`.toLowerCase().includes(q)).map((d) => {
      const t = d.data();
      return `<button class="card row-link" data-id="${d.id}"><strong>${esc(t.name)}</strong>
        <span class="pill">${esc(t.status)}</span><span class="muted">${esc(t.startDate)}</span></button>`;
    }).join('') || '<p class="muted">No tours found.</p>';
    $$('#tour-list [data-id]').forEach((b) => (b.onclick = () => go('tour', b.dataset.id)));
  };
  $('#tour-search').oninput = drawList;
  paneSubs.add(onSnapshot(query(collection(db, 'tours'), orderBy('startDate', 'desc')), (snap) => { tours = snap.docs; drawList(); }));
}

// ---------- One tour: coaches, staff slots, itinerary ----------
function renderTour(t) {
  let tour = null;
  let coaches = [];
  pane().innerHTML = '<p class="muted">Loading tour…</p>';
  const draw = () => {
    if (!tour) return;
    const couriers = staffList.filter((s) => s.role === 'courier' && s.active);
    const items = tour.itinerary || [];
    pane().innerHTML = `
      <button class="link" id="back">← All tours</button>
      <div class="card">
        <h2>${esc(tour.name)} <span class="pill">${esc(tour.status)}</span></h2>
        <p class="muted">Starts ${esc(tour.startDate)}</p>
        ${tour.status === 'planned' ? '<button class="btn" id="start">Start tour (goes live to couriers)</button>' : ''}
        ${tour.status === 'live' ? '<button class="btn secondary" id="end">End tour and archive</button>' : ''}
        ${tour.status === 'archived' ? '<button class="btn secondary" id="history">Message history</button>' : ''}
        ${tour.status !== 'planned' ? `<div class="report-btns"><button class="btn small" id="pdf">Download PDF report</button>
          <button class="btn small secondary" id="csv">Download spreadsheet (CSV)</button></div>` : ''}
      </div>
      <div class="card">
        <h3>Coaches</h3>
        ${coaches.map((c) => `
          <div class="coach-edit" data-id="${c.id}">
            <strong>${esc(c.name)}</strong>
            ${data.ROLE_FIELDS.map(([f, label]) => `<label>${label}
              <select data-field="${f}"><option value="">— none —</option>
              ${couriers.map((s) => `<option value="${s.id}" ${c[f] === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
              </select></label>`).join('')}
            <label>Manifest / notes<textarea data-manifest rows="2">${esc(c.manifest)}</textarea></label>
            <button class="link danger" data-del>Remove coach</button>
          </div>`).join('') || '<p class="muted">No coaches yet.</p>'}
        <form id="add-coach" class="inline"><input id="cn" placeholder="Coach 1" required /><button class="btn small">Add coach</button></form>
      </div>
      <div class="card">
        <h3>Itinerary</h3>
        <table class="itin"><thead><tr><th>Day</th><th>Time</th><th>Activity</th><th>Location</th><th></th></tr></thead>
        <tbody>${items.map((i) => `<tr data-id="${i.id}">
          <td><input type="number" min="1" value="${i.day}" data-k="day" /></td>
          <td><input type="time" value="${esc(i.time)}" data-k="time" /></td>
          <td><input value="${esc(i.activity)}" data-k="activity" /></td>
          <td><input value="${esc(i.location)}" data-k="location" /></td>
          <td><button class="link danger" data-rm>✕</button></td></tr>`).join('')}</tbody></table>
        <button class="btn secondary small" id="add-stop">Add stop</button>
        <button class="btn" id="publish">Save and send to all coaches</button>
        <p class="muted">Ticks couriers have already made are kept when you change a stop.</p>
      </div>`;
    $('#back').onclick = () => go('tours');
    $('#history')?.addEventListener('click', () => go('history', t));
    const report = (kind) => async (e) => {
      e.target.disabled = true;
      const old = e.target.textContent;
      e.target.textContent = 'Preparing…';
      try {
        const r = await import('../report.js');
        await (kind === 'pdf' ? r.downloadPdf : r.downloadCsv)(t, staffList);
      } catch (err) { fail(err); }
      e.target.disabled = false;
      e.target.textContent = old;
    };
    $('#pdf')?.addEventListener('click', report('pdf'));
    $('#csv')?.addEventListener('click', report('csv'));
    $('#start')?.addEventListener('click', async () => { await data.setTourStatus(t, 'live'); toast('Tour is live. Couriers can now see it.'); });
    $('#end')?.addEventListener('click', () => confirmInline($('#end'), 'Tap again to end and archive', async () => { await data.archiveTour(t); toast('Tour archived. Couriers have been taken off it.'); }));
    $$('.coach-edit').forEach((row) => {
      const c = coaches.find((x) => x.id === row.dataset.id);
      const fresh = () => coaches.find((x) => x.id === c.id) || c;
      $$('select', row).forEach((sel) => (sel.onchange = () => data.assignCourier(t, fresh(), sel.dataset.field, sel.value).then(() => sel.blur()).catch(fail)));
      $('[data-manifest]', row).onchange = (e) => data.updateCoach(t, c.id, { manifest: e.target.value }).catch(fail);
      $('[data-del]', row).onclick = (e) => confirmInline(e.target, 'Tap again to remove', () => data.deleteCoach(t, c).catch(fail));
    });
    $('#add-coach').onsubmit = (e) => { e.preventDefault(); data.addCoach(t, $('#cn').value.trim()).catch(fail); };
    const readRows = () => $$('.itin tbody tr').map((tr) => ({
      id: tr.dataset.id,
      ...Object.fromEntries($$('[data-k]', tr).map((i) => [i.dataset.k, i.dataset.k === 'day' ? Number(i.value) || 1 : i.value.trim()]))
    }));
    $$('[data-rm]').forEach((b) => (b.onclick = () => { b.closest('tr').remove(); }));
    $('#add-stop').onclick = () => {
      const rows = readRows();
      const last = rows[rows.length - 1];
      tour.itinerary = [...rows, { id: crypto.randomUUID().slice(0, 8), day: last?.day || 1, time: '', activity: '', location: '' }];
      draw();
    };
    $('#publish').onclick = async () => {
      const rows = readRows().filter((r) => r.activity && r.time).sort(byTime);
      try {
        await data.saveItinerary(t, rows);
        await data.publishItinerary(t, rows, coaches.map((c) => c.id));
        toast(`Itinerary sent to ${coaches.length} coach${coaches.length === 1 ? '' : 'es'}.`);
      } catch (err) { fail(err); }
    };
  };
  const typing = () => pane().contains(document.activeElement) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
  paneSubs.add(onSnapshot(data.tourRef(t), (d) => {
    tour = { id: d.id, ...d.data() };
    tour.itinerary = [...(tour.itinerary || [])].sort(byTime);
    if (!typing()) draw();
  }));
  paneSubs.add(onSnapshot(data.coachesCol(t), (snap) => {
    coaches = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
    // Don't redraw while someone is typing in the itinerary.
    if (!typing()) draw();
  }));
}

// ---------- Staff ----------
function renderStaff() {
  if (current !== 'staff') return;
  const isAdmin = me.role === 'admin';
  pane().innerHTML = `
    <form class="card" id="new-courier">
      <h2>Add a courier</h2>
      <label for="sn">Name</label><input id="sn" required />
      <label for="sp">Mobile number</label><input id="sp" type="tel" />
      <button class="btn" type="submit">Create and get invite link</button>
      <div id="invite"></div>
    </form>
    <div class="card"><h2>Staff</h2>
      ${staffList.map((s) => `<div class="staff-row ${s.active ? '' : 'inactive'}">
        <div><strong>${esc(s.name)}</strong> <span class="pill">${esc(s.role)}</span>
          <div class="muted">${esc(s.phone || '')}${s.active ? '' : ' · access revoked'}</div></div>
        ${s.id !== me.uid && (s.role === 'courier' || isAdmin)
          ? `<button class="btn small ${s.active ? 'secondary' : ''}" data-toggle="${s.id}" data-active="${s.active}">${s.active ? 'Revoke' : 'Restore'}</button>` : ''}
      </div>`).join('')}
    </div>`;
  $('#new-courier').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', e.target);
    btn.disabled = true;
    const name = $('#sn').value.trim();
    const phone = $('#sp').value.trim();
    try {
      lastInvite = { name, phone, link: await data.createCourier(name, phone) };
      renderStaff();
    } catch (err) { fail(err); btn.disabled = false; }
  };
  drawInvite();
  $$('[data-toggle]').forEach((b) => (b.onclick = () => data.setStaffActive(b.dataset.toggle, b.dataset.active !== 'true').catch(fail)));
}

// The invite stays on screen after the staff list refreshes, until another courier is added.
let lastInvite = null;
function drawInvite() {
  if (!lastInvite) return;
  const { name, phone, link } = lastInvite;
  const intl = phone.replace(/\D/g, '').replace(/^0/, '44');
  const msg = encodeURIComponent(`Hi ${name}, here is your Tour Connect link. Open it on your phone and add it to your Home Screen: ${link}`);
  $('#invite').innerHTML = `<p><b>Invite link for ${esc(name)}</b> (send it only to them):</p>
    <input readonly value="${esc(link)}" id="inv" />
    <button type="button" class="btn small secondary" id="copy">Copy link</button>
    ${intl ? `<a class="btn small" href="https://wa.me/${intl}?text=${msg}" target="_blank" rel="noopener">Send by WhatsApp</a>` : ''}`;
  $('#copy').onclick = () => navigator.clipboard.writeText(link).then(() => toast('Link copied'), () => { $('#inv').select(); toast('Press and hold to copy'); });
}

// ---------- Contacts ----------
function renderContacts() {
  pane().innerHTML = `
    <form class="card" id="new-contact"><h2>Contacts couriers can call</h2>
      <label for="cn2">Name</label><input id="cn2" required />
      <label for="cr">Role</label><input id="cr" placeholder="Dispatch, hotel, coach company…" />
      <label for="cp">Phone</label><input id="cp" type="tel" required />
      <button class="btn">Add contact</button></form>
    <div class="card" id="contact-list"></div>`;
  $('#new-contact').onsubmit = (e) => {
    e.preventDefault();
    data.addContact($('#cn2').value.trim(), $('#cr').value.trim(), $('#cp').value.trim()).then(() => e.target.reset()).catch(fail);
  };
  paneSubs.add(onSnapshot(collection(db, 'contacts'), (snap) => {
    $('#contact-list').innerHTML = snap.docs.map((d) => `<div class="staff-row"><div><strong>${esc(d.data().name)}</strong>
      <div class="muted">${esc(d.data().role)} · ${esc(d.data().phone)}</div></div>
      <button class="link danger" data-id="${d.id}">Remove</button></div>`).join('') || '<p class="muted">No contacts yet.</p>';
    $$('#contact-list [data-id]').forEach((b) => (b.onclick = () => confirmInline(b, 'Tap again', () => data.deleteContact(b.dataset.id))));
  }));
}

// Two-tap confirm on the same button instead of a blocking dialog.
function confirmInline(btn, text, action) {
  if (btn.dataset.armed) { action(); return; }
  const old = btn.textContent;
  btn.dataset.armed = '1';
  btn.textContent = text;
  setTimeout(() => { delete btn.dataset.armed; btn.textContent = old; }, 3000);
}

function fail(err) {
  console.error(err);
  toast(err?.code === 'permission-denied' ? 'You do not have permission to do that.' : 'Something went wrong. Check your connection and try again.');
}

