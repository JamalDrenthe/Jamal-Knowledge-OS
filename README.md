# Knowledge OS — Private Second Brain & Knowledge Graph

Knowledge OS is a private, cloud-synced Knowledge Operating System combining a clean note-taking environment with hierarchical folder organization, bidirectional note links, an interactive Knowledge Graph, file attachments, and Firebase persistence.

## Tech Stack

- **Frontend**: React 19, TypeScript 5.7, Vite 6, Lucide React Icons, Custom CSS (`src/styles.css`)
- **Backend & Persistence**: Firebase Authentication (Google Sign-In), Cloud Firestore (`users/{userId}/folders`, `notes`, `attachments`), Firebase Cloud Storage

## Local Development

```bash
npm install
npm run dev
```

## Build & Checks

```bash
npm run lint        # TypeScript type-check
npm run lint:rules  # ESLint security-rules check on Firestore rules
npm run build       # Production build
```

## Aanmelden en toegang beheren

- Public routes: /aanmelden for registration, /inloggen for password login. The verified email address is the account name and can be used to recover the password. Passwords are handled only by Firebase Authentication.
- Verified Google accounts which already have a workspace keep access. The existing verified Google account at info@jamaldrenthe.com also manages Aanvragen. It does not get access to other users' notes or attachments.
- Password accounts can create their own pending application. The workspace and private Storage open only when the email is verified and the application is approved. Approval and rejection are stored with reviewer and time.
- Release order on the existing knowledge-os-dev project: confirm Google administrator access and default Firestore database, enable Email/Password in Auth without disabling Google, confirm the production domain for Auth emails, and configure the native Auth password policy to require at least 12 characters. Review and deploy both rule files, then deploy the frontend. Storage uses a Firestore rule lookup; approve its narrow cross-service connection only if not already enabled. This consumes Firestore reads under the project's existing quotas and billing. Do not start a new project or change the billing plan.
- Before public invitation, verify registration and email confirmation, the pending workspace block, review via the administrator, login with the approved account, account isolation, and a private upload and download. Rollback must not restore self-service access to already registered password accounts: keep restrictive rules when rolling back the frontend.
- Local suite: npx firebase-tools emulators:exec --project demo-knowledge-os --only firestore,storage 'node --test tests/firebase-device-isolation.test.mjs'. It never uses the production project.
