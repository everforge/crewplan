import { useState, type FormEvent } from "react";
import { api, type User } from "../api";

export function AuthPage({ onSignedIn }: { onSignedIn: (u: User) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      const body = mode === "login" ? { email, password } : { email, name, password };
      onSignedIn(await api<User>("POST", `/api/auth/${mode}`, body));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="auth">
      <h1>Crewplan</h1>
      <p className="muted">Shift rosters that respect skills, availability and labor rules.</p>
      <form onSubmit={submit} className="card stack">
        <h2>{mode === "login" ? "Sign in" : "Create an account"}</h2>
        <label>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus /></label>
        {mode === "signup" && <label>Name<input value={name} onChange={(e) => setName(e.target.value)} required /></label>}
        <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={mode === "signup" ? 8 : 1} /></label>
        {error && <p className="error">{error}</p>}
        <button type="submit">{mode === "login" ? "Sign in" : "Sign up"}</button>
        <button type="button" className="link" onClick={() => setMode(mode === "login" ? "signup" : "login")}>
          {mode === "login" ? "New here? Create an account" : "Have an account? Sign in"}
        </button>
      </form>
    </div>
  );
}
