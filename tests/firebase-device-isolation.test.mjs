/**
 * Ordinary document and attachment access tested against the repository's rules.
 * Run from the repository root (requires Node >= 20 and a Java runtime):
 *   npx firebase-tools emulators:exec --project demo-knowledge-os --only firestore,storage 'node --test tests/firebase-device-isolation.test.mjs'
 */
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { deleteApp, initializeApp } from "firebase/app";
import {
  collection, connectFirestoreEmulator, doc, getDocFromServer, getDocsFromServer, getFirestore,
  query, serverTimestamp, setDoc, updateDoc, where, limit,
} from "firebase/firestore";
import { connectStorageEmulator, getStorage, getStream, ref, uploadBytes } from "firebase/storage";

const projectId = "demo-knowledge-os";
const storageBucket = "demo-knowledge-os.appspot.com";

function loopbackEndpoint(name) {
  const match = /^(127\.0\.0\.1|localhost):(\d{1,5})$/.exec(process.env[name] || "");
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) {
    throw new Error(`${name} must name a running loopback emulator; production is never used.`);
  }
  return [match[1], Number(match[2])];
}

const firestoreEndpoint = loopbackEndpoint("FIRESTORE_EMULATOR_HOST");
const storageEndpoint = loopbackEndpoint("FIREBASE_STORAGE_EMULATOR_HOST");

function makeClient(label, uid, { provider = "password", verified = true, email = uid ? uid + "@example.invalid" : undefined } = {}) {
  const app = initializeApp({ projectId, apiKey: "emulator-only", storageBucket }, label);
  const db = getFirestore(app);
  const storage = getStorage(app);
  const token = uid ? { mockUserToken: { sub: uid, email, email_verified: verified, firebase: { sign_in_provider: provider } } } : undefined;
  connectFirestoreEmulator(db, ...firestoreEndpoint, token);
  connectStorageEmulator(storage, ...storageEndpoint, token);
  return { app, db, storage };
}

function apply(db, uid, status = "pending", email = uid + "@example.invalid") {
  return setDoc(doc(db, "accessApplications", uid), {
    uid, email, displayName: "Emulator fixture", status, createdAt: serverTimestamp(),
  });
}

function approve(db, uid, reviewer, status = "approved") {
  return updateDoc(doc(db, "accessApplications", uid), { status, reviewedBy: reviewer, reviewedAt: serverTimestamp() });
}

async function makeNote(db, uid) {
  await setDoc(doc(db, "users", uid), {
    uid, email: `${uid}@example.invalid`, displayName: "Emulator-only fixture",
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  });
  const note = doc(db, "users", uid, "notes", "note");
  await setDoc(note, {
    id: "note", userId: uid, folderId: "", title: "Testnote", body: "Synthetic attachment regression",
    tags: [], favorite: false, importKey: "", createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  });
  return note;
}

