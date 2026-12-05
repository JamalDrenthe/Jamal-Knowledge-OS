# Jamal Knowledge OS — Private Second Brain & Knowledge Graph

Jamal Knowledge OS is a private, cloud-synced Knowledge Operating System combining a clean note-taking environment with hierarchical folder organization, bidirectional note links, an interactive Knowledge Graph, file attachments, and Firebase persistence.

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
