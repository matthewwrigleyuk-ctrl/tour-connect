import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, connectFirestoreEmulator } from 'firebase/firestore';

// Web app config from Firebase console > Project settings > Your apps.
// These values identify the project; they are not secrets. Access is enforced by firestore.rules.
export const firebaseConfig = {
  apiKey: 'AIzaSyDXWPJjzOZdbIO5Eo4-KgEsPcR64g2SJZM',
  authDomain: 'tourconnect-f8ed3.firebaseapp.com',
  projectId: 'tourconnect-f8ed3',
  storageBucket: 'tourconnect-f8ed3.firebasestorage.app',
  messagingSenderId: '487245096896',
  appId: '1:487245096896:web:3be47f0cdd59b76d7bca25'
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
// Offline cache: taps made without signal are queued and sent when the phone reconnects.
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
});

// `npm run dev:emulators` points the app at local emulators instead of the live project.
if (import.meta.env.VITE_EMULATORS) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
}
