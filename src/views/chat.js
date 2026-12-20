import { onSnapshot, query, orderBy, limitToLast } from 'firebase/firestore';
import { esc, $, hhmm, toast } from '../ui.js';
import * as data from '../data.js';

// Watches every message in a chat and reports how many are unread for this person.
export function watchUnread(me, t, chat, onCount) {
  return onSnapshot(query(data.messagesCol(t, chat), orderBy('sentAt'), limitToLast(100)), (snap) => {
    const seen = data.lastSeen(t, chat);
    onCount(snap.docs.filter((d) => {
      const m = d.data();
      return m.senderId !== me.uid && (m.sentAt?.toMillis?.() ?? Date.now()) > seen;
    }).length, snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, () => onCount(0, []));
}

// Draws one conversation into `el`. Returns a function that stops listening.
export function openThread(el, { me, t, chat, title, canSend = true, quick = [], onBack, showReads = false, audience = 0 }) {
  el.innerHTML = `
    <div class="thread">
      <div class="thread-head">${onBack ? '<button class="link" id="tback">← Back</button>' : ''}<strong>${esc(title)}</strong></div>
      <ol class="msgs" id="msgs"><li class="muted">Loading…</li></ol>
      ${canSend ? `
        ${quick.length ? `<div class="quick">${quick.map((q) => `<button type="button" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>` : ''}
        <form class="compose" id="compose"><input id="msg" autocomplete="off" placeholder="Type a message" maxlength="1000" />
        <button class="btn small" type="submit">Send</button></form>` : ''}
    </div>`;
  if (onBack) $('#tback', el).onclick = onBack;
  const send = (text) => {
    if (!text.trim()) return;
    data.sendMessage(me, t, chat, text.trim()).catch((err) => {
      console.error(err);
      toast(err?.code === 'permission-denied' ? 'Messages can only be sent while the tour is live.' : 'Message not sent. Try again.');
    });
  };
  $('#compose', el)?.addEventListener('submit', (e) => { e.preventDefault(); send($('#msg', el).value); $('#msg', el).value = ''; });
  el.querySelectorAll('[data-q]').forEach((b) => (b.onclick = () => send(b.dataset.q)));
  data.markSeen(t, chat);
  return onSnapshot(query(data.messagesCol(t, chat), orderBy('sentAt'), limitToLast(200)), (snap) => {
    const list = $('#msgs', el);
    if (!list) return;
    data.markSeen(t, chat);
    list.innerHTML = snap.docs.map((d) => {
      const m = d.data();
      const mine = m.senderId === me.uid;
      const reads = showReads ? `<small class="reads">Seen by ${Math.max(0, (m.readBy?.length || 1) - 1)}${audience ? ` of ${audience}` : ''}</small>` : '';
      return `<li class="${mine ? 'mine' : ''}"><small>${mine ? 'You' : esc(m.senderName)} · ${m.sentAt ? hhmm(m.sentAt) : 'sending…'}</small>
        <p>${esc(m.text)}</p>${reads}</li>`;
    }).join('') || '<li class="muted">No messages yet.</li>';
    list.scrollTop = list.scrollHeight;
    list.lastElementChild?.scrollIntoView({ block: 'end' });
  }, (err) => { console.error(err); $('#msgs', el).innerHTML = '<li class="muted">Messages could not be loaded.</li>'; });
}
