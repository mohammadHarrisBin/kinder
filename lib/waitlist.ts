// Optional durable storage for the waitlist.
//
// The rest of the site keeps using the local SQLite file. On a free host with an
// ephemeral disk (Render free web service), that file is lost on every restart or
// sleep. When WAITLIST_DATABASE_URL is set (a free Neon Postgres connection string,
// no card), the waitlist lives in Postgres instead and survives restarts.
// When it is not set, the waitlist uses the SQLite file as before.
import { Pool } from "pg";

export interface WaitlistInput {
  contact: string;
  contactType: "email" | "wallet";
  consentVersion: string;
  consentText: string;
}

/** The Postgres connection string, or "" when the waitlist uses SQLite. */
export function waitlistPgUrl(): string {
  return (process.env.WAITLIST_DATABASE_URL || "").trim();
}

export function waitlistStore(): "postgres" | "sqlite" {
  return waitlistPgUrl() ? "postgres" : "sqlite";
}

let pool: Pool | null = null;
let ready: Promise<void> | null = null;

function getPool(): Pool {
  const url = waitlistPgUrl();
  if (!url) throw new Error("WAITLIST_DATABASE_URL is not set");
  if (!pool) {
    const sslDisabled = /[?&]sslmode=disable\b/.test(url);
    pool = new Pool({
      connectionString: url,
      ssl: sslDisabled ? undefined : { rejectUnauthorized: false },
      max: 3,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 10_000,
    });
    // An idle connection error must not crash the site.
    pool.on("error", (err) => {
      console.error("[waitlist] postgres pool error:", err.message);
    });
  }
  return pool;
}

function ensureTable(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await getPool().query(
        `CREATE TABLE IF NOT EXISTS waitlist (
           id BIGSERIAL PRIMARY KEY,
           contact TEXT NOT NULL UNIQUE,
           contact_type TEXT NOT NULL CHECK (contact_type IN ('email', 'wallet')),
           consent_version TEXT NOT NULL,
           consent_text TEXT NOT NULL,
           created_at TEXT NOT NULL
         )`,
      );
    })().catch((err) => {
      // Try again on the next request instead of caching a failed start.
      ready = null;
      throw err;
    });
  }
  return ready;
}

export async function pgWaitlistCount(): Promise<number> {
  await ensureTable();
  const res = await getPool().query<{ count: number }>("SELECT COUNT(*)::int AS count FROM waitlist");
  return Number(res.rows[0]?.count ?? 0);
}

export async function pgAddWaitlistEntry(input: WaitlistInput): Promise<{ added: boolean; count: number }> {
  await ensureTable();
  const res = await getPool().query(
    `INSERT INTO waitlist (contact, contact_type, consent_version, consent_text, created_at)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (contact) DO NOTHING`,
    [input.contact, input.contactType, input.consentVersion, input.consentText, new Date().toISOString()],
  );
  return { added: Number(res.rowCount ?? 0) > 0, count: await pgWaitlistCount() };
}
