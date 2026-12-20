import {
  collection, doc, addDoc, setDoc, updateDoc, deleteDoc, getDocs, writeBatch,
  serverTimestamp, arrayUnion, arrayRemove
} from 'firebase/firestore';
import { initializeApp } from 'firebase/app';
import { getAuth, createUserWithEmailAndPassword, signOut, connectAuthEmulator } from 'firebase/auth';
import { db, firebaseConfig } from './firebase.js';

export const COACH_STATUSES = ['On time', 'Delayed', 'Problem'];
export const ROLE_FIELDS = [['leadId', 'Lead'], ['altLeadId', 'Alt lead'], ['assistantId', 'Assistant']];

export const tourRef = (t) => doc(db, 'tours', t);
export const coachesCol = (t) => collection(db, 'tours', t, 'coaches');
export const coachRef = (t, c) => doc(db, 'tours', t, 'coaches', c);
export const stopsCol = (t, c) => collection(db, 'tours', t, 'coaches', c, 'stops');
export const stopRef = (t, c, s) => doc(db, 'tours', t, 'coaches', c, 'stops', s);
export const eventsCol = (t) => collection(db, 'tours', t, 'events');

const stamp = (me) => ({ updatedBy: me.uid, updatedAt: serverTimestamp() });

export function logEvent(me, tourId, coachId, type, text) {
  return addDoc(eventsCol(tourId), { type, coachId: coachId || null, text, by: me.uid, byName: me.name, at: serverTimestamp() });
}

// ---------- Tours ----------
export async function createTour(name, startDate) {
  const ref = await addDoc(collection(db, 'tours'), { name, startDate, status: 'planned', itinerary: [], createdAt: serverTimestamp() });
  return ref.id;
}

export const setTourStatus = (t, status) => updateDoc(tourRef(t), { status, [`${status}At`]: serverTimestamp() });
export const saveItinerary = (t, itinerary) => updateDoc(tourRef(t), { itinerary });

// Copies the tour itinerary to every coach. Stops keep their ids, so ticks already made are kept.
export async function publishItinerary(t, itinerary, coachIds) {
  const batch = writeBatch(db);
  for (const c of coachIds) {
    const existing = await getDocs(stopsCol(t, c));
    const keep = new Set(itinerary.map((i) => i.id));
    existing.forEach((d) => { if (!keep.has(d.id)) batch.delete(d.ref); });
    for (const i of itinerary) {
      batch.set(stopRef(t, c, i.id), { day: Number(i.day), time: i.time, activity: i.activity, location: i.location || '' }, { merge: true });
    }
  }
  await batch.commit();
}

// ---------- Coaches ----------
export const addCoach = (t, name) => addDoc(coachesCol(t), {
  name, leadId: null, altLeadId: null, assistantId: null, staffIds: [],
  status: 'On time', statusNote: '', headcount: 0, manifest: '', updatedAt: serverTimestamp()
});

export async function deleteCoach(t, coach) {
  const batch = writeBatch(db);
  for (const uid of coach.staffIds || []) batch.update(doc(db, 'staff', uid), { assignment: null });
  (await getDocs(stopsCol(t, coach.id))).forEach((d) => batch.delete(d.ref));
  batch.delete(coachRef(t, coach.id));
  await batch.commit();
}

// Puts a courier in one of the three slots, and keeps staffIds and the courier's assignment in step.
export async function assignCourier(t, coach, field, uid) {
  const batch = writeBatch(db);
  const previous = coach[field];
  const slots = { leadId: coach.leadId, altLeadId: coach.altLeadId, assistantId: coach.assistantId, [field]: uid || null };
  const staffIds = [...new Set(Object.values(slots).filter(Boolean))];
  batch.update(coachRef(t, coach.id), { [field]: uid || null, staffIds });
  if (previous && !staffIds.includes(previous)) batch.update(doc(db, 'staff', previous), { assignment: null });
  if (uid) batch.update(doc(db, 'staff', uid), { assignment: { tourId: t, coachId: coach.id } });
  await batch.commit();
}

export const updateCoach = (t, c, fields) => updateDoc(coachRef(t, c), fields);

// ---------- Courier actions (rules only allow these fields) ----------
// These return the write promise without waiting: offline, Firestore applies the change on the
// phone at once and only resolves when it reaches the server, so screens must not await them.
function courierWrite(me, t, c, ref, fields, type, text) {
  logEvent(me, t, c, type, text).catch(() => {});
  return updateDoc(ref, { ...fields, ...stamp(me) });
}

export const markDone = (me, t, c, stop, note = '') => courierWrite(me, t, c, stopRef(t, c, stop.id),
  { done: { by: me.uid, byName: me.name, at: serverTimestamp() }, doneNote: note }, 'done', `${stop.time} ${stop.activity} done`);

export const undoDone = (me, t, c, stop) => courierWrite(me, t, c, stopRef(t, c, stop.id),
  { done: null, doneNote: '' }, 'undo', `${stop.time} ${stop.activity} un-ticked`);

export const setHeadcount = (me, t, c, headcount) => courierWrite(me, t, c, coachRef(t, c),
  { headcount }, 'headcount', `Headcount confirmed: ${headcount}`);

export const setCoachStatus = (me, t, c, status, statusNote) => courierWrite(me, t, c, coachRef(t, c),
  { status, statusNote }, 'status', `Status: ${status}${statusNote ? ` (${statusNote})` : ''}`);

// ---------- Staff ----------
// Creates a courier's sign-in without signing the manager out, using a second Firebase app instance.
export async function createCourier(name, phone) {
  const secondary = initializeApp(firebaseConfig, `invite-${Date.now()}`);
  const auth2 = getAuth(secondary);
  if (import.meta.env.VITE_EMULATORS) connectAuthEmulator(auth2, 'http://127.0.0.1:9099', { disableWarnings: true });
  const email = `courier-${crypto.randomUUID().slice(0, 12)}@tourconnect.invalid`;
  const key = [...crypto.getRandomValues(new Uint8Array(18))].map((b) => b.toString(36).padStart(2, '0')).join('');
  const cred = await createUserWithEmailAndPassword(auth2, email, key);
  await signOut(auth2);
  await setDoc(doc(db, 'staff', cred.user.uid), { name, phone: phone || '', role: 'courier', active: true, assignment: null, inviteEmail: email, createdAt: serverTimestamp() });
  return inviteLink(email, key);
}

export function inviteLink(email, key) {
  return `${location.origin}/#join?e=${encodeURIComponent(email)}&k=${encodeURIComponent(key)}`;
}

export const setStaffActive = (uid, active) => updateDoc(doc(db, 'staff', uid), { active });
export const updateStaff = (uid, fields) => updateDoc(doc(db, 'staff', uid), fields);

// ---------- Contacts ----------
export const addContact = (name, role, phone) => addDoc(collection(db, 'contacts'), { name, role, phone });
export const deleteContact = (id) => deleteDoc(doc(db, 'contacts', id));

export { arrayUnion, arrayRemove };
