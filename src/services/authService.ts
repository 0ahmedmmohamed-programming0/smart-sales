import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
} from 'firebase/auth';
import type { User } from 'firebase/auth';
import { auth } from './firebaseConfig.ts';

function requireAuth() {
  if (!auth) {
    throw new Error('Firebase Authentication is not configured.');
  }
  return auth;
}

export async function signInWithEmail(email: string, password: string): Promise<User> {
  const instance = requireAuth();
  const credential = await signInWithEmailAndPassword(instance, email.trim(), password);
  return credential.user;
}

export async function registerWithEmail(
  email: string,
  password: string,
  fullName: string
): Promise<User> {
  const instance = requireAuth();
  const credential = await createUserWithEmailAndPassword(
    instance,
    email.trim(),
    password
  );
  if (fullName.trim()) {
    await updateProfile(credential.user, { displayName: fullName.trim() });
  }
  await sendEmailVerification(credential.user);
  return credential.user;
}

export async function signInWithGoogle(): Promise<User> {
  const instance = requireAuth();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const credential = await signInWithPopup(instance, provider);
  return credential.user;
}

export async function sendVerificationEmailToCurrentUser(): Promise<void> {
  const instance = requireAuth();
  if (!instance.currentUser) {
    throw new Error('No authenticated user found.');
  }
  await sendEmailVerification(instance.currentUser);
}

export async function reloadCurrentUser(): Promise<User | null> {
  const instance = requireAuth();
  if (!instance.currentUser) return null;
  await instance.currentUser.reload();
  await instance.currentUser.getIdToken(true);
  return instance.currentUser;
}

export async function sendPasswordReset(email: string): Promise<void> {
  const instance = requireAuth();
  await sendPasswordResetEmail(instance, email.trim());
}

export async function signOutUser(): Promise<void> {
  if (!auth) return;
  await signOut(auth);
}

export function subscribeToAuthChanges(
  callback: (user: User | null) => void
): () => void {
  if (!auth) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(auth, callback);
}
