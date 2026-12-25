import { NextRequest, NextResponse } from "next/server";
import { getAddress, isAddress } from "ethers";
import { loadOwnerConfig } from "@/lib/config";
import { waitlistConsentText, WAITLIST_CONSENT_VERSION } from "@/lib/consent";
import { addWaitlistEntry, waitlistCount } from "@/lib/store";

export const dynamic = "force-dynamic";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function bad(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

export async function GET() {
  try {
    return NextResponse.json({ count: await waitlistCount() });
  } catch (err) {
    return bad(`Waitlist storage is not available right now: ${err instanceof Error ? err.message : String(err)}`, 503);
  }
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad("Invalid JSON body");
  }

  if (typeof body.contact !== "string") return bad("Enter an email or wallet address");
  const raw = body.contact.trim();
  if (!raw || raw.length > 120) return bad("Enter an email or wallet address");

  let contact: string;
  let contactType: "email" | "wallet";
  if (raw.includes("@")) {
    const email = raw.toLowerCase();
    if (!EMAIL.test(email)) return bad("That email does not look right");
    contact = email;
    contactType = "email";
  } else if (isAddress(raw)) {
    contact = getAddress(raw).toLowerCase();
    contactType = "wallet";
  } else {
    return bad("Enter a valid email or wallet address (0x...)");
  }

  if (body.consent !== true) {
    return bad("Please tick the consent box so we can store your contact");
  }

  const owner = loadOwnerConfig();
  const consentText = waitlistConsentText(owner.projectName);
  let result: { added: boolean; count: number };
  try {
    result = await addWaitlistEntry({
      contact,
      contactType,
      consentVersion: WAITLIST_CONSENT_VERSION,
      consentText,
    });
  } catch (err) {
    return bad(`Waitlist storage is not available right now: ${err instanceof Error ? err.message : String(err)}`, 503);
  }

  return NextResponse.json(
    { ok: true, added: result.added, count: result.count, contactType },
    { status: result.added ? 201 : 200 },
  );
}
