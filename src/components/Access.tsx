import { useEffect, useState, type FormEvent } from "react";
import {
  createUserWithEmailAndPassword, reload, sendEmailVerification,
  sendPasswordResetEmail, signInWithEmailAndPassword, signOut, updateProfile, type User,
} from "firebase/auth";
import { limit, onSnapshot, query, where, type Timestamp } from "firebase/firestore";
import { ArrowLeft, ArrowRight, ShieldCheck } from "lucide-react";
import { auth } from "../lib/firebase";
import { applicationsRef, reviewApplication, submitApplication, type AccessState } from "../lib/access";

const back = () => window.location.replace("/");
const actionSettings = () => ({ url: new URL("/", window.location.origin).href });
const statusLabels = { pending: "In afwachting", approved: "Goedgekeurd", rejected: "Afgewezen" };

export function RegisterPage() {
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || name.trim().length < 2) return;
    setBusy(true);
    setError("");
    try {
      const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
      try {
        await submitApplication(credential.user, name);
        await updateProfile(credential.user, { displayName: name.trim() });
        await sendEmailVerification(credential.user, actionSettings());
      } catch {
        setError("Je account bestaat. Open de accountstatus om je aanvraag of verificatiemail af te ronden.");
        return;
      }
      back();
    } catch {
      setError("Registreren is niet gelukt. Controleer je gegevens of probeer in te loggen als je al een account hebt.");
    } finally { setBusy(false); }
  }
  return <main className="access-page">
    <a className="access-back" href="/"><ArrowLeft size={17} /> Knowledge OS</a>
    <section className="auth-modal access-card" aria-labelledby="register-title">
      <div className="auth-icon"><ShieldCheck size={19} /></div>
      <p className="eyebrow">Knowledge OS</p>
      <h1 id="register-title">Toegang aanvragen</h1>
      <p className="auth-copy">Maak je account aan en bevestig je e-mailadres. Een beheerder beoordeelt daarna je aanvraag. Tot die tijd blijft je werkruimte gesloten.</p>
      <form onSubmit={register}>
        <label>Volledige naam<input autoComplete="name" required minLength={2} maxLength={120} value={name} onChange={e => setName(e.target.value)} /></label>
        <label>E-mailadres <span>Dit is je accountnaam.</span><input type="email" autoComplete="username" required maxLength={254} value={email} onChange={e => setEmail(e.target.value)} /></label>
        <label>Wachtwoord <span>Minimaal 12 tekens.</span><input type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={password} onChange={e => setPassword(e.target.value)} /></label>
        {error && <p className="auth-error" role="alert">{error}</p>}
        <button className="new-note-button auth-submit" disabled={busy}>{busy ? "Aanvraag indienen…" : "Aanvraag indienen"}<ArrowRight size={16} /></button>
      </form>
      <a className="auth-switch access-link" href="/inloggen">Terug naar inloggen</a>
    </section>
  </main>;
}

export function PasswordLogin() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage("");
    try { await signInWithEmailAndPassword(auth, email.trim(), password); }
    catch { setMessage("Inloggen is niet gelukt. Controleer je accountnaam en wachtwoord."); }
    finally { setBusy(false); }
  }
  async function reset() {
    if (!email.trim() || !email.includes("@")) { setMessage("Vul eerst je e-mailadres in."); return; }
    try { await sendPasswordResetEmail(auth, email.trim(), actionSettings()); } catch { /* No account enumeration. */ }
    setMessage("Als dit adres bij een account hoort, ontvang je instructies om je wachtwoord te herstellen.");
  }
  return <form onSubmit={submit}>
    <label>Accountnaam (e-mailadres)<input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} /></label>
    <label>Wachtwoord<input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} /></label>
    {message && <p className="auth-copy" role="status">{message}</p>}
    <button className="new-note-button auth-submit" disabled={busy}>{busy ? "Inloggen…" : "Inloggen"}</button>
    <button className="auth-switch" type="button" onClick={() => void reset()}>Wachtwoord vergeten?</button>
  </form>;
}

