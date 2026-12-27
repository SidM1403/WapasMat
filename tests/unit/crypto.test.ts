import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decryptSecret,
  effectivePhoneHashForShipment,
  encryptSecret,
  hashPhone,
  isSharedPlaceholderPhone,
  sha256Hex,
} from "@/server/crypto";

describe("crypto helpers", () => {
  const hexKey = randomBytes(32).toString("hex");
  const base64Key = randomBytes(32).toString("base64");
  const pepper = "test-pepper-at-least-16-chars";

  it("round-trips secrets with hex and base64 32-byte keys", () => {
    const secret = "tms_live_example_secret_value";
    const encHex = encryptSecret(secret, hexKey);
    const encB64 = encryptSecret(secret, base64Key);

    expect(encHex).not.toContain(secret);
    expect(encHex.startsWith("v1:")).toBe(true);
    expect(decryptSecret(encHex, hexKey)).toBe(secret);
    expect(decryptSecret(encB64, base64Key)).toBe(secret);
  });

  it("uses a fresh random IV per encryption", () => {
    const first = encryptSecret("9876543210", hexKey);
    const second = encryptSecret("9876543210", hexKey);
    expect(first).not.toBe(second);
    expect(decryptSecret(first, hexKey)).toBe("9876543210");
    expect(decryptSecret(second, hexKey)).toBe("9876543210");
  });

  it("rejects tampered ciphertext or wrong key", () => {
    const enc = encryptSecret("9876543210", hexKey);
    const parts = enc.split(":");
    const tamperedData = Buffer.from(parts[3]!, "base64");
    tamperedData[0] = (tamperedData[0]! ^ 0xff) & 0xff;
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:${tamperedData.toString("base64")}`;

    expect(() => decryptSecret(tampered, hexKey)).toThrow();
    expect(() => decryptSecret(enc, randomBytes(32).toString("hex"))).toThrow();
  });

  it("hashes phones deterministically with normalization and pepper isolation", () => {
    const h1 = hashPhone("9876543210", pepper);
    const h2 = hashPhone("+91 98765-43210", pepper);
    const hOtherPepper = hashPhone("9876543210", "different-pepper-1234");

    expect(h1).toBe(h2);
    expect(h1).not.toBe(hOtherPepper);
    expect(h1).toHaveLength(64);
  });

  it("computes deterministic SHA-256 hex digests", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("treats shared sandbox placeholder phones as non-identifying while keeping normal hashes", () => {
    expect(isSharedPlaceholderPhone("9800001521")).toBe(true);
    expect(isSharedPlaceholderPhone("+91 98000-01521")).toBe(true);
    expect(isSharedPlaceholderPhone("9876543210")).toBe(false);

    const placeholderEnc = encryptSecret("9800001521", hexKey);
    const placeholderHash = hashPhone("9800001521", pepper);
    expect(
      effectivePhoneHashForShipment({ phoneHash: placeholderHash, phoneEnc: placeholderEnc }, hexKey),
    ).toBeNull();

    const normalEnc = encryptSecret("9876543210", hexKey);
    const normalHash = hashPhone("9876543210", pepper);
    expect(
      effectivePhoneHashForShipment({ phoneHash: normalHash, phoneEnc: normalEnc }, hexKey),
    ).toBe(normalHash);
  });
});