async function readFile(storage, name) {
  const chunks = [];
  for await (const chunk of getStream(ref(storage, name))) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

const firestoreDenied = (error) => error?.code === "permission-denied";
const storageDenied = (error) => ["storage/unauthenticated", "storage/unauthorized"].includes(error?.code);

test("owner can use a note and attachment; signed-in stranger and guest cannot read either", { timeout: 45_000 }, async (t) => {
  const namespace = randomUUID();
  const aUid = `owner-a-${namespace}`;
  const bUid = `owner-b-${namespace}`;
  const owner = makeClient("owner", aUid);
  const other = makeClient("other", bUid);
  const guest = makeClient("guest");
  const adminUid = "admin-" + namespace;
  const admin = makeClient("admin", adminUid, { provider: "google.com", email: "info@jamaldrenthe.com" });
  t.after(() => Promise.all([owner, other, guest, admin].map(({ app }) => deleteApp(app))));

  await apply(owner.db, aUid);
  await apply(other.db, bUid);
  await approve(admin.db, aUid, adminUid);
  await approve(admin.db, bUid, adminUid);
  const note = await makeNote(owner.db, aUid);
  const otherNote = await makeNote(other.db, bUid);
  const metadataPath = `users/${aUid}/attachments/file`;
  const objectName = `knowledge-attachments/${aUid}/note/sample.txt`;
  const bytes = Buffer.from("Knowledge OS emulator fixture");
  await uploadBytes(ref(owner.storage, objectName), bytes, { contentType: "text/plain" });
  await setDoc(doc(owner.db, metadataPath), {
    id: "file", userId: aUid, noteId: "note", storagePath: objectName,
    fileName: "sample.txt", mimeType: "text/plain", fileSize: bytes.length, createdAt: serverTimestamp(),
  });

  assert.equal((await getDocFromServer(note)).data()?.body, "Synthetic attachment regression");
  assert.equal((await getDocFromServer(otherNote)).exists(), true);
  assert.equal((await getDocFromServer(doc(owner.db, metadataPath))).data()?.storagePath, objectName);
  assert.deepEqual(await readFile(owner.storage, objectName), bytes);

  for (const [label, client] of [["signed-in non-owner", other], ["signed-out guest", guest]]) {
    await t.test(label, async () => {
      await assert.rejects(getDocFromServer(doc(client.db, note.path)), firestoreDenied);
      await assert.rejects(getDocFromServer(doc(client.db, metadataPath)), firestoreDenied);
      await assert.rejects(getDocsFromServer(query(
        collection(client.db, "users", aUid, "notes"), where("userId", "==", aUid),
      )), firestoreDenied);
      await assert.rejects(readFile(client.storage, objectName), storageDenied);
    });
  }
});


test("self-service approval is fail-closed in Firestore and Storage", { timeout: 45_000 }, async (t) => {
  const id = randomUUID();
  const uid = "candidate-" + id;
  const aid = "admin-" + id;
  const rid = "rejected-" + id;
  const applicant = makeClient("candidate", uid);
  const unverified = makeClient("candidate-unverified", uid, { verified: false });
  const rejected = makeClient("rejected", rid);
  const admin = makeClient("reviewer", aid, { provider: "google.com", email: "info@jamaldrenthe.com" });
  const fakeAdmin = makeClient("fake-admin", "fake-" + id, { email: "info@jamaldrenthe.com" });
  const newGoogle = makeClient("new-google", "new-google-" + id, { provider: "google.com" });
  t.after(() => Promise.all([applicant, unverified, rejected, admin, fakeAdmin, newGoogle].map(({ app }) => deleteApp(app))));
  const profile = client => doc(client.db, "users", uid);
  const pending = client => query(collection(client.db, "accessApplications"), where("status", "==", "pending"), limit(100));
  const objectName = `knowledge-attachments/${uid}/fixture/sample.txt`;
  const upload = client => uploadBytes(ref(client.storage, objectName), Buffer.from("sample"));
  await assert.rejects(apply(applicant.db, uid, "approved"), firestoreDenied);
  await assert.rejects(apply(applicant.db, uid, "pending", "different@example.invalid"), firestoreDenied);
  await apply(unverified.db, uid);
  assert.equal((await getDocFromServer(doc(applicant.db,"accessApplications",uid))).data()?.status, "pending");
  assert.ok((await getDocsFromServer(pending(admin))).docs.some(d => d.id === uid));
  await assert.rejects(getDocsFromServer(pending(applicant)), firestoreDenied);
  await assert.rejects(getDocsFromServer(pending(fakeAdmin)), firestoreDenied);
  await assert.rejects(approve(applicant.db, uid, uid), firestoreDenied);
  await assert.rejects(approve(fakeAdmin.db, uid, "fake-" + id), firestoreDenied);
  await assert.rejects(getDocFromServer(profile(applicant)), firestoreDenied);
  await assert.rejects(upload(applicant), storageDenied);
  await apply(rejected.db, rid);
  await approve(admin.db, rid, aid, "rejected");
  await assert.rejects(makeNote(rejected.db, rid), firestoreDenied);
  await assert.rejects(makeNote(newGoogle.db, "new-google-" + id), firestoreDenied);
  await approve(admin.db, uid, aid);
  await assert.rejects(getDocFromServer(profile(unverified)), firestoreDenied);
  await assert.rejects(upload(unverified), storageDenied);
  assert.equal((await getDocFromServer(await makeNote(applicant.db, uid))).exists(), true);
  await upload(applicant);
  assert.deepEqual(await readFile(applicant.storage, objectName), Buffer.from("sample"));
});
