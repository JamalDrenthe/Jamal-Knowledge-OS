import { getIdTokenResult, type User } from "firebase/auth";
import { collection, doc, getDocFromServer, runTransaction, serverTimestamp } from "firebase/firestore";
import { db } from "./firebase";

export const ACCESS_APPLICATIONS_ENABLED = import.meta.env.VITE_ENABLE_ACCESS_APPLICATIONS === "true";
export const APPLICATIONS = "accessApplications";
export const ADMIN_EMAIL = "info@jamaldrenthe.com";
export type ApplicationStatus = "pending" | "approved" | "rejected";
export type AccessState = ApplicationStatus | "missing" | "verify" | "unavailable";
export const applicationRef = (uid: string) => doc(db, APPLICATIONS, uid);
export const applicationsRef = collection(db, APPLICATIONS);

export async function inspectAccess(user: User) {
  const token = await getIdTokenResult(user);
  const admin = token.signInProvider === "google.com" && user.emailVerified && user.email === ADMIN_EMAIL;
  if (admin) return { admin, state: "approved" as AccessState };
  if (token.signInProvider === "google.com" && user.emailVerified) {
    const profile = await getDocFromServer(doc(db, "users", user.uid));
    return { admin: false, state: (profile.exists() ? "approved" : "missing") as AccessState };
  }
  if (token.signInProvider !== "password") return { admin: false, state: "missing" as AccessState };
  const entry = await getDocFromServer(applicationRef(user.uid));
  if (!entry.exists()) return { admin: false, state: "missing" as AccessState };
  if (!user.emailVerified) return { admin: false, state: "verify" as AccessState };
  return { admin: false, state: entry.get("status") as AccessState };
}

export async function submitApplication(user: User, displayName: string) {
  const name = displayName.trim();
  if (!user.email || name.length < 2 || name.length > 120) throw new Error("INVALID_APPLICATION");
  await runTransaction(db, async tx => {
    const ref = applicationRef(user.uid);
    const current = await tx.get(ref);
    if (!current.exists()) {
      tx.set(ref, { uid: user.uid, email: user.email, displayName: name, status: "pending", createdAt: serverTimestamp() });
    }
  });
}

export async function reviewApplication(uid: string, reviewerId: string, status: "approved" | "rejected") {
  await runTransaction(db, async tx => {
    const ref = applicationRef(uid);
    const current = await tx.get(ref);
    if (!current.exists() || current.get("status") !== "pending") throw new Error("NOT_PENDING");
    tx.update(ref, { status, reviewedBy: reviewerId, reviewedAt: serverTimestamp() });
  });
}
