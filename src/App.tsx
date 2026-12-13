import { ChangeEvent, FormEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ClipboardList,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock3,
  File,
  Folder,
  FolderPlus,
  GripVertical,
  Hash,
  LayoutGrid,
  Link2,
  Lock,
  LogOut,
  Menu,
  Moon,
  Network,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Star,
  Sun,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { onAuthStateChanged, signInWithPopup, signOut, User as FirebaseUser } from "firebase/auth";
import {
  collection, deleteDoc, doc, getDoc, getDocs, onSnapshot, query, serverTimestamp, setDoc, Timestamp, updateDoc, where, writeBatch,
} from "firebase/firestore";
import { deleteObject, getBlob, ref as storageRef, uploadBytes } from "firebase/storage";
import {
  auth, BLUEPRINT_LIMITS, clampString, db, googleProvider, handleFirestoreError, OperationType, sanitizeTags, storage,
} from "./lib/firebase";
import LandingPage from "./LandingPage";
import { AccessStatus, ApplicationsDashboard, PasswordLogin, RegisterPage } from "./components/Access";
import { ACCESS_APPLICATIONS_ENABLED, inspectAccess, type AccessState } from "./lib/access";

type Theme = "light" | "dark";
type FolderItem = {
  id: string;
  name: string;
  parentId: string | null;
  color: string;
  position: number;
};
type Attachment = { id: string; name: string; size: string; storagePath?: string; mimeType?: string; file?: File };
type Note = {
  id: string; title: string; body: string; updated: string; folderId: string;
  tags: string[]; favorite?: boolean; attachments: Attachment[]; updatedAt?: string;
};

type FirestoreFolderDoc = {
  id: string;
  userId: string;
  name: string;
  parentId: string;
  color: string;
  position: number;
  importKey: string;
  createdAt?: Timestamp | string;
  updatedAt?: Timestamp | string;
};

type FirestoreNoteDoc = {
  id: string;
  userId: string;
  folderId: string;
  title: string;
  body: string;
  tags: string[];
  favorite: boolean;
  importKey: string;
  createdAt?: Timestamp | string;
  updatedAt?: Timestamp | string;
};

type FirestoreAttachmentDoc = {
  id: string;
  userId: string;
  noteId: string;
  storagePath: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  createdAt?: Timestamp | string;
};

const uuid = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function timestampToIso(value: Timestamp | string | undefined): string {
  if (!value) return new Date().toISOString();
  if (typeof value === "string") return value;
  if (typeof value.toDate === "function") return value.toDate().toISOString();
  return new Date().toISOString();
}

function mapNotesFromFirestore(rows: FirestoreNoteDoc[], attachmentRows: FirestoreAttachmentDoc[]): Note[] {
  return rows
    .map((row) => {
      const updatedAt = timestampToIso(row.updatedAt);
      return {
        id: row.id,
        title: row.title,
        body: row.body,
        updated: new Date(updatedAt).toLocaleDateString(),
        updatedAt,
        folderId: row.folderId || "",
        tags: Array.isArray(row.tags) ? row.tags : [],
        favorite: Boolean(row.favorite),
        attachments: attachmentRows
          .filter((attachment) => attachment.noteId === row.id)
          .map((attachment) => ({
            id: attachment.id,
            name: attachment.fileName,
            size: formatBytes(attachment.fileSize || 0),
            storagePath: attachment.storagePath,
            mimeType: attachment.mimeType || undefined,
          })),
      };
    })
    .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
}

function isDescendantFolder(folderId: string, selectedFolderId: string, folderMap: Map<string, FolderItem>) {
  let currentId: string | null = folderId;
  while (currentId) {
    if (currentId === selectedFolderId) return true;
    currentId = folderMap.get(currentId)?.parentId || null;
  }
  return false;
}

function folderNameKey(name: string) {
  return name
    .trim()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function App() {
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem("knowledge-os-theme") as Theme) || "light");
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [activeNoteId, setActiveNoteId] = useState("");
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [tagDraft, setTagDraft] = useState("");
  const [noteFilter, setNoteFilter] = useState<"all" | "recent" | "favorites">("all");
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [workspaceView, setWorkspaceView] = useState<"notes" | "graph" | "applications">("notes");
  const [mobileNav, setMobileNav] = useState(false);
  const [mobileEditor, setMobileEditor] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [folderNameDraft, setFolderNameDraft] = useState("");
  const [folderParentDraft, setFolderParentDraft] = useState<string | null>(null);
  const [folderFormError, setFolderFormError] = useState("");
  const [menuEditMode, setMenuEditMode] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [showAuth, setShowAuth] = useState(() => /^\/inloggen\/?$/.test(window.location.pathname));
  const [sessionReady, setSessionReady] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [accessState, setAccessState] = useState<AccessState>("missing");
  const [isAdmin, setIsAdmin] = useState(false);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [saved, setSaved] = useState(true);
  const [saveError, setSaveError] = useState("");
  const [noteSavePending, setNoteSavePending] = useState<Record<string, boolean>>({});
  const [noteSaveErrors, setNoteSaveErrors] = useState<Record<string, string>>({});
  const [authError, setAuthError] = useState("");
  const [userId, setUserId] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<FirebaseUser | null>(null);
  const [fatalError, setFatalError] = useState<Error | null>(null);
  const [draggedFolderId, setDraggedFolderId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; mode: "before" | "inside" | "after" } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const navigationRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const closeMenuRef = useRef<HTMLButtonElement>(null);
  const notesPanelRef = useRef<HTMLElement>(null);
  const editorRef = useRef<HTMLElement>(null);
  const editorBackRef = useRef<HTMLButtonElement>(null);
  const saveTimerRef = useRef<number | null>(null);
  const noteFlushRef = useRef<Promise<boolean> | null>(null);
  const pendingNoteChangesRef = useRef<Map<string, Partial<Note>>>(new Map());
  const inFlightNoteChangesRef = useRef<Map<string, Partial<Note>>>(new Map());
  const creatingNotesRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const saveGenerationRef = useRef(0);
  const authGenerationRef = useRef(0);
  const loadedWorkspaceUserRef = useRef<string | null>(null);
  const unsubscribesRef = useRef<Array<() => void>>([]);

  if (fatalError) {
    throw fatalError;
  }

  const cleanupSubscriptions = () => {
    unsubscribesRef.current.forEach((unsub) => unsub());
    unsubscribesRef.current = [];
  };

  const invalidatePendingNoteSaves = () => {
    saveGenerationRef.current += 1;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
    noteFlushRef.current = null;
    pendingNoteChangesRef.current.clear();
    inFlightNoteChangesRef.current.clear();
    creatingNotesRef.current.clear();
    setNoteSavePending({});
    setNoteSaveErrors({});
  };

  const ensureUserProfile = async (user: FirebaseUser) => {
    const userPath = `users/${user.uid}`;
    const userRef = doc(db, "users", user.uid);
    try {
      const snap = await getDoc(userRef);
      const displayName = clampString(user.displayName || user.email || "Knowledge OS", 200);
      const email = clampString(user.email || "", 320);
      if (!snap.exists()) {
        await setDoc(userRef, {
          uid: user.uid,
          email,
          displayName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        const existingData = snap.data();
        if (existingData.email !== email || existingData.displayName !== displayName) {
          await updateDoc(userRef, {
            email,
            displayName,
            updatedAt: serverTimestamp(),
          });
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, userPath);
    }
  };

  const loadAndSubscribeWorkspace = async (user: FirebaseUser, authGeneration: number): Promise<boolean> => {
    const currentUserId = user.uid;
    if (authGeneration !== authGenerationRef.current) return false;
    cleanupSubscriptions();
    invalidatePendingNoteSaves();
    setWorkspaceReady(false);
    setSaveError("");

    await ensureUserProfile(user);
    if (authGeneration !== authGenerationRef.current) return false;

    const foldersPath = `users/${currentUserId}/folders`;
    const notesPath = `users/${currentUserId}/notes`;
    const attachmentsPath = `users/${currentUserId}/attachments`;

    let folderDocs: FirestoreFolderDoc[] = [];
    let noteDocs: FirestoreNoteDoc[] = [];
    let attachmentDocs: FirestoreAttachmentDoc[] = [];

    try {
      const [folderSnap, noteSnap, attachmentSnap] = await Promise.all([
        getDocs(query(collection(db, foldersPath), where("userId", "==", currentUserId))),
        getDocs(query(collection(db, notesPath), where("userId", "==", currentUserId))),
        getDocs(query(collection(db, attachmentsPath), where("userId", "==", currentUserId))),
      ]);
      folderDocs = folderSnap.docs.map((d) => d.data() as FirestoreFolderDoc);
      noteDocs = noteSnap.docs.map((d) => d.data() as FirestoreNoteDoc);
      attachmentDocs = attachmentSnap.docs.map((d) => d.data() as FirestoreAttachmentDoc);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, foldersPath);
    }

    if (authGeneration !== authGenerationRef.current) return false;

    const nextFolders: FolderItem[] = folderDocs
      .map((folder, index) => ({
        id: folder.id,
        name: folder.name,
        parentId: folder.parentId || null,
        color: folder.color,
        position: folder.position ?? index,
      }))
      .sort((a, b) => a.position - b.position);

    const nextNotes = mapNotesFromFirestore(noteDocs, attachmentDocs);

    setFolders(nextFolders);
    setNotes(nextNotes);
    setActiveNoteId((currentActive) => (
      nextNotes.some((note) => note.id === currentActive) ? currentActive : nextNotes[0]?.id || ""
    ));
    setExpanded({});
    setWorkspaceReady(true);

    // Attach real-time Firestore listeners while authenticated
    let latestNoteDocs: FirestoreNoteDoc[] = noteDocs;
    let latestAttachmentDocs: FirestoreAttachmentDoc[] = attachmentDocs;

    const syncNotesState = () => {
      const mapped = mapNotesFromFirestore(latestNoteDocs, latestAttachmentDocs).map((note) => {
        const inFlight = inFlightNoteChangesRef.current.get(note.id);
        const pending = pendingNoteChangesRef.current.get(note.id);
        return inFlight || pending ? { ...note, ...inFlight, ...pending } : note;
      });
      setNotes(mapped);
    };

    const unsubFolders = onSnapshot(
      query(collection(db, foldersPath), where("userId", "==", currentUserId)),
      (snapshot) => {
        if (authGeneration !== authGenerationRef.current) return;
        const next = snapshot.docs
          .map((d, index) => {
            const data = d.data() as FirestoreFolderDoc;
            return {
              id: data.id,
              name: data.name,
              parentId: data.parentId || null,
              color: data.color,
              position: data.position ?? index,
            };
          })
          .sort((a, b) => a.position - b.position);
        setFolders(next);
      },
      (error) => {
        if (authGeneration !== authGenerationRef.current) return;
        try {
          handleFirestoreError(error, OperationType.LIST, foldersPath);
        } catch (err) {
          setFatalError(err as Error);
        }
      },
    );

    const unsubNotes = onSnapshot(
      query(collection(db, notesPath), where("userId", "==", currentUserId)),
      (snapshot) => {
        if (authGeneration !== authGenerationRef.current) return;
        latestNoteDocs = snapshot.docs.map((d) => d.data() as FirestoreNoteDoc);
        syncNotesState();
      },
      (error) => {
        if (authGeneration !== authGenerationRef.current) return;
        try {
          handleFirestoreError(error, OperationType.LIST, notesPath);
        } catch (err) {
          setFatalError(err as Error);
        }
      },
    );

    const unsubAttachments = onSnapshot(
      query(collection(db, attachmentsPath), where("userId", "==", currentUserId)),
      (snapshot) => {
        if (authGeneration !== authGenerationRef.current) return;
        latestAttachmentDocs = snapshot.docs.map((d) => d.data() as FirestoreAttachmentDoc);
        syncNotesState();
      },
      (error) => {
        if (authGeneration !== authGenerationRef.current) return;
        try {
          handleFirestoreError(error, OperationType.LIST, attachmentsPath);
        } catch (err) {
          setFatalError(err as Error);
        }
      },
    );

    unsubscribesRef.current = [unsubFolders, unsubNotes, unsubAttachments];
    return true;
  };

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("knowledge-os-theme", theme);
  }, [theme]);

  useEffect(() => {
    if (!mobileNav) return;

    const viewport = window.matchMedia("(max-width: 900px)");
    const closeOnDesktop = () => {
      if (!viewport.matches) setMobileNav(false);
    };
    viewport.addEventListener("change", closeOnDesktop);
    closeMenuRef.current?.focus();

    return () => {
      viewport.removeEventListener("change", closeOnDesktop);
      if (viewport.matches) menuButtonRef.current?.focus();
    };
  }, [mobileNav]);

  useLayoutEffect(() => {
    editorRef.current?.scrollTo(0, 0);
  }, [activeNoteId]);

  useLayoutEffect(() => {
    notesPanelRef.current?.scrollTo(0, 0);
  }, [activeFolderId, noteFilter, search, tagFilter, workspaceView]);

  function openNote(noteId: string) {
    setActiveNoteId(noteId);
    setWorkspaceView("notes");
    setMobileEditor(true);
    window.requestAnimationFrame(() => editorBackRef.current?.focus());
  }

  function showNotes(filter: "all" | "recent" | "favorites" = "all", folderId: string | null = null, tag: string | null = null) {
    setActiveFolderId(folderId);
    setTagFilter(tag);
    setNoteFilter(filter);
    setWorkspaceView("notes");
    setMobileEditor(false);
    setMobileNav(false);
  }

  function showGraph() {
    setMobileNav(false);
    setWorkspaceView("graph");
  }

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (mobileNav) {
        if (event.key === "Escape") setMobileNav(false);
        return;
      }

      const modifier = event.metaKey || event.ctrlKey;
      if (modifier && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (!commandPaletteOpen) searchInputRef.current?.focus();
      }
      if (modifier && event.key.toLowerCase() === "p") {
        event.preventDefault();
        setCommandPaletteOpen(true);
      }
      if (modifier && event.key.toLowerCase() === "n") {
        event.preventDefault();
        setCommandPaletteOpen(false);
        void createNote();
      }
      if (event.key === "Escape") {
        setCommandPaletteOpen(false);
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  });

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      authGenerationRef.current += 1;
      setFatalError(null);
      const authGeneration = authGenerationRef.current;

      if (!firebaseUser) {
        cleanupSubscriptions();
        invalidatePendingNoteSaves();
        loadedWorkspaceUserRef.current = null;
        setCurrentUser(null);
        setIsAdmin(false);
        setWorkspaceView("notes");
        setUserId(null);
        setAuthenticated(false);
        setFolders([]);
        setNotes([]);
        setActiveNoteId("");
        setMobileEditor(false);
        setMobileNav(false);
        setSessionReady(true);
        setWorkspaceReady(true);
        return;
      }

      cleanupSubscriptions();
      invalidatePendingNoteSaves();
      loadedWorkspaceUserRef.current = null;
      setAuthenticated(false);
      setIsAdmin(false);
      setUserId(null);
      setCurrentUser(firebaseUser);
      setWorkspaceReady(false);
      setSessionReady(false);
      setShowAuth(false);
      setAuthError("");
      let access: { admin: boolean; state: AccessState };
      try {
        access = ACCESS_APPLICATIONS_ENABLED
          ? await inspectAccess(firebaseUser)
          : { admin: false, state: firebaseUser.emailVerified && firebaseUser.providerData.some(provider => provider.providerId === "google.com") ? "approved" : "missing" };
      }
      catch { access = { admin: false, state: "unavailable" }; }
      if (authGeneration !== authGenerationRef.current) return;
      setAccessState(access.state);
      setIsAdmin(access.admin);
      setSessionReady(true);
      if (access.state !== "approved") return;
      setUserId(firebaseUser.uid);
      setAuthenticated(true);

      if (loadedWorkspaceUserRef.current !== firebaseUser.uid) {
        loadedWorkspaceUserRef.current = firebaseUser.uid;
        try {
          const loaded = await loadAndSubscribeWorkspace(firebaseUser, authGeneration);
          if (!loaded && loadedWorkspaceUserRef.current === firebaseUser.uid) {
            loadedWorkspaceUserRef.current = null;
          }
        } catch (err) {
          if (authGeneration !== authGenerationRef.current) return;
          loadedWorkspaceUserRef.current = null;
          setFatalError(err instanceof Error ? err : new Error(String(err)));
        }
      }
    });

    return () => {
      unsubscribe();
      cleanupSubscriptions();
    };
  }, []);

  const activeNote = notes.find((note) => note.id === activeNoteId) || notes[0];
  const statusError = activeNote ? noteSaveErrors[activeNote.id] || saveError : saveError;
  const activeNoteSavePending = activeNote ? noteSavePending[activeNote.id] : false;
  const statusSaved = !statusError && !activeNoteSavePending;
  const folderMap = useMemo(() => new Map(folders.map((folder) => [folder.id, folder])), [folders]);
  const filteredNotes = useMemo(() => {
    const queryText = search.toLowerCase().trim();
    const visibleNotes = notes.filter((note) => {
      const inFolder = !activeFolderId || isDescendantFolder(note.folderId, activeFolderId, folderMap);
      const matches = !queryText || `${note.title} ${note.body} ${note.tags.join(" ")}`.toLowerCase().includes(queryText);
      const matchesFilter = noteFilter === "all"
        || (noteFilter === "favorites" && note.favorite)
        || (noteFilter === "recent" && Boolean(note.updatedAt));
      const matchesTag = !tagFilter || note.tags.includes(tagFilter);
      return inFolder && matches && matchesFilter && matchesTag;
    });
    return noteFilter === "recent"
      ? visibleNotes.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))
      : visibleNotes;
  }, [activeFolderId, folderMap, noteFilter, notes, search, tagFilter]);

  const availableTags = useMemo(
    () => Array.from(new Set(notes.flatMap((note) => note.tags))).sort((a, b) => a.localeCompare(b)),
    [notes],
  );

  const flushPendingNoteSaves = (): Promise<boolean> => {
    if (!userId) return Promise.resolve(false);
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    // A logout, visibility change and debounce can all request a flush at once.
    // Share one writer so older acknowledgements cannot clear newer edits.
    if (noteFlushRef.current) return noteFlushRef.current;
    const saveGeneration = saveGenerationRef.current;
    const isCurrent = () => saveGeneration === saveGenerationRef.current;
    const run = Promise.resolve().then(async () => {
      while (isCurrent() && pendingNoteChangesRef.current.size > 0) {
        const entries = Array.from(pendingNoteChangesRef.current.entries());
        pendingNoteChangesRef.current.clear();
        entries.forEach(([noteId, changes]) => inFlightNoteChangesRef.current.set(noteId, changes));
        const results = await Promise.all(entries.map(async ([noteId, changes]) => {
          const creating = creatingNotesRef.current.get(noteId);
          if (creating && !(await creating)) {
            return { noteId, changes, error: "De notitie kon niet worden aangemaakt." };
          }
          if (!isCurrent()) return { noteId, changes, error: "" };
          const update: Record<string, unknown> = { updatedAt: serverTimestamp() };
          if (changes.title !== undefined) update.title = clampString(changes.title, BLUEPRINT_LIMITS.MAX_NOTE_TITLE_LENGTH);
          if (changes.body !== undefined) update.body = clampString(changes.body, BLUEPRINT_LIMITS.MAX_NOTE_BODY_LENGTH);
          if (changes.tags !== undefined) update.tags = sanitizeTags(changes.tags);
          if (changes.favorite !== undefined) update.favorite = Boolean(changes.favorite);
          if (changes.folderId !== undefined) update.folderId = changes.folderId || "";
          try {
            await updateDoc(doc(db, "users", userId, "notes", noteId), update);
            return { noteId, changes, error: "" };
          } catch {
            return { noteId, changes, error: "Niet opgeslagen. Controleer je verbinding en probeer opnieuw." };
          }
        }));
        if (!isCurrent()) return false;
        for (const { noteId, changes, error } of results) {
          // A note deleted while the write was in progress must not be requeued.
          const stillTracked = inFlightNoteChangesRef.current.delete(noteId);
          if (error && stillTracked) {
            pendingNoteChangesRef.current.set(noteId, { ...changes, ...pendingNoteChangesRef.current.get(noteId) });
          }
        }
        setNoteSaveErrors((current) => {
          const next = { ...current };
          for (const { noteId, error } of results) {
            if (error && pendingNoteChangesRef.current.has(noteId)) next[noteId] = error;
            else delete next[noteId];
          }
          return next;
        });
        setNoteSavePending((current) => {
          const next = { ...current };
          for (const { noteId } of results) next[noteId] = pendingNoteChangesRef.current.has(noteId);
          return next;
        });
        if (results.some(({ noteId, error }) => error && pendingNoteChangesRef.current.has(noteId))) {
          setSaved(false);
          return false;
        }
      }
      if (!isCurrent()) return false;
      setSaved(true);
      return true;
    }).finally(() => {
      if (noteFlushRef.current === run) noteFlushRef.current = null;
    });
    noteFlushRef.current = run;
    return run;
  };

  const updateNote = async (changes: Partial<Note>) => {
    if (!activeNote || !userId) return;
    const noteId = activeNote.id;
    const updatedAt = new Date().toISOString();

    const sanitizedChanges: Partial<Note> = { ...changes };
    if (sanitizedChanges.title !== undefined) {
      sanitizedChanges.title = clampString(sanitizedChanges.title, BLUEPRINT_LIMITS.MAX_NOTE_TITLE_LENGTH);
    }
    if (sanitizedChanges.body !== undefined) {
      sanitizedChanges.body = clampString(sanitizedChanges.body, BLUEPRINT_LIMITS.MAX_NOTE_BODY_LENGTH);
    }
    if (sanitizedChanges.tags !== undefined) {
      sanitizedChanges.tags = sanitizeTags(sanitizedChanges.tags);
    }

    setSaved(false);
    setNoteSavePending((current) => ({ ...current, [noteId]: true }));
    setNoteSaveErrors((current) => ({ ...current, [noteId]: "" }));
    setNotes((current) => current.map((note) => note.id === noteId
      ? { ...note, ...sanitizedChanges, updated: "Just now", updatedAt }
      : note));

    const pendingChanges = pendingNoteChangesRef.current.get(noteId) || {};
    pendingNoteChangesRef.current.set(noteId, { ...pendingChanges, ...sanitizedChanges });

    const isDiscreteAction = changes.title === undefined && changes.body === undefined;
    if (isDiscreteAction) {
      await flushPendingNoteSaves();
      return;
    }

    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void flushPendingNoteSaves();
    }, 350);
  };

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "hidden" && pendingNoteChangesRef.current.size > 0) {
        void flushPendingNoteSaves();
      }
    };
    const handleUnload = (event: BeforeUnloadEvent) => {
      if (!pendingNoteChangesRef.current.size && !inFlightNoteChangesRef.current.size) return;
      void flushPendingNoteSaves();
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleUnload);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("beforeunload", handleUnload);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  });

  useEffect(() => () => {
    saveGenerationRef.current += 1;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    pendingNoteChangesRef.current.clear();
    inFlightNoteChangesRef.current.clear();
    creatingNotesRef.current.clear();
  }, []);

  const createNote = async () => {
    if (!userId) return;
    const folderId = activeFolderId || "";
    const updatedAt = new Date().toISOString();
    const note: Note = {
      id: uuid(),
      title: "Untitled note",
      body: "",
      updated: "Just now",
      updatedAt,
      folderId,
      tags: [],
      attachments: [],
    };
    const notePath = `users/${userId}/notes/${note.id}`;

    setNotes((current) => [note, ...current]);
    openNote(note.id);
    setSaved(false);
    setNoteSavePending((current) => ({ ...current, [note.id]: true }));

    const createPromise = (async () => {
      try {
        await setDoc(doc(db, "users", userId, "notes", note.id), {
          id: note.id,
          userId,
          folderId: note.folderId,
          title: note.title,
          body: note.body,
          tags: note.tags,
          favorite: false,
          importKey: "",
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return true;
      } catch (error) {
        try {
          handleFirestoreError(error, OperationType.CREATE, notePath);
        } catch (structuredErr) {
          setFatalError(structuredErr as Error);
        }
        return false;
      } finally {
        creatingNotesRef.current.delete(note.id);
        setNoteSavePending((current) => ({
          ...current,
          [note.id]: pendingNoteChangesRef.current.has(note.id) || inFlightNoteChangesRef.current.has(note.id),
        }));
        if (pendingNoteChangesRef.current.size === 0 && inFlightNoteChangesRef.current.size === 0) {
          setSaved(true);
        }
      }
    })();

    creatingNotesRef.current.set(note.id, createPromise);
    await createPromise;
  };

  const addTag = () => {
    if (!activeNote) return;
    const tag = tagDraft.trim().replace(/^#/, "").replace(/\s+/g, "-").toLowerCase().slice(0, BLUEPRINT_LIMITS.MAX_TAG_LENGTH);
    if (!tag || activeNote.tags.includes(tag) || activeNote.tags.length >= BLUEPRINT_LIMITS.MAX_TAGS_COUNT) {
      setTagDraft("");
      return;
    }
    void updateNote({ tags: [...activeNote.tags, tag] });
    setTagDraft("");
  };

  const removeTag = (tag: string) => {
    if (!activeNote) return;
    void updateNote({ tags: activeNote.tags.filter((item) => item !== tag) });
  };

  const createFolder = () => {
    setMobileNav(false);
    setFolderNameDraft("");
    setFolderParentDraft(activeFolderId);
    setFolderFormError("");
    setFolderModalOpen(true);
  };

  const saveNewFolder = async (name: string, parentId: string | null) => {
    if (!userId) return;
    const cleanName = clampString(name.trim(), BLUEPRINT_LIMITS.MAX_FOLDER_NAME_LENGTH);
    if (!cleanName) return;
    if (folders.some((folder) => folderNameKey(folder.name) === folderNameKey(cleanName))) {
      setFolderFormError(`De map "${cleanName}" bestaat al in het menu.`);
      setSaveError(`De map "${cleanName}" bestaat al in het menu.`);
      setSaved(false);
      return;
    }
    setFolderFormError("");
    setFolderModalOpen(false);
    const siblingCount = folders.filter((item) => item.parentId === parentId).length;
    const folder: FolderItem = { id: uuid(), name: cleanName, parentId, color: "violet", position: siblingCount };
    setSaved(false);
    setSaveError("");

    const folderPath = `users/${userId}/folders/${folder.id}`;
    try {
      await setDoc(doc(db, "users", userId, "folders", folder.id), {
        id: folder.id,
        userId,
        name: folder.name,
        parentId: folder.parentId || "",
        color: "violet",
        position: folder.position,
        importKey: "",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, folderPath);
    }

    setFolders((current) => [...current, folder]);
    if (parentId) setExpanded((current) => ({ ...current, [parentId]: true }));
    setActiveFolderId(folder.id);
    setSaved(true);
  };

  const deleteNote = async (noteId: string) => {
    if (!userId) return;
    const note = notes.find((item) => item.id === noteId);
    if (!note) return;

    setSaved(false);
    setSaveError("");
    const notePath = `users/${userId}/notes/${noteId}`;
    try {
      const batch = writeBatch(db);
      note.attachments.forEach((attachment) => {
        batch.delete(doc(db, "users", userId, "attachments", attachment.id));
      });
      batch.delete(doc(db, "users", userId, "notes", noteId));
      await batch.commit();

      const storagePaths = note.attachments
        .map((attachment) => attachment.storagePath)
        .filter((path): path is string => Boolean(path));
      if (storagePaths.length) {
        await Promise.allSettled(storagePaths.map((path) => deleteObject(storageRef(storage, path))));
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, notePath);
    }

    pendingNoteChangesRef.current.delete(noteId);
    inFlightNoteChangesRef.current.delete(noteId);
    creatingNotesRef.current.delete(noteId);
    setNoteSavePending((current) => {
      const next = { ...current };
      delete next[noteId];
      return next;
    });
    setNoteSaveErrors((current) => {
      const next = { ...current };
      delete next[noteId];
      return next;
    });
    const remaining = notes.filter((item) => item.id !== noteId);
    setNotes(remaining);
    if (activeNoteId === noteId) setActiveNoteId(remaining[0]?.id || "");
    setSaved(true);
  };

  const deleteFolder = async (folderId: string) => {
    if (!userId) return;
    const folder = folders.find((item) => item.id === folderId);
    if (!folder) return;
    const targetParentId = folder.parentId;
    setSaved(false);
    setSaveError("");

    const folderPath = `users/${userId}/folders/${folderId}`;
    try {
      const batch = writeBatch(db);
      notes
        .filter((item) => item.folderId === folderId)
        .forEach((item) => {
          batch.update(doc(db, "users", userId, "notes", item.id), {
            folderId: targetParentId || "",
            updatedAt: serverTimestamp(),
          });
        });
      folders
        .filter((item) => item.parentId === folderId)
        .forEach((item) => {
          batch.update(doc(db, "users", userId, "folders", item.id), {
            parentId: targetParentId || "",
            position: item.position,
            updatedAt: serverTimestamp(),
          });
        });
      batch.delete(doc(db, "users", userId, "folders", folderId));
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, folderPath);
    }

    setFolders((current) => current
      .filter((item) => item.id !== folderId)
      .map((item) => (item.parentId === folderId ? { ...item, parentId: targetParentId } : item)));
    setNotes((current) => current.map((item) => (
      item.folderId === folderId ? { ...item, folderId: targetParentId || "" } : item
    )));
    if (activeFolderId === folderId) setActiveFolderId(targetParentId);
    setSaved(true);
  };

  const persistFolderPositions = async (nextFolders: FolderItem[]) => {
    if (!userId) return true;
    const foldersPath = `users/${userId}/folders`;
    try {
      const batch = writeBatch(db);
      nextFolders.forEach((folder) => {
        batch.update(doc(db, "users", userId, "folders", folder.id), {
          parentId: folder.parentId || "",
          position: folder.position,
          updatedAt: serverTimestamp(),
        });
      });
      await batch.commit();
      setSaveError("");
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, foldersPath);
    }
  };

  const moveFolderTo = async (folderId: string, parentId: string | null, targetIndex: number) => {
    const moving = folders.find((folder) => folder.id === folderId);
    if (!moving || parentId === folderId) return;
    const descendants = new Set<string>();
    const collectDescendants = (currentId: string) => {
      folders.filter((folder) => folder.parentId === currentId).forEach((child) => {
        descendants.add(child.id);
        collectDescendants(child.id);
      });
    };
    collectDescendants(folderId);
    if (parentId && descendants.has(parentId)) return;

    const withoutMoving = folders.filter((folder) => folder.id !== folderId);
    const targetSiblings = withoutMoving
      .filter((folder) => folder.parentId === parentId)
      .sort((a, b) => a.position - b.position);
    const boundedIndex = Math.max(0, Math.min(targetIndex, targetSiblings.length));
    targetSiblings.splice(boundedIndex, 0, { ...moving, parentId });
    const positionById = new Map(targetSiblings.map((folder, index) => [folder.id, index]));
    const nextFolders = withoutMoving.map((folder) => {
      const position = positionById.get(folder.id);
      return position === undefined ? folder : { ...folder, position };
    });
    const movedFolder = { ...moving, parentId, position: boundedIndex };
    nextFolders.push(movedFolder);
    const normalized = nextFolders
      .map((folder) => ({ ...folder }))
      .sort((a, b) => a.position - b.position);
    const finalFolders = normalized.map((folder) => {
      const siblings = normalized.filter((candidate) => candidate.parentId === folder.parentId);
      return { ...folder, position: siblings.findIndex((candidate) => candidate.id === folder.id) };
    });
    setFolders(finalFolders);
    setSaved(false);
    const persisted = await persistFolderPositions(finalFolders);
    setSaved(persisted);
  };

  const shiftFolder = async (folderId: string, delta: number) => {
    const folder = folders.find((item) => item.id === folderId);
    if (!folder) return;
    const siblings = folders.filter((item) => item.parentId === folder.parentId).sort((a, b) => a.position - b.position);
    const currentIndex = siblings.findIndex((item) => item.id === folderId);
    const targetIndex = currentIndex + delta;
    if (targetIndex < 0 || targetIndex >= siblings.length) return;
    await moveFolderTo(folderId, folder.parentId, targetIndex);
  };

  const handleFolderDragOver = (event: React.DragEvent<HTMLDivElement>, folderId: string) => {
    event.preventDefault();
    if (!draggedFolderId || draggedFolderId === folderId) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const relativePosition = (event.clientY - bounds.top) / bounds.height;
    const mode = relativePosition < 0.3 ? "before" : relativePosition > 0.7 ? "after" : "inside";
    setDropTarget({ id: folderId, mode });
  };

  const handleFolderDrop = async (event: React.DragEvent<HTMLDivElement>, folderId: string) => {
    event.preventDefault();
    const target = folders.find((folder) => folder.id === folderId);
    const moving = folders.find((folder) => folder.id === draggedFolderId);
    const mode = dropTarget?.id === folderId ? dropTarget.mode : "inside";
    setDraggedFolderId(null);
    setDropTarget(null);
    if (!target || !moving || moving.id === target.id) return;
    const targetSiblings = folders.filter((folder) => folder.parentId === (mode === "inside" ? target.id : target.parentId)).sort((a, b) => a.position - b.position);
    const targetIndex = mode === "before"
      ? targetSiblings.findIndex((folder) => folder.id === target.id)
      : mode === "after"
        ? targetSiblings.findIndex((folder) => folder.id === target.id) + 1
        : targetSiblings.length;
    const movingIndex = folders
      .filter((folder) => folder.parentId === moving.parentId)
      .sort((a, b) => a.position - b.position)
      .findIndex((folder) => folder.id === moving.id);
    const destinationParent = mode === "inside" ? target.id : target.parentId;
    const adjustedTargetIndex = moving.parentId === destinationParent && movingIndex < targetIndex
      ? targetIndex - 1
      : targetIndex;
    await moveFolderTo(moving.id, destinationParent, adjustedTargetIndex);
    if (mode === "inside") setExpanded((current) => ({ ...current, [target.id]: true }));
  };

  const addAttachments = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    if (!files.length || !activeNote) return;
    void uploadAttachments(files);
    event.target.value = "";
  };

  const uploadAttachments = async (files: File[]) => {
    if (!activeNote || !userId) return;
    const noteId = activeNote.id;
    const authGeneration = authGenerationRef.current;
    const creating = creatingNotesRef.current.get(noteId);
    if (creating && !(await creating)) return;
    if (authGeneration !== authGenerationRef.current) return;
    setSaveError("");
    const uploaded: Attachment[] = [];
    for (const file of files) {
      if (authGeneration !== authGenerationRef.current) return;
      if (file.size > 100 * 1024 * 1024) {
        setSaveError("Bijlagen mogen maximaal 100 MB per bestand zijn.");
        continue;
      }
      const id = uuid();
      const safeFileName = clampString(file.name, BLUEPRINT_LIMITS.MAX_FILE_NAME_LENGTH);
      const path = clampString(
        `knowledge-attachments/${userId}/${noteId}/${id}-${safeFileName}`,
        BLUEPRINT_LIMITS.MAX_STORAGE_PATH_LENGTH,
      );
      try {
        await uploadBytes(storageRef(storage, path), file, {
          contentType: file.type || "application/octet-stream",
        });
      } catch (storageError) {
        setSaveError(
          storageError instanceof Error
            ? `Bijlage kon niet worden geüpload naar Firebase Storage: ${storageError.message}`
            : "Bijlage kon niet worden geüpload naar Firebase Storage.",
        );
        continue;
      }

      try {
        await setDoc(doc(db, "users", userId, "attachments", id), {
          id,
          userId,
          noteId,
          storagePath: path,
          fileName: safeFileName,
          mimeType: clampString(file.type || "", BLUEPRINT_LIMITS.MAX_MIME_TYPE_LENGTH),
          fileSize: Math.max(0, Math.round(file.size)),
          createdAt: serverTimestamp(),
        });
        uploaded.push({
          id,
          name: safeFileName,
          size: formatBytes(file.size),
          storagePath: path,
          mimeType: file.type || undefined,
        });
      } catch {
        await deleteObject(storageRef(storage, path)).catch(() => undefined);
        if (authGeneration === authGenerationRef.current) {
          setSaveError("Bijlage kon niet aan deze notitie worden gekoppeld. Probeer opnieuw.");
        }
      }
    }
    if (uploaded.length && authGeneration === authGenerationRef.current) {
      setNotes((current) => current.map((note) => {
        if (note.id !== noteId) return note;
        const merged = new Map(note.attachments.map((item) => [item.id, item]));
        for (const item of uploaded) merged.set(item.id, item);
        return { ...note, attachments: Array.from(merged.values()) };
      }));
    }
  };

  const removeAttachment = async (attachment: Attachment) => {
    if (!activeNote || !userId) return;
    const attachmentPath = `users/${userId}/attachments/${attachment.id}`;
    try {
      await deleteDoc(doc(db, "users", userId, "attachments", attachment.id));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, attachmentPath);
    }
    if (attachment.storagePath) {
      await deleteObject(storageRef(storage, attachment.storagePath)).catch(() => undefined);
    }
    setNotes((current) => current.map((note) => note.id === activeNote.id ? { ...note, attachments: note.attachments.filter((item) => item.id !== attachment.id) } : note));
    setSaved(true);
  };

  const downloadAttachment = async (attachment: Attachment) => {
    const authGeneration = authGenerationRef.current;
    try {
      // Read via Firebase auth and Storage Rules; do not expose bearer download links.
      const file = attachment.file || (attachment.storagePath
        ? await getBlob(storageRef(storage, attachment.storagePath), 100 * 1024 * 1024)
        : null);
      if (!file || authGeneration !== authGenerationRef.current) return;
      const objectUrl = URL.createObjectURL(file);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = attachment.name;
      document.body.appendChild(anchor);
      try {
        anchor.click();
      } finally {
        anchor.remove();
        // Let the browser start the download before releasing the bytes.
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
      }
    } catch {
      if (authGeneration === authGenerationRef.current) {
        setSaveError("Bijlage kon niet worden gedownload. Controleer je verbinding en probeer opnieuw.");
      }
    }
  };

  const handleGoogleAuth = async () => {
    setAuthError("");
    try {
      await signInWithPopup(auth, googleProvider);
      setShowAuth(false);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Inloggen met Google is mislukt.");
    }
  };

  const handleSignOut = async () => {
    if (!(await flushPendingNoteSaves())) {
      setSaveError("Uitloggen gepauzeerd: er zijn nog niet-opgeslagen wijzigingen.");
      return;
    }
    cleanupSubscriptions();
    await signOut(auth);
  };

  const userDisplayName = currentUser?.displayName || currentUser?.email || "Knowledge OS";
  const userInitials = useMemo(() => {
    const source = currentUser?.displayName || currentUser?.email || "JD";
    const parts = source.trim().split(/\s+/);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return source.slice(0, 2).toUpperCase();
  }, [currentUser]);

  const registrationPage = ACCESS_APPLICATIONS_ENABLED && /^\/aanmelden\/?$/.test(window.location.pathname);
  if (!sessionReady) return <main className="loading-screen">Loading your private vault…</main>;
  if (registrationPage && !currentUser) return <RegisterPage />;
  if (!authenticated && currentUser && ACCESS_APPLICATIONS_ENABLED) return <AccessStatus user={currentUser} state={accessState} />;
  if (!authenticated && currentUser) {
    return <main className="access-page"><section className="auth-modal access-card"><h1>Geen toegang</h1><p className="auth-copy">Gebruik een geverifieerd Google account.</p><button className="google-button" onClick={() => void signOut(auth)}>Uitloggen</button></section></main>;
  }
  if (!authenticated) {
    return (
      <>
        <LandingPage onLogin={() => setShowAuth(true)} authError={authError} theme={theme} />
        {showAuth && (
          <AuthModal
            onClose={() => setShowAuth(false)}
            onGoogle={() => void handleGoogleAuth()}
            error={authError}
          />
        )}
      </>
    );
  }
  if (!workspaceReady) return <main className="loading-screen">{saveError || "Loading your private vault…"}</main>;

  const collectionTitle = (activeFolderId ? folderMap.get(activeFolderId)?.name
    : tagFilter ? `#${tagFilter}`
    : noteFilter === "recent" ? "Recently edited"
    : noteFilter === "favorites" ? "Favorites"
    : "All notes") ?? "All notes";

  return (
    <main className="app-shell">
      {mobileNav && <div className="navigation-scrim" onClick={() => setMobileNav(false)} aria-hidden="true" />}
      <aside
        id="workspace-navigation"
        ref={navigationRef}
        className={`sidebar ${mobileNav ? "is-open" : ""}`}
        role={mobileNav ? "dialog" : undefined}
        aria-modal={mobileNav || undefined}
        aria-label="Workspace navigation"
        onKeyDown={(event) => {
          if (!mobileNav || event.key !== "Tab") return;
          const buttons = navigationRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
          const first = buttons?.[0];
          const last = buttons?.[buttons.length - 1];
          if (event.shiftKey && event.target === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && event.target === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
      >
        <div className="brand-row">
          <img src={theme === "dark" ? "/jdlogo-dark-transparent.png" : "/jdlogo-mark-light.png"} alt="" className="brand-logo" />
          <div className="brand-name">Knowledge OS</div>
          <button ref={closeMenuRef} className="icon-button mobile-close" onClick={() => setMobileNav(false)} aria-label="Close navigation"><X size={20} /></button>
        </div>

        <nav className="side-nav" aria-label="Main navigation">
          <NavItem icon={<LayoutGrid size={18} />} label="All notes" active={workspaceView === "notes" && !activeFolderId && noteFilter === "all" && !tagFilter} onClick={() => showNotes()} count={String(notes.length)} />
          <NavItem icon={<Clock3 size={18} />} label="Recently edited" active={workspaceView === "notes" && noteFilter === "recent"} onClick={() => showNotes("recent")} />
          <NavItem icon={<Star size={18} />} label="Favorites" active={workspaceView === "notes" && noteFilter === "favorites"} onClick={() => showNotes("favorites")} count={String(notes.filter((note) => note.favorite).length)} />
          <NavItem icon={<Network size={18} />} label="Knowledge graph" active={workspaceView === "graph"} onClick={showGraph} />
          {isAdmin && <NavItem icon={<ClipboardList size={18} />} label="Aanvragen" active={workspaceView === "applications"} onClick={() => { setWorkspaceView("applications"); setMobileNav(false); }} />}

          <div className="nav-label nav-label-with-action">
            <span>Folders</span>
            <span className="nav-label-buttons">
              <button className={`nav-add-button ${menuEditMode ? "is-active" : ""}`} onClick={() => setMenuEditMode((current) => !current)} aria-label="Edit folders and notes" aria-pressed={menuEditMode} title={menuEditMode ? "Done editing" : "Edit menu"}><Pencil size={16} /></button>
              <button className="nav-add-button" onClick={createFolder} aria-label="Create folder" title="Create folder"><FolderPlus size={18} /></button>
            </span>
          </div>
          {folders.filter((folder) => !folder.parentId).sort((a, b) => a.position - b.position).map((folder) => (
            <FolderTree key={folder.id} folder={folder} folders={folders} activeFolderId={workspaceView === "notes" ? activeFolderId : null}
              expanded={expanded} dropTarget={dropTarget} editMode={menuEditMode}
              onToggle={(id) => setExpanded((current) => ({ ...current, [id]: !current[id] }))}
              onSelect={(id) => showNotes("all", id)}
              onShift={shiftFolder} onDragStart={setDraggedFolderId} onDragOver={handleFolderDragOver} onDrop={handleFolderDrop} onDelete={(id) => void deleteFolder(id)} />
          ))}

          {availableTags.length > 0 && <>
            <div className="nav-label">Tags</div>
            <div className="tags-nav">
              {availableTags.map((tag) => (
                <NavItem key={tag} icon={<Tag size={15} />} label={`#${tag}`} active={workspaceView === "notes" && tagFilter === tag}
                  onClick={() => showNotes("all", null, tag)} count={String(notes.filter((note) => note.tags.includes(tag)).length)} />
              ))}
            </div>
          </>}
        </nav>

        <footer className="sidebar-bottom">
          <div className="profile-row">
            <span className="avatar avatar-large" aria-hidden="true">{userInitials}</span>
            <div className="profile-copy">
              <strong title={userDisplayName}>{userDisplayName}</strong>
              <small><Lock size={12} /> Private workspace</small>
            </div>
            <button className="profile-login" onClick={() => void handleSignOut()} aria-label="Log out" title="Log out"><LogOut size={18} /></button>
          </div>
        </footer>
      </aside>

      <section className="workspace" inert={mobileNav}>
        <header className="topbar">
          <button ref={menuButtonRef} className="icon-button menu-button" onClick={() => setMobileNav(true)} aria-label="Open navigation" aria-expanded={mobileNav} aria-controls="workspace-navigation"><Menu size={21} /></button>
          <div className="breadcrumbs"><span>Personal vault</span><span className="crumb-separator">/</span><strong>{workspaceView === "applications" ? "Aanvragen" : workspaceView === "graph" ? "Knowledge graph" : collectionTitle}</strong></div>
          <div className="topbar-actions">
            <div className="search-box">
              <Search size={16} />
              <input ref={searchInputRef} type="search" value={search} onChange={(event) => {
                setSearch(event.target.value);
                setWorkspaceView("notes");
                setMobileEditor(false);
              }} placeholder="Search notes" aria-label="Search notes" />
              <kbd>Ctrl K</kbd>
            </div>
            <button className="icon-button command-button" onClick={() => setCommandPaletteOpen(true)} aria-label="Open quick actions" title="Quick actions"><span>⌘</span></button>
            <button className="icon-button theme-toggle" onClick={() => setTheme(theme === "light" ? "dark" : "light")} aria-label={`Switch to ${theme === "light" ? "dark" : "light"} mode`}>{theme === "light" ? <Moon size={17} /> : <Sun size={17} />}</button>
            <button className="new-note-button" onClick={() => void createNote()}><Plus size={18} /> New note</button>
          </div>
        </header>

        {workspaceView === "applications" && isAdmin && currentUser ? <ApplicationsDashboard admin={currentUser} /> : workspaceView === "graph" ? <GraphView notes={notes} folders={folders} onSelectNote={openNote} onNewNote={() => void createNote()} /> : <div className={`content-grid ${mobileEditor && activeNote ? "show-editor" : ""}`}>
          <section ref={notesPanelRef} className="notes-panel" aria-labelledby="notes-heading" tabIndex={-1}><div className="panel-heading"><h1 id="notes-heading">{collectionTitle}</h1></div><div className="notes-meta"><span>{filteredNotes.length} notes</span><button onClick={() => setNotes((current) => [...current].sort((a, b) => a.title.localeCompare(b.title)))}>A–Z <ChevronDown size={13} /></button></div><div className="note-list">{filteredNotes.map((note) => <div className="note-card-row" key={note.id}><button className={`note-card ${activeNote?.id === note.id ? "selected" : ""}`} onClick={() => openNote(note.id)}><span className={`note-dot ${folderMap.get(note.folderId)?.color || "violet"}`} /><span className="note-card-body"><strong>{note.title}</strong><span>{note.body.split("\n")[0] || "Empty note"}</span><small>{note.updated} <i /> {note.tags.map((tag) => `#${tag}`).join("  ")}</small></span>{note.favorite && <span className="favorite-star"><Star size={13} fill="currentColor" /></span>}</button>{menuEditMode && <button type="button" className="note-delete-button" onClick={() => void deleteNote(note.id)} aria-label={`Delete ${note.title}`} title={`Delete ${note.title}`}><Trash2 size={13} /></button>}</div>)}{!filteredNotes.length && <div className="empty-state"><Search size={22} /><strong>No notes found</strong><span>Try another search or folder.</span></div>}</div></section>

          {activeNote ? <article ref={editorRef} className="editor-panel"><div className="editor-toolbar"><div className="editor-navigation"><button ref={editorBackRef} className="icon-button editor-back" aria-label="Back to notes" onClick={() => {
            setMobileEditor(false);
            window.requestAnimationFrame(() => notesPanelRef.current?.focus({ preventScroll: true }));
          }}><ArrowLeft size={20} /></button><div className={`status-pill ${statusSaved ? "is-saved" : ""}`}><span /> {statusError || (activeNoteSavePending ? "Saving…" : saved ? "Saved" : "Saving…")}</div>{noteSaveErrors[activeNote.id] && <button type="button" className="icon-button" aria-label="Notitie opnieuw opslaan" title="Notitie opnieuw opslaan" onClick={() => { setSaveError(""); void flushPendingNoteSaves(); }}>Opnieuw</button>}</div><div className="editor-actions"><button className={`icon-button ${activeNote.favorite ? "is-active" : ""}`} onClick={() => void updateNote({ favorite: !activeNote.favorite })} aria-label={activeNote.favorite ? "Remove from favorites" : "Add to favorites"}><Star size={17} fill={activeNote.favorite ? "currentColor" : "none"} /></button><button className="icon-button" onClick={() => fileInputRef.current?.click()} aria-label="Add attachment"><Paperclip size={17} /></button><button className="icon-button" aria-label="Link note"><Link2 size={17} /></button><button className="icon-button note-delete" onClick={() => void deleteNote(activeNote.id)} aria-label={`Delete ${activeNote.title}`} title={`Delete ${activeNote.title}`}><Trash2 size={17} /></button></div></div><div className="editor-content"><div className="editor-kicker"><span className={`note-dot ${folderMap.get(activeNote.folderId)?.color || "violet"}`} /> <select className="note-folder-select" value={activeNote.folderId} onChange={(event) => void updateNote({ folderId: event.target.value })} aria-label="Move note to folder"><option value="">No folder</option>{[...folders].sort((a, b) => a.name.localeCompare(b.name)).map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}</select> <span>·</span> {activeNote.updated}</div><input className="title-input" value={activeNote.title} maxLength={BLUEPRINT_LIMITS.MAX_NOTE_TITLE_LENGTH} onChange={(event) => void updateNote({ title: event.target.value })} aria-label="Note title" /><div className="editor-tags">{activeNote.tags.map((tag) => <button key={tag} type="button" onClick={() => removeTag(tag)} aria-label={`Remove tag ${tag}`}><Hash size={13} />{tag}<X size={11} /></button>)}<input value={tagDraft} maxLength={BLUEPRINT_LIMITS.MAX_TAG_LENGTH} onChange={(event) => setTagDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addTag(); } }} placeholder="Add tag" aria-label="Add tag" /></div><textarea className="note-editor" value={activeNote.body} maxLength={BLUEPRINT_LIMITS.MAX_NOTE_BODY_LENGTH} onChange={(event) => void updateNote({ body: event.target.value })} placeholder="Start writing your note..." aria-label="Note content" />{!!activeNote.attachments.length && <div className="attachments"><div className="section-title"><Paperclip size={15} /> Attachments <span>{activeNote.attachments.length}</span></div>{activeNote.attachments.map((attachment) => <div className="attachment-row" key={attachment.id}><button className="attachment-open" onClick={() => { setSaveError(""); void downloadAttachment(attachment); }} aria-label={`Download ${attachment.name}`}><File size={15} /><span>{attachment.name}<small>{attachment.size}</small></span></button><button aria-label={`Remove ${attachment.name}`} onClick={() => void removeAttachment(attachment)}><X size={14} /></button></div>)}</div>}<div className="linked-section"><div className="section-title"><Link2 size={15} /> Linked notes <span>{notes.filter((item) => item.id !== activeNote.id && item.folderId === activeNote.folderId).length}</span></div>{notes.filter((item) => item.id !== activeNote.id && item.folderId === activeNote.folderId).slice(0, 3).map((note) => <button key={note.id} onClick={() => openNote(note.id)}><File size={15} />{note.title}<ChevronRight size={14} /></button>)}</div></div><footer className="editor-footer"><span>Markdown</span><span>{activeNote.body.split(/\s+/).filter(Boolean).length} words</span><span>Private</span></footer><input ref={fileInputRef} className="visually-hidden" type="file" multiple onChange={addAttachments} /></article> : <article className="editor-panel"><div className="empty-state"><File size={22} /><strong>No note selected</strong><span>Create a note or pick one from the list.</span><button className="new-note-button" onClick={() => void createNote()}><Plus size={15} /> New note</button></div></article>}
        </div>}
      </section>
      {commandPaletteOpen && <CommandPalette onClose={() => setCommandPaletteOpen(false)} onNewNote={() => { setCommandPaletteOpen(false); void createNote(); }} onNewFolder={() => { setCommandPaletteOpen(false); createFolder(); }} onAllNotes={() => { setCommandPaletteOpen(false); showNotes(); }} onFavorites={() => { setCommandPaletteOpen(false); showNotes("favorites"); }} onRecent={() => { setCommandPaletteOpen(false); showNotes("recent"); }} onGraph={() => { setCommandPaletteOpen(false); showGraph(); }} onToggleTheme={() => { setCommandPaletteOpen(false); setTheme(theme === "light" ? "dark" : "light"); }} />}
      {folderModalOpen && <FolderModal name={folderNameDraft} parentId={folderParentDraft} folders={folders} error={folderFormError} onNameChange={setFolderNameDraft} onParentChange={setFolderParentDraft} onClose={() => setFolderModalOpen(false)} onSubmit={(name, parentId) => void saveNewFolder(name, parentId)} />}
      {showAuth && <AuthModal onClose={() => setShowAuth(false)} onGoogle={() => void handleGoogleAuth()} error={authError} />}
    </main>
  );
}

