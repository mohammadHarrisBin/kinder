"use client";

import { useState } from "react";
import { waitlistConsentText } from "@/lib/consent";

// Waitlist form for the /early page. Same API as the landing page form:
// stores the email (or wallet address) in the waitlist table of the registry DB.
export default function EarlyWaitlist({
  projectName,
  initialCount,
}: {
  projectName: string;
  initialCount: number;
}) {
  const [contact, setContact] = useState("");
  const [consent, setConsent] = useState(false);
  const [state, setState] = useState<"idle" | "submitting" | "done" | "error">("idle");
  const [message, setMessage] = useState("");
  const [count, setCount] = useState(initialCount);
  const [joined, setJoined] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setMessage("");
    if (!contact.trim()) {
      setState("error");
      setMessage("Enter your email address.");
      return;
    }
    if (!consent) {
      setState("error");
      setMessage("Tick the consent box first.");
      return;
    }
    setState("submitting");
    try {
      const res = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ contact: contact.trim(), consent: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not join the waitlist");
      setCount(data.count);
      setJoined(contact.trim());
      setState("done");
      setContact("");
      setConsent(false);
    } catch (err) {
      setState("error");
      setMessage(err instanceof Error ? err.message : "Could not join the waitlist");
    }
  }

  if (state === "done") {
    return (
      <div className="waitlist-thanks" role="status">
        <span className="thanks-mark" aria-hidden="true">
          ✓
        </span>
        <h3>Thank you. You are on the list.</h3>
        <p>
          We saved <span className="mono">{joined}</span> for early access. We will only use it to
          contact you about {projectName}.
        </p>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => {
            setState("idle");
            setJoined("");
          }}
        >
          Add another email
        </button>
      </div>
    );
  }

  return (
    <form className="waitlist-form" onSubmit={handleSubmit} noValidate>
      <div className="waitlist-count">
        <span className="waitlist-count-num">{count}</span>
        <span className="waitlist-count-label">
          {count === 1 ? "person is" : "people are"} already on the waitlist
        </span>
      </div>
      <label htmlFor="early-email">Email address</label>
      <input
        id="early-email"
        className="waitlist-input"
        type="email"
        inputMode="email"
        autoComplete="email"
        placeholder="you@example.com"
        value={contact}
        onChange={(e) => setContact(e.target.value)}
        disabled={state === "submitting"}
      />
      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          disabled={state === "submitting"}
        />
        <span>{waitlistConsentText(projectName)}</span>
      </label>
      {message && (
        <p className="form-error" role="alert">
          {message}
        </p>
      )}
      <button type="submit" className="btn btn-primary btn-block" disabled={state === "submitting"}>
        {state === "submitting" ? "Saving..." : "Join the waitlist"}
      </button>
      <p className="hint">
        One entry per email. Stored in the registry database only. No spam. Ask us to remove it at
        any time.
      </p>
    </form>
  );
}
