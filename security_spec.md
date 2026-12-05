# Security Specification — Jamal Knowledge OS (Firebase)

## 1. Data Invariants

1. **Vault Ownership & Email Verification**: All user data lives under `/users/{userId}` and its subcollections (`folders`, `notes`, `attachments`). Only an authenticated user with `request.auth.uid == userId` and `request.auth.token.email_verified == true` may read or write within that vault.
2. **Master Gate Parent Anchoring**: Every subcollection document (`Folder`, `Note`, `Attachment`) requires its parent `/users/{userId}` profile document to exist (`exists(/databases/$(database)/documents/users/$(userId))`).
3. **Referential Integrity**:
   - A `Folder` with a non-empty `parentId` cannot be created or reparented unless the target parent folder exists (`existsAfter(...)`), and cannot reference itself (`parentId != id`).
   - A `Note` with a non-empty `folderId` cannot be created or moved to a different folder unless that target folder exists (`existsAfter(...)`).
   - An `Attachment` cannot be created unless its parent `Note` (`noteId`) exists (`existsAfter(...)`).
4. **Immutable & Server-Timestamped Fields**: `id`, `userId`, and `createdAt` are immutable after creation. `createdAt` and `updatedAt` must equal `request.time` on creation, and `updatedAt` must equal `request.time` on update.
5. **Bounded Payloads & Strict Schemas**: Every document write must satisfy `keys().hasAll(...)` and `keys().hasOnly(...)` on create, `affectedKeys().hasOnly(...)` on update actions, strict type checks, `.size()` bounds on all strings/arrays, and `^[a-zA-Z0-9_\-]+$` on all document/reference IDs.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Attack Vector | Target Collection | Payload / Mutation | Expected Result |
|---|---|---|---|---|
| 1 | **Identity Spoofing (UID mismatch)** | `/users/victim/notes/n1` | `userId: "victim"` while signed in as `"attacker"` | `PERMISSION_DENIED` |
| 2 | **Unverified Email Bypass** | `/users/u1/notes/n1` | Valid payload with `auth.token.email_verified == false` | `PERMISSION_DENIED` |
| 3 | **Shadow / Ghost Field Injection** | `/users/u1/notes/n1` | Valid create payload plus `"isAdmin": true` | `PERMISSION_DENIED` |
| 4 | **ID Poisoning (Oversized / Invalid Path ID)** | `/users/u1/folders/../../evil` or 1.5KB ID | Document ID failing `^[a-zA-Z0-9_\-]+$` or `size() > 128` | `PERMISSION_DENIED` |
| 5 | **Orphaned Attachment Creation** | `/users/u1/attachments/a1` | `noteId: "nonexistent-note"` | `PERMISSION_DENIED` |
| 6 | **Orphaned Folder Creation** | `/users/u1/folders/f1` | `parentId: "nonexistent-folder"` | `PERMISSION_DENIED` |
| 7 | **Self-Referential Folder Cycle** | `/users/u1/folders/f1` | `id: "f1", parentId: "f1"` | `PERMISSION_DENIED` |
| 8 | **Timestamp Forgery** | `/users/u1/notes/n1` | `createdAt: "2020-01-01T00:00:00Z"` instead of `request.time` | `PERMISSION_DENIED` |
| 9 | **Immutable Field Tampering** | `/users/u1/notes/n1` (update) | Modify `createdAt` or `userId` alongside `title` | `PERMISSION_DENIED` |
| 10 | **Value Poisoning (Body Size Exhaustion)** | `/users/u1/notes/n1` | `body` string of length `250000` (> `200000`) | `PERMISSION_DENIED` |
| 11 | **Array Poisoning (Tags Flooding / Bad Type)** | `/users/u1/notes/n1` | `tags` with 30 items (> 25) or `tags: [123]` | `PERMISSION_DENIED` |
| 12 | **PII Cross-User Read / Blanket List** | `/users/victim` or `/users/victim/notes` | `get` or `list` executed by `"attacker"` | `PERMISSION_DENIED` |
