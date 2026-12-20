// Security-rule tests. Run with: npm run test:rules  (starts the Firestore emulator)
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, updateDoc, addDoc, collection, deleteDoc, serverTimestamp, query, where, arrayUnion } from 'firebase/firestore';

let env;
const T = 'tour1';

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-tourconnect',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 }
  });
});
after(() => env.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const staff = {
      admin: { name: 'Matthew', role: 'admin', active: true },
      phil: { name: 'Phil', role: 'manager', active: true },
      ann: { name: 'Ann', role: 'courier', active: true, assignment: { tourId: T, coachId: 'c1' } },
      bob: { name: 'Bob', role: 'courier', active: true, assignment: { tourId: T, coachId: 'c2' } },
      gone: { name: 'Gone', role: 'courier', active: false, assignment: { tourId: T, coachId: 'c1' } }
    };
    for (const [id, s] of Object.entries(staff)) await setDoc(doc(db, 'staff', id), s);
    await setDoc(doc(db, 'tours', T), { name: 'Whit Friday', status: 'live', startDate: '2027-05-28' });
    await setDoc(doc(db, 'tours', T, 'coaches', 'c1'), { name: 'Coach 1', staffIds: ['ann', 'gone'], status: 'On time', statusNote: '', headcount: 0 });
    await setDoc(doc(db, 'tours', T, 'coaches', 'c2'), { name: 'Coach 2', staffIds: ['bob'], status: 'On time', statusNote: '', headcount: 0 });
    await setDoc(doc(db, 'tours', T, 'coaches', 'c1', 'stops', 's1'), { day: 1, time: '08:00', activity: 'Pickup', location: 'Hotel', done: null });
    await setDoc(doc(db, 'tours', T, 'chats', 'direct1'), { type: 'direct', members: ['ann', 'bob'] });
    await setDoc(doc(db, 'tours', T, 'chats', 'coach-c1'), { type: 'coach', coachId: 'c1', members: ['ann'] });
    await setDoc(doc(db, 'tours', T, 'chats', 'broadcast'), { type: 'broadcast', members: [] });
    await setDoc(doc(db, 'tours', T, 'chats', 'broadcast', 'messages', 'b1'), { senderId: 'phil', text: 'All back by 10', readBy: ['phil'] });
    await setDoc(doc(db, 'tours', T, 'chats', 'direct1', 'messages', 'm1'), { senderId: 'ann', text: 'hi' });
  });
});

const as = (uid) => env.authenticatedContext(uid).firestore();
const stop = (db) => doc(db, 'tours', T, 'coaches', 'c1', 'stops', 's1');
const tick = (uid) => ({ done: { by: uid, byName: 'x', at: serverTimestamp() }, doneNote: '', updatedBy: uid, updatedAt: serverTimestamp() });

test('signed-out users can read nothing', async () => {
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'tours', T)));
});

test('managers create tours; couriers cannot', async () => {
  await assertSucceeds(addDoc(collection(as('phil'), 'tours'), { name: 'New', status: 'planned' }));
  await assertFails(addDoc(collection(as('ann'), 'tours'), { name: 'New', status: 'planned' }));
});

test('a courier sees only their own coach', async () => {
  await assertSucceeds(getDoc(doc(as('ann'), 'tours', T, 'coaches', 'c1')));
  await assertSucceeds(getDoc(stop(as('ann'))));
  await assertFails(getDoc(doc(as('ann'), 'tours', T, 'coaches', 'c2')));
  await assertFails(getDoc(stop(as('bob'))));
});

test('a courier can tick a stop, stamped with their own id', async () => {
  await assertSucceeds(updateDoc(stop(as('ann')), tick('ann')));
  await assertFails(updateDoc(stop(as('ann')), { ...tick('ann'), updatedBy: 'bob' }));
});

test('a courier cannot change the itinerary itself', async () => {
  await assertFails(updateDoc(stop(as('ann')), { ...tick('ann'), time: '09:00' }));
  await assertFails(deleteDoc(stop(as('ann'))));
});

test('a courier can set status and headcount but not rename the coach', async () => {
  const c = doc(as('ann'), 'tours', T, 'coaches', 'c1');
  await assertSucceeds(updateDoc(c, { status: 'Delayed', statusNote: 'M62', headcount: 48, updatedBy: 'ann', updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(c, { name: 'Mine', updatedBy: 'ann', updatedAt: serverTimestamp() }));
});

test('nothing can be ticked before the tour is live', async () => {
  await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'tours', T), { status: 'planned' }));
  await assertFails(updateDoc(stop(as('ann')), tick('ann')));
});

test('a revoked courier loses access immediately', async () => {
  await assertFails(getDoc(stop(as('gone'))));
  await assertFails(updateDoc(stop(as('gone')), tick('gone')));
});

