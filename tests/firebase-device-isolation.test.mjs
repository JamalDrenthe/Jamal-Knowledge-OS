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
  query, serverTimestamp, setDoc, where,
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

function makeClient(label, uid) {
  const app = initializeApp({ projectId, apiKey: "emulator-only", storageBucket }, label);
  const db = getFirestore(app);
  const storage = getStorage(app);
  const token = uid ? { mockUserToken: { sub: uid, email: `${uid}@example.invalid`, email_verified: true } } : undefined;
  connectFirestoreEmulator(db, ...firestoreEndpoint, token);
  connectStorageEmulator(storage, ...storageEndpoint, token);
  return { app, db, storage };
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
  t.after(() => Promise.all([owner, other, guest].map(({ app }) => deleteApp(app))));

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
