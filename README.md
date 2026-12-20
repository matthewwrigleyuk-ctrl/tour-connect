# Tour Connect v2

A private phone app for Champion Brass couriers and managers. It is installable from the browser (a PWA) and runs on Firebase (project `tourconnect-f8ed3`).

Spec: https://claude.ai/artifact/AMCSDUTEBgL3FJAvMKvysZ

## Stack
- Vite + vanilla JS, built as a PWA with `vite-plugin-pwa`.
- Firebase Auth (email/password), Firestore with an offline cache, and Firebase Hosting. All of these work on the free Spark plan.
- `firestore.rules` enforces roles (admin / manager / courier). Couriers see only the coaches they're assigned to. Setting `staff/{uid}.active = false` revokes access immediately.

## Sign-in model
- Managers use email and password.
- Couriers get an invite link that signs them in once on their phone. After that, the app is locked with a 4-digit PIN (stored as a salted hash on the phone), or with fingerprint or face unlock.
- Five wrong PINs sign the courier out, and a manager has to reissue the invite.

## Run locally
    npm install
    npm run dev

## Deploy
    npm install -g firebase-tools
    firebase login
    npm run deploy

## First-time setup
1. In the Firebase console, turn on Authentication (Email/Password) and create Firestore in `europe-west2`.
2. Paste the web app config into `src/firebase.js`.
3. Create the admin user in Authentication. Then, in Firestore, add `staff/{that uid}` = `{ name, role: "admin", active: true }`.

## Testing
- `npm run test:rules` runs the security-rule tests on the Firestore emulator. It needs Java 25 or newer.
- `npm run emulators` together with `npm run dev:emulators` runs the whole app against local emulators, so nothing touches the live project.