test('only the admin can make or change managers', async () => {
  await assertFails(setDoc(doc(as('phil'), 'staff', 'new'), { name: 'X', role: 'manager', active: true }));
  await assertSucceeds(setDoc(doc(as('phil'), 'staff', 'new'), { name: 'X', role: 'courier', active: true }));
  await assertSucceeds(setDoc(doc(as('admin'), 'staff', 'new2'), { name: 'Y', role: 'manager', active: true }));
  await assertFails(updateDoc(doc(as('ann'), 'staff', 'ann'), { role: 'admin' }));
});

test('the event log is append-only', async () => {
  const ref = await assertSucceeds(addDoc(collection(as('ann'), 'tours', T, 'events'), { by: 'ann', text: 'done' }));
  await assertFails(deleteDoc(doc(as('phil'), 'tours', T, 'events', ref.id)));
  await assertFails(getDoc(doc(as('ann'), 'tours', T, 'events', ref.id)));
});

test('courier-to-courier chats: members only while live, managers after archiving', async () => {
  const m = (db) => doc(db, 'tours', T, 'chats', 'direct1', 'messages', 'm1');
  await assertSucceeds(getDoc(m(as('bob'))));
  await assertFails(getDoc(m(as('phil'))));
  await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'tours', T), { status: 'archived' }));
  await assertSucceeds(getDoc(m(as('phil'))));
});

const msg = (uid, text = 'hello') => ({ senderId: uid, senderName: uid, text, sentAt: serverTimestamp(), readBy: [uid] });
const msgs = (db, chat) => collection(db, 'tours', T, 'chats', chat, 'messages');

test('coach chat: its couriers and managers can talk; other couriers cannot', async () => {
  await assertSucceeds(addDoc(msgs(as('ann'), 'coach-c1'), msg('ann')));
  await assertSucceeds(addDoc(msgs(as('phil'), 'coach-c1'), msg('phil')));
  await assertFails(addDoc(msgs(as('bob'), 'coach-c1'), msg('bob')));
  await assertFails(getDocs(msgs(as('bob'), 'coach-c1')));
  await assertSucceeds(getDocs(msgs(as('phil'), 'coach-c1')));
});

test('messages cannot be sent as someone else', async () => {
  await assertFails(addDoc(msgs(as('ann'), 'coach-c1'), { ...msg('ann'), senderId: 'phil' }));
});

test('broadcasts: everyone reads, only managers send, couriers acknowledge only themselves', async () => {
  await assertSucceeds(getDocs(msgs(as('bob'), 'broadcast')));
  await assertFails(addDoc(msgs(as('bob'), 'broadcast'), msg('bob')));
  await assertSucceeds(addDoc(msgs(as('phil'), 'broadcast'), msg('phil')));
  const b1 = (db) => doc(db, 'tours', T, 'chats', 'broadcast', 'messages', 'b1');
  await assertSucceeds(updateDoc(b1(as('bob')), { readBy: arrayUnion('bob') }));
  await assertFails(updateDoc(b1(as('ann')), { readBy: arrayUnion('carl') }));
  await assertFails(updateDoc(b1(as('ann')), { text: 'changed' }));
});

test('couriers can start a private chat with another courier and list their own chats', async () => {
  await assertSucceeds(getDoc(doc(as('ann'), 'tours', T, 'chats', 'dm-ann-carl')));
  await assertSucceeds(setDoc(doc(as('ann'), 'tours', T, 'chats', 'dm-ann-carl'), { type: 'direct', members: ['ann', 'carl'] }));
  await assertFails(setDoc(doc(as('ann'), 'tours', T, 'chats', 'dm-bob-carl'), { type: 'direct', members: ['bob', 'carl'] }));
  await assertSucceeds(getDocs(query(collection(as('ann'), 'tours', T, 'chats'), where('members', 'array-contains', 'ann'))));
  await assertFails(addDoc(msgs(as('phil'), 'direct1'), msg('phil')));
});

test('no messages once the tour is archived', async () => {
  await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'tours', T), { status: 'archived' }));
  await assertFails(addDoc(msgs(as('ann'), 'coach-c1'), msg('ann')));
});

test('couriers can share their own coach location, not another coach', async () => {
  const where_ = { lat: 53.5, lng: -2.0, accuracy: 10, by: 'ann', byName: 'Ann', at: serverTimestamp() };
  await assertSucceeds(updateDoc(doc(as('ann'), 'tours', T, 'coaches', 'c1'), { lastLocation: where_, updatedBy: 'ann', updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(as('ann'), 'tours', T, 'coaches', 'c2'), { lastLocation: where_, updatedBy: 'ann', updatedAt: serverTimestamp() }));
});
