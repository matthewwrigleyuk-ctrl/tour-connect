// Local app lock: a 4-digit PIN (stored only as a salted hash on this phone),
// optionally replaced by the phone's fingerprint / face unlock via WebAuthn.
const KEY = 'tc.lock';

async function hash(pin, salt) {
  const data = new TextEncoder().encode(`${salt}:${pin}`);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return btoa(String.fromCharCode(...new Uint8Array(buf)));
}

export function hasPin() { return !!localStorage.getItem(KEY); }

export async function setPin(pin) {
  const salt = crypto.randomUUID();
  localStorage.setItem(KEY, JSON.stringify({ salt, hash: await hash(pin, salt), fails: 0 }));
}

export async function checkPin(pin) {
  const rec = JSON.parse(localStorage.getItem(KEY) || 'null');
  if (!rec) return false;
  const ok = (await hash(pin, rec.salt)) === rec.hash;
  rec.fails = ok ? 0 : rec.fails + 1;
  localStorage.setItem(KEY, JSON.stringify(rec));
  return ok;
}

export function failCount() { return JSON.parse(localStorage.getItem(KEY) || '{"fails":0}').fails; }
export function clearLock() { localStorage.removeItem(KEY); }

export async function biometricAvailable() {
  return !!(window.PublicKeyCredential
    && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.());
}