function FolderTree({ folder, folders, activeFolderId, expanded, dropTarget, editMode, onToggle, onSelect, onShift, onDragStart, onDragOver, onDrop, onDelete }: { folder: FolderItem; folders: FolderItem[]; activeFolderId: string | null; expanded: Record<string, boolean>; dropTarget: { id: string; mode: "before" | "inside" | "after" } | null; editMode: boolean; onToggle: (id: string) => void; onSelect: (id: string) => void; onShift: (id: string, delta: number) => void; onDragStart: (id: string) => void; onDragOver: (event: React.DragEvent<HTMLDivElement>, id: string) => void; onDrop: (event: React.DragEvent<HTMLDivElement>, id: string) => void; onDelete: (id: string) => void }) {
  const children = folders.filter((item) => item.parentId === folder.id).sort((a, b) => a.position - b.position);
  const siblings = folders.filter((item) => item.parentId === folder.parentId).sort((a, b) => a.position - b.position);
  const siblingIndex = siblings.findIndex((item) => item.id === folder.id);
  const dropMode = dropTarget?.id === folder.id ? dropTarget.mode : "";
  return <div className="folder-tree"><div className={`folder-drop-row ${dropMode ? `drop-${dropMode}` : ""}${editMode ? " is-editing" : ""}`} draggable onDragStart={() => onDragStart(folder.id)} onDragOver={(event) => onDragOver(event, folder.id)} onDrop={(event) => void onDrop(event, folder.id)}><div className={`nav-item folder-item ${activeFolderId === folder.id ? "active" : ""}`}><div className="folder-main">{children.length ? <button type="button" className="tree-toggle" onClick={() => onToggle(folder.id)} aria-label={`${expanded[folder.id] ? "Collapse" : "Expand"} ${folder.name}`} aria-expanded={Boolean(expanded[folder.id])}>{expanded[folder.id] ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</button> : <span className="tree-spacer" aria-hidden="true" />}<button type="button" className="folder-select" onClick={() => onSelect(folder.id)} aria-current={activeFolderId === folder.id ? "page" : undefined} title={folder.name}><Folder size={16} /><span>{folder.name}</span></button></div><span className="folder-row-actions"><button type="button" className="folder-move-button" disabled={siblingIndex <= 0} onClick={() => void onShift(folder.id, -1)} aria-label={`Move ${folder.name} up`} title={siblingIndex <= 0 ? "Already first" : `Move ${folder.name} up`}><ChevronUp size={13} /></button><button type="button" className="folder-move-button" disabled={siblingIndex === siblings.length - 1} onClick={() => void onShift(folder.id, 1)} aria-label={`Move ${folder.name} down`} title={siblingIndex === siblings.length - 1 ? "Already last" : `Move ${folder.name} down`}><ChevronDown size={13} /></button><span className="folder-drag-handle" title={`Drag ${folder.name} to reorder`} aria-label={`Drag ${folder.name} to reorder`}><GripVertical size={15} aria-hidden="true" /></span>{editMode && <button type="button" className="folder-move-button folder-delete-button" onClick={() => onDelete(folder.id)} aria-label={`Delete ${folder.name}`} title={`Delete ${folder.name}`}><Trash2 size={13} /></button>}</span></div></div>{expanded[folder.id] && children.map((child) => <div className="nested-folder" key={child.id}><FolderTree folder={child} folders={folders} activeFolderId={activeFolderId} expanded={expanded} dropTarget={dropTarget} onToggle={onToggle} onSelect={onSelect} onShift={onShift} onDragStart={onDragStart} onDragOver={onDragOver} onDrop={onDrop} onDelete={onDelete} editMode={editMode} /></div>)}</div>;
}

function AuthModal({ onClose, onGoogle, error, locked = false }: { onClose: () => void; onGoogle: () => void; error?: string; locked?: boolean }) {
  return (
    <div className={`modal-backdrop ${locked ? "auth-locked" : ""}`} role="presentation" onMouseDown={locked ? undefined : onClose}>
      <section className="auth-modal" role="dialog" aria-modal="true" aria-labelledby="auth-title" onMouseDown={(event) => event.stopPropagation()}>
        {!locked && <button className="modal-close" onClick={onClose} aria-label="Close"><X size={17} /></button>}
        <div className="auth-icon"><Lock size={19} /></div>
        <p className="eyebrow">Privéwerkruimte</p>
        <h2 id="auth-title">Inloggen</h2>
        <p className="auth-copy">{ACCESS_APPLICATIONS_ENABLED ? "Log in met je accountnaam en wachtwoord. Heb je al een gekoppeld Google account? Gebruik dan de Google knop." : "Gebruik je bestaande Google account om je privéwerkruimte te openen."}</p>
        {error && <p className="auth-error" role="alert">{error}</p>}
        {ACCESS_APPLICATIONS_ENABLED && <><PasswordLogin /><div className="auth-divider">of</div></>}
        <button className="google-button" onClick={onGoogle}><span>G</span> Doorgaan met Google</button>
        {ACCESS_APPLICATIONS_ENABLED && <a className="auth-switch access-link" href="/aanmelden">Toegang aanvragen</a>}
      </section>
    </div>
  );
}

function NavItem({ icon, label, count, active, onClick }: { icon: React.ReactNode; label: string; count?: string; active?: boolean; onClick?: () => void }) {
  return <button className={`nav-item ${active ? "active" : ""}`} aria-current={active ? "page" : undefined} onClick={onClick}><span>{icon}<span className="nav-item-label">{label}</span></span>{count && <small>{count}</small>}</button>;
}

function FolderModal({ name, parentId, folders, error, onNameChange, onParentChange, onClose, onSubmit }: { name: string; parentId: string | null; folders: FolderItem[]; error?: string; onNameChange: (name: string) => void; onParentChange: (parentId: string | null) => void; onClose: () => void; onSubmit: (name: string, parentId: string | null) => void }) {
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (trimmedName) onSubmit(trimmedName, parentId);
  };

  return <div className="modal-backdrop" role="presentation" onMouseDown={onClose}><section className="folder-modal" role="dialog" aria-modal="true" aria-labelledby="folder-modal-title" onMouseDown={(event) => event.stopPropagation()}><button className="modal-close" onClick={onClose} aria-label="Close"><X size={17} /></button><div className="auth-icon"><FolderPlus size={19} /></div><p className="eyebrow">Organize your vault</p><h2 id="folder-modal-title">New folder</h2><p className="auth-copy">Create a folder at the root or inside another folder. It will be saved immediately.</p>{error && <p className="auth-error" role="alert">{error}</p>}<form className="folder-form" onSubmit={handleSubmit}><label>Folder name<input autoFocus value={name} maxLength={BLUEPRINT_LIMITS.MAX_FOLDER_NAME_LENGTH} onChange={(event) => onNameChange(event.target.value)} placeholder="e.g. Client research" required /></label><label>Location<select value={parentId || ""} onChange={(event) => onParentChange(event.target.value || null)}><option value="">Root folders</option>{folders.slice().sort((a, b) => a.name.localeCompare(b.name)).map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}</select></label><div className="folder-form-actions"><button type="button" className="modal-secondary" onClick={onClose}>Cancel</button><button type="submit" className="new-note-button">Create folder</button></div></form></section></div>;
}

