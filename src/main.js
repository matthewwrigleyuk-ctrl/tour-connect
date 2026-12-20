import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { auth, db } from './firebase.js';
import { hasPin, setPin, checkPin, failCount, clearLock } from './lock.js';

const app = document.getElementById('app');
const MAX_PIN_FAILS = 5;
let unlocked = false;
let stopStaffWatch = null;

const h = (html) => { app.innerHTML = html; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function showLogin(message = '') {
  h(`
    <form class="card" id="login">
      <h2>Sign in</h2>
      <p class="muted">Managers sign in with email and password. Couriers open the invite link sent to them.</p>
      <label for="email">Email</label>
      <input id="email" type="email" autocomplete="username" required />
      <label for="pw">Password</label>
      <input id="pw" type="password" autocomplete="current-password" required />
      <button class="btn" type="submit">Sign in</button>
      <p class="error" id="err">${esc(message)}</p>
    </form>`);
  document.getElementById('login').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await signInWithEmailAndPassword(auth, e.target.email.value.trim(), e.target.pw.value);
    } catch {
      document.getElementById('err').textContent = 'Email or password not recognised.';
    }
  });
}

function pinPad(title, onComplete) {
  let entry = '';
  h(`
    <div class="card" style="text-align:center">
      <h2>${esc(title)}</h2>
      <div class="pin">${'<span></span>'.repeat(4)}</div>
      <div class="keypad">
        ${[1, 2, 3, 4, 5, 6, 7, 8, 9, '', 0, '⌫'].map((k) => k === '' ? '<span></span>' : `<button data-k="${k}">${k}</button>`).join('')}
      </div>
      <p class="error" id="err"></p>
    </div>`);
  const dots = [...app.querySelectorAll('.pin span')];
  app.querySelector('.keypad').addEventListener('click', async (e) => {
    const k = e.target.dataset?.k;
    if (k === undefined) return;
    entry = k === '⌫' ? entry.slice(0, -1) : (entry + k).slice(0, 4);
    dots.forEach((d, i) => d.classList.toggle('on', i < entry.length));
    if (entry.length === 4) {
      const pin = entry;
      entry = '';
      await onComplete(pin, (msg) => {
        dots.forEach((d) => d.classList.remove('on'));
        document.getElementById('err').textContent = msg;
      });
    }
  });
}

function requirePin(staff, next) {
  if (unlocked) return next();
  if (!hasPin()) {
    return pinPad('Choose a 4-digit PIN', async (first) => {
      pinPad('Enter the same PIN again', async (second, fail) => {
        if (first !== second) return fail('PINs did not match. Start again.') || setTimeout(() => requirePin(staff, next), 1200);
        await setPin(first);
        unlocked = true;
        next();
      });
    });
  }
  pinPad(`Hello ${staff.name.split(' ')[0]}, enter your PIN`, async (pin, fail) => {
    if (await checkPin(pin)) { unlocked = true; return next(); }
    if (failCount() >= MAX_PIN_FAILS) {
      clearLock();
      await signOut(auth);
      return showLogin('Too many wrong PINs. Ask a manager to send you a new invite.');
    }
    fail(`Wrong PIN. ${MAX_PIN_FAILS - failCount()} tries left.`);
  });
}

function showManager(staff) {
  h(`
    <div class="card">
      <h2>Coordinator desk</h2>
      <p>Signed in as ${esc(staff.name)} (${esc(staff.role)}).</p>
      <p class="muted">Live board, map, tour builder, staff, messages and reports arrive in step 3.</p>
      <button class="btn secondary" id="out">Sign out</button>
    </div>`);
  document.getElementById('out').onclick = () => signOut(auth);
}

function showCourier(staff) {
  h(`
    <div class="card">
      <h2>Next stop</h2>
      <p>Hello ${esc(staff.name)}.</p>
      <p class="muted">Your coach's itinerary, Done button, headcount, status and messages arrive in step 3.</p>
    </div>`);
}

onAuthStateChanged(auth, (user) => {
  stopStaffWatch?.();
  unlocked = false;
  if (!user) return showLogin();
  h('<p class="muted">Loading…</p>');
  // Watch the staff record so a revoke signs the person out straight away.
  stopStaffWatch = onSnapshot(doc(db, 'staff', user.uid), async (snap) => {
    const staff = snap.data();
    if (!staff || !staff.active) {
      clearLock();
      await signOut(auth);
      return showLogin('This account is not active. Contact Champion Brass.');
    }
    if (staff.role === 'courier') requirePin(staff, () => showCourier(staff));
    else showManager(staff);
  }, () => showLogin('Could not load your account. Check your connection.'));
});
