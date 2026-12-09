import { createHmac, timingSafeEqual } from "crypto";
import type { NextResponse } from "next/server";

export const PARTNER_SESSION_COOKIE = "osmida_partner_session";

const SESSION_TTL_SECONDS = 12 * 60 * 60;

interface PartnerSessionPayload {
  partnerId: string;
  expiresAt: number;
}

function getSessionSecret(): string | null {
  return process.env.PARTNER_SESSION_SECRET || null;
}

export function createPartnerSessionToken(
  partnerId: string,
  secret: string,
  now = Date.now()
): string {
  const payload: PartnerSessionPayload = {
    partnerId,
    expiresAt: Math.floor(now / 1000) + SESSION_TTL_SECONDS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(encodedPayload).digest("base64url");

  return `${encodedPayload}.${signature}`;
}

export function verifyPartnerSessionToken(
  token: string,
  secret: string,
  now = Date.now()
): PartnerSessionPayload | null {
  const [encodedPayload, signature, extra] = token.split(".");
  if (!encodedPayload || !signature || extra) return null;

  const expectedSignature = createHmac("sha256", secret)
    .update(encodedPayload)
    .digest();
  const suppliedSignature = Buffer.from(signature, "base64url");

  if (
    suppliedSignature.length !== expectedSignature.length ||
    !timingSafeEqual(suppliedSignature, expectedSignature)
  ) {
    return null;
  }

  try {
    const payload = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8")
    ) as Partial<PartnerSessionPayload>;

    if (
      typeof payload.partnerId !== "string" ||
      !payload.partnerId ||
      typeof payload.expiresAt !== "number" ||
      payload.expiresAt <= Math.floor(now / 1000)
    ) {
      return null;
    }

    return { partnerId: payload.partnerId, expiresAt: payload.expiresAt };
  } catch {
    return null;
  }
}

export function getPartnerSession(request: Request): PartnerSessionPayload | null {
  const secret = getSessionSecret();
  if (!secret) return null;

  const cookie = request.headers
    .get("cookie")
    ?.split(";")
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${PARTNER_SESSION_COOKIE}=`));

  if (!cookie) return null;

  const token = cookie.slice(PARTNER_SESSION_COOKIE.length + 1);
  return verifyPartnerSessionToken(token, secret);
}

export function setPartnerSessionCookie(
  response: NextResponse,
  partnerId: string
): void {
  const secret = getSessionSecret();
  if (!secret) {
    throw new Error("PARTNER_SESSION_SECRET is not configured");
  }

  response.cookies.set(PARTNER_SESSION_COOKIE, createPartnerSessionToken(partnerId, secret), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/api/partner",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearPartnerSessionCookie(response: NextResponse): void {
  response.cookies.set(PARTNER_SESSION_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/api/partner",
    maxAge: 0,
  });
}