function CommandPalette({ onClose, onNewNote, onNewFolder, onAllNotes, onFavorites, onRecent, onGraph, onToggleTheme }: { onClose: () => void; onNewNote: () => void; onNewFolder: () => void; onAllNotes: () => void; onFavorites: () => void; onRecent: () => void; onGraph: () => void; onToggleTheme: () => void }) {
  const dialogRef = useRef<HTMLElement>(null);
  const firstActionRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    firstActionRef.current?.focus();
    return () => previousFocus?.focus();
  }, []);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab") return;
    const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>("button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled])") || []);
    if (!focusable.length) return;
    const currentIndex = focusable.indexOf(document.activeElement as HTMLElement);
    const nextIndex = event.shiftKey
      ? currentIndex <= 0 ? focusable.length - 1 : currentIndex - 1
      : currentIndex === focusable.length - 1 ? 0 : currentIndex + 1;
    event.preventDefault();
    focusable[nextIndex]?.focus();
  };

  return <div className="command-backdrop" role="presentation" onMouseDown={onClose}><section ref={dialogRef} className="command-palette" role="dialog" aria-modal="true" aria-labelledby="command-title" onKeyDown={handleKeyDown} onMouseDown={(event) => event.stopPropagation()}><div className="command-heading"><div><p className="eyebrow">Quick actions</p><h2 id="command-title">What do you want to do?</h2></div><button className="modal-close" onClick={onClose} aria-label="Close quick actions"><X size={17} /></button></div><div className="command-list"><CommandAction buttonRef={firstActionRef} icon={<Plus size={16} />} label="New note" shortcut="Ctrl N" onClick={onNewNote} /><CommandAction icon={<FolderPlus size={16} />} label="New folder" onClick={onNewFolder} /><CommandAction icon={<LayoutGrid size={16} />} label="Show all notes" onClick={onAllNotes} /><CommandAction icon={<Star size={16} />} label="Show favorites" onClick={onFavorites} /><CommandAction icon={<Clock3 size={16} />} label="Show recently edited" onClick={onRecent} /><CommandAction icon={<Network size={16} />} label="Open knowledge graph" onClick={onGraph} /><CommandAction icon={<Moon size={16} />} label="Toggle appearance" onClick={onToggleTheme} /></div><p className="command-hint">Press Esc to close</p></section></div>;
}

