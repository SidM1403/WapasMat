import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";

const AES_ALGO = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;

export function parseEncryptionKey(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  const buf = Buffer.from(trimmed, "base64");
  if (buf.length !== 32) {
    throw new Error("Encryption key must decode to 32 bytes");
  }
  return buf;
}

/**
 * Encrypts plaintext with AES-256-GCM using a fresh 12-byte random IV.
 * Format: v1:<iv_b64>:<tag_b64>:<ciphertext_b64>
 */
export function encryptSecret(plaintext: string, rawKey: string): string {
  const key = parseEncryptionKey(rawKey);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(AES_ALGO, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
}

export function decryptSecret(encoded: string, rawKey: string): string {
  const parts = encoded.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Unsupported ciphertext format");
  }
  const [, ivB64, tagB64, dataB64] = parts;
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error("Malformed ciphertext payload");
  }
  const key = parseEncryptionKey(rawKey);
  const iv = Buffer.from(ivB64, "base64");
  const tag = Buffer.from(tagB64, "base64");
  const data = Buffer.from(dataB64, "base64");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("Invalid IV or auth tag length");
  }
  const decipher = createDecipheriv(AES_ALGO, key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(data), decipher.final()]);
  return plaintext.toString("utf8");
}

export function normalizePhoneForHash(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export function hashPhone(phone: string, pepper: string): string {
  const normalized = normalizePhoneForHash(phone);
  return createHmac("sha256", pepper).update(normalized).digest("hex");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Un-peppered SHA-256 digests of normalized 10-digit placeholder phone numbers shared across
 * unrelated sandbox NDRs (POST /v1/sandbox/ndr on the real TMS and FakeTmsClient).
 * Because multiple people/tests share them, opt-out stays shipment-scoped rather than phone-wide.
 */
const SHARED_PLACEHOLDER_PHONE_SHA256S = new Set<string>([
  "81204728cc98f9ede87f6364f7d855d8fecb09206c527938b9fad4c715e9f735",
  "477e803c05348fe7ea63354ceca87a2be8cc760924d385f55756154e342b105f",
]);

export function isSharedPlaceholderPhone(rawPhone: string | null | undefined): boolean {
  if (!rawPhone) return false;
  const normalized = normalizePhoneForHash(rawPhone);
  if (!normalized) return false;
  return SHARED_PLACEHOLDER_PHONE_SHA256S.has(sha256Hex(normalized));
}

export function effectivePhoneHashForShipment(
  shipment: { phoneHash?: string | null; phoneEnc?: string | null } | null | undefined,
  appEncKey: string,
): string | null {
  if (!shipment?.phoneHash) return null;
  if (shipment.phoneEnc) {
    try {
      const rawPhone = decryptSecret(shipment.phoneEnc, appEncKey);
      if (isSharedPlaceholderPhone(rawPhone)) {
        return null;
      }
    } catch {
      // Fall back to stored phoneHash if decryption fails
    }
  }
  return shipment.phoneHash;
}
