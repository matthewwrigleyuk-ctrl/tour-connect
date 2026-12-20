// Location sharing for a courier's phone. Works while the app is open on screen:
// browsers stop location in the background, so we keep the screen awake while sharing.
import * as data from './data.js';

const INTERVAL_MS = 30_000;
const KEY = 'tc.sharing';
let watchId = null;
let wakeLock = null;
let lastSent = 0;
let listener = () => {};

export const isSharing = () => watchId !== null;
export const wantsSharing = () => localStorage.getItem(KEY) === '1';
export const onSharingChange = (fn) => { listener = fn; };

async function keepAwake() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not supported or refused */ }
}

// The wake lock is dropped whenever the app goes to the background; take it again on return.
document.addEventListener('visibilitychange', () => {
  if (isSharing() && document.visibilityState === 'visible') keepAwake();
});

export function startSharing(me) {
  if (!('geolocation' in navigator)) return Promise.reject(new Error('unsupported'));
  if (isSharing()) return Promise.resolve();
  const { tourId, coachId } = me.assignment;
  return new Promise((resolve, reject) => {
    let first = true;
    watchId = navigator.geolocation.watchPosition((pos) => {
      if (first) { first = false; localStorage.setItem(KEY, '1'); keepAwake(); listener(true); resolve(); }
      if (Date.now() - lastSent < INTERVAL_MS) return;
      lastSent = Date.now();
      data.shareLocation(me, tourId, coachId, pos).catch((err) => console.warn('location not sent', err));
    }, (err) => {
      if (first) { stopSharing(); reject(err); }
    }, { enableHighAccuracy: true, maximumAge: 15_000, timeout: 30_000 });
  });
}

export function stopSharing() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  lastSent = 0;
  localStorage.removeItem(KEY);
  wakeLock?.release?.().catch(() => {});
  wakeLock = null;
  listener(false);
}