function CommandAction({ buttonRef, icon, label, shortcut, onClick }: { buttonRef?: React.RefObject<HTMLButtonElement | null>; icon: React.ReactNode; label: string; shortcut?: string; onClick: () => void }) {
  return <button ref={buttonRef} className="command-action" onClick={onClick}><span>{icon}{label}</span>{shortcut && <kbd>{shortcut}</kbd>}</button>;
}

function GraphView({ notes, folders, onSelectNote, onNewNote }: { notes: Note[]; folders: FolderItem[]; onSelectNote: (noteId: string) => void; onNewNote: () => void }) {
  const folderMap = useMemo(() => new Map(folders.map((folder) => [folder.id, folder])), [folders]);
  const centerNote = notes[0];
  const connectedNotes = useMemo(() => {
    if (!centerNote) return [];
    return notes
      .filter((item) => item.id !== centerNote.id)
      .sort((a, b) => {
        const aShared = (a.folderId && a.folderId === centerNote.folderId ? 2 : 0)
          + a.tags.filter((tag) => centerNote.tags.includes(tag)).length;
        const bShared = (b.folderId && b.folderId === centerNote.folderId ? 2 : 0)
          + b.tags.filter((tag) => centerNote.tags.includes(tag)).length;
        return bShared - aShared;
      })
      .slice(0, 3);
  }, [centerNote, notes]);

  const slotClasses = ["node-one", "node-two", "node-three"] as const;
  const lineCoords = [
    { x2: 19, y2: 28 },
    { x2: 23, y2: 76 },
    { x2: 77, y2: 77 },
  ];

  return (
    <section className="graph-view">
      <div className="graph-heading">
        <div>
          <p className="eyebrow">Explore connections</p>
          <h1>Knowledge graph</h1>
          <p>See the ideas, projects and principles that shape your vault.</p>
        </div>
        <span className="graph-readonly"><Network size={15} /> Read-only map</span>
      </div>
      <div className="graph-canvas">
        {centerNote ? (
          <>
            <svg className="graph-links" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              {connectedNotes.map((note, idx) => (
                <line key={note.id} x1="50" y1="50" x2={lineCoords[idx].x2} y2={lineCoords[idx].y2} />
              ))}
            </svg>
            <button type="button" className="graph-node node-center" onClick={() => onSelectNote(centerNote.id)}>
              <strong>{centerNote.title || "Untitled note"}</strong>
              <span>{connectedNotes.length} {connectedNotes.length === 1 ? "connection" : "connections"}</span>
            </button>
            {connectedNotes.map((note, idx) => {
              const color = folderMap.get(note.folderId)?.color || "violet";
              const label = folderMap.get(note.folderId)?.name || (note.tags[0] ? `#${note.tags[0]}` : "Note");
              return (
                <button
                  type="button"
                  key={note.id}
                  className={`graph-node ${slotClasses[idx]}`}
                  onClick={() => onSelectNote(note.id)}
                >
                  <span className={`graph-node-dot ${color}`} />
                  <strong>{note.title || "Untitled note"}</strong>
                  <span>{label}</span>
                </button>
              );
            })}
          </>
        ) : (
          <div className="empty-state" style={{ position: "relative", zIndex: 2, height: "100%", justifyContent: "center" }}>
            <Network size={22} />
            <strong>Your knowledge graph is empty</strong>
            <span>Create your first note to see connections appear here.</span>
            <button className="new-note-button" onClick={onNewNote}><Plus size={15} /> New note</button>
          </div>
        )}
      </div>
      <div className="graph-footer">
        <span><Network size={15} /> {notes.length} {notes.length === 1 ? "note" : "notes"} in this view</span>
        <span><span className="legend-dot" /> Notes <span className="legend-dot blue-dot" /> Folders <span className="legend-dot mint-dot" /> Tags</span>
      </div>
    </section>
  );
}

function formatBytes(bytes: number) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, index)).toFixed(index ? 1 : 0)} ${units[index]}`;
}

export default App;
