import { randomBytes, scrypt, timingSafeEqual } from "crypto";

const DERIVED_KEY_LENGTH = 64;

function deriveKey(pin: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(pin, salt, DERIVED_KEY_LENGTH, (error, derivedKey) => {
      if (error) {
        reject(error);
        return;
      }

      resolve(derivedKey);
    });
  });
}

export async function hashPartnerPin(pin: string): Promise<string> {
  if (!/^\d{4}$/.test(pin)) {
    throw new Error("Partner PIN must be exactly four digits");
  }

  const salt = randomBytes(16).toString("hex");
  const derivedKey = await deriveKey(pin, salt);

  return `scrypt$${salt}$${derivedKey.toString("hex")}`;
}

export async function verifyPartnerPin(
  pin: string,
  storedPin: string
): Promise<{ valid: boolean; needsRehash: boolean }> {
  if (!/^\d{4}$/.test(pin) || !storedPin) {
    return { valid: false, needsRehash: false };
  }

  const [algorithm, salt, storedHash, extra] = storedPin.split("$");
  if (algorithm !== "scrypt" || !salt || !storedHash || extra) {
    const submitted = Buffer.from(pin);
    const legacy = Buffer.from(storedPin);
    const valid =
      submitted.length === legacy.length && timingSafeEqual(submitted, legacy);

    return { valid, needsRehash: valid };
  }

  const expected = Buffer.from(storedHash, "hex");
  if (expected.length !== DERIVED_KEY_LENGTH) {
    return { valid: false, needsRehash: false };
  }

  const actual = await deriveKey(pin, salt);
  return {
    valid: timingSafeEqual(actual, expected),
    needsRehash: false,
  };
}