export function AccessStatus({ user, state }: { user: User; state: AccessState }) {
  const [name, setName] = useState(user.displayName || "");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const password = user.providerData.some(provider => provider.providerId === "password");
  const heading = state === "unavailable" ? "Status niet beschikbaar" : state === "rejected" ? "Aanvraag afgewezen" : state === "verify" ? "Bevestig je e-mailadres" : state === "missing" ? "Aanvraag afmaken" : "Aanvraag in behandeling";
  async function refresh() {
    setBusy(true);
    try { await reload(user); await user.getIdToken(true); back(); }
    catch { setMessage("Vernieuwen is niet gelukt. Probeer opnieuw."); setBusy(false); }
  }
  async function finish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try { await submitApplication(user, name); await updateProfile(user, { displayName: name.trim() }); if (!user.emailVerified) await sendEmailVerification(user, actionSettings()); back(); }
    catch { setMessage("Aanvraag opslaan of mailen is niet gelukt. Vernieuw eerst je status en probeer opnieuw."); }
    finally { setBusy(false); }
  }
  return <main className="access-page"><section className="auth-modal access-card" aria-labelledby="state-title">
    <p className="eyebrow">Knowledge OS</p><h1 id="state-title">{heading}</h1>
    <p className="auth-copy">{state === "unavailable" ? "We kunnen je toegang nu niet controleren. Je werkruimte blijft gesloten." : state === "verify" ? "Open de link in je mailbox en vernieuw daarna je status." : state === "rejected" ? "Deze aanvraag geeft geen toegang tot de werkruimte." : state === "missing" && !password ? "Gebruik een account met e-mailadres en wachtwoord om toegang aan te vragen." : "Je privéwerkruimte opent na goedkeuring door de beheerder."}</p>
    {state === "missing" && password && <form onSubmit={finish}><label>Volledige naam<input required minLength={2} maxLength={120} value={name} onChange={e => setName(e.target.value)} /></label><button className="new-note-button auth-submit" disabled={busy}>Aanvraag indienen</button></form>}
    {state === "verify" && <button className="google-button" disabled={busy} onClick={async () => { setBusy(true); try { await sendEmailVerification(user, actionSettings()); setMessage("Verificatiemail opnieuw verstuurd."); } catch { setMessage("Versturen is niet gelukt. Probeer later opnieuw."); } finally { setBusy(false); } }}>Verificatiemail opnieuw sturen</button>}
    {message && <p className="auth-copy" role="status">{message}</p>}
    <button className="auth-switch" disabled={busy} onClick={() => void refresh()}>Status vernieuwen</button>
    <button className="auth-switch" disabled={busy} onClick={async () => { try { await signOut(auth); back(); } catch { setMessage("Uitloggen is niet gelukt."); } }}>Uitloggen</button>
  </section></main>;
}

type Row = { uid: string; displayName: string; email: string; status: keyof typeof statusLabels; createdAt?: Timestamp };
export function ApplicationsDashboard({ admin }: { admin: User }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [filter, setFilter] = useState<keyof typeof statusLabels>("pending");
  const [ready, setReady] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    setReady(false);
    setRows([]);
    return onSnapshot(query(applicationsRef, where("status", "==", filter), limit(100)), snapshot => {
      setRows(snapshot.docs.map(d => ({ ...d.data(), uid: d.id }) as Row).sort((a,b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0)));
      setReady(true);
    }, () => { setMessage("Aanvragen konden niet worden opgehaald."); setReady(true); });
  }, [filter]);
  async function review(row: Row, status: "approved" | "rejected") {
    setMessage("");
    setBusy(row.uid);
    try { await reviewApplication(row.uid, admin.uid, status); setMessage(status === "approved" ? "Aanvraag goedgekeurd." : "Aanvraag afgewezen."); }
    catch { setMessage("De status kon niet worden gewijzigd. Mogelijk is de aanvraag al beoordeeld."); }
    finally { setBusy(null); }
  }
  return <section className="applications-panel" aria-labelledby="applications-title">
    <p className="eyebrow">Beheer</p><h1 id="applications-title">Aanvragen</h1>
    <p className="auth-copy">Beoordeel aanvragen voor een privéwerkruimte. Een goedgekeurd account krijgt toegang zodra het e-mailadres is bevestigd.</p>
    <label className="applications-filter">Status <select value={filter} onChange={e => { setMessage(""); setFilter(e.target.value as keyof typeof statusLabels); }}>{Object.entries(statusLabels).map(([v,label]) => <option key={v} value={v}>{label}</option>)}</select></label>
    {message && <p role="status">{message}</p>}
    {!ready ? <p>Aanvragen laden…</p> : !rows.length ? <p>Geen aanvragen in deze status.</p> : <ul className="application-list">{rows.map(row => <li key={row.uid}>
      <div><strong>{row.displayName}</strong><span>{row.email}</span><small>{row.createdAt?.toDate().toLocaleDateString("nl-NL")}</small></div>
      {row.status === "pending" && <div className="application-actions"><button className="new-note-button" disabled={busy !== null} onClick={() => void review(row,"approved")}>Goedkeuren</button><button className="google-button" disabled={busy !== null} onClick={() => void review(row,"rejected")}>Afwijzen</button></div>}
    </li>)}</ul>}
  </section>;
}
