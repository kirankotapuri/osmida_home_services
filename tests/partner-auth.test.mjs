import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getPartnerSession,
  PARTNER_SESSION_COOKIE,
  createPartnerSessionToken,
  verifyPartnerSessionToken,
} from "../lib/auth/partnerSession.ts";
import { hashPartnerPin, verifyPartnerPin } from "../lib/auth/partnerPin.ts";

test("partner sessions reject tampered and expired tokens", () => {
  const secret = "test-only-partner-session-secret";
  const now = 1_800_000_000_000;
  const token = createPartnerSessionToken("partner-123", secret, now);

  assert.equal(verifyPartnerSessionToken(token, secret, now)?.partnerId, "partner-123");
  assert.equal(verifyPartnerSessionToken(`${token}x`, secret, now), null);
  assert.equal(verifyPartnerSessionToken(token, "different-secret", now), null);
  assert.equal(verifyPartnerSessionToken(token, secret, now + 13 * 60 * 60 * 1000), null);
});

test("partner sessions are read only from a valid cookie", () => {
  const previousSecret = process.env.PARTNER_SESSION_SECRET;
  const secret = "test-only-partner-session-secret";
  process.env.PARTNER_SESSION_SECRET = secret;

  try {
    const token = createPartnerSessionToken("partner-123", secret);
    const request = new Request("https://osmida.test/api/partner/jobs", {
      headers: { cookie: `${PARTNER_SESSION_COOKIE}=${token}` },
    });

    assert.equal(getPartnerSession(request)?.partnerId, "partner-123");
    assert.equal(
      getPartnerSession(
        new Request("https://osmida.test/api/partner/jobs", {
          headers: { cookie: `${PARTNER_SESSION_COOKIE}=invalid` },
        })
      ),
      null
    );
  } finally {
    if (previousSecret === undefined) {
      delete process.env.PARTNER_SESSION_SECRET;
    } else {
      process.env.PARTNER_SESSION_SECRET = previousSecret;
    }
  }
});

test("partner PIN hashes verify and legacy PINs request rehashing", async () => {
  const hashedPin = await hashPartnerPin("7319");

  assert.notEqual(hashedPin, "7319");
  assert.deepEqual(await verifyPartnerPin("7319", hashedPin), {
    valid: true,
    needsRehash: false,
  });
  assert.deepEqual(await verifyPartnerPin("9462", hashedPin), {
    valid: false,
    needsRehash: false,
  });
  assert.deepEqual(await verifyPartnerPin("7319", "7319"), {
    valid: true,
    needsRehash: true,
  });
});
