// Encrypts the daily digest to the student's device (design/digest.md) with
// standard Web Crypto, no packages: a fresh X25519 key per night, HKDF-SHA256
// and AES-256-GCM. Only the device's private key opens it (tools/digest.py),
// so the repository it's stored in only ever holds ciphertext.

export const SEAL_ALG = "X25519-HKDF-SHA256-AES-256-GCM";
const INFO = "studydesk-digest v1";

export type Sealed = { v: 1; alg: typeof SEAL_ALG; epk: string; iv: string; ct: string };

export const toB64 = (b: Uint8Array) => {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
};
const fromB64 = (s: string) => Uint8Array.from(atob(s.trim()), (c) => c.charCodeAt(0));

/** `publicKey`: the device's X25519 public key, 32 raw bytes in base64. */
export async function seal(text: string, publicKey: string): Promise<Sealed> {
  const s = crypto.subtle;
  const pk = fromB64(publicKey);
  const recipient = await s.importKey("raw", pk, { name: "X25519" }, false, []);
  const eph = (await s.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
  const epk = new Uint8Array(await s.exportKey("raw", eph.publicKey));
  const shared = await s.deriveBits({ name: "X25519", public: recipient } as EcdhKeyDeriveParams, eph.privateKey, 256);
  // Both public keys go into the salt, so the key is bound to this message and this device.
  const salt = new Uint8Array([...epk, ...pk]);
  const hkdf = await s.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const key = await s.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: new TextEncoder().encode(INFO) }, hkdf, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  // AES-GCM output is the ciphertext with its 16-byte tag at the end.
  const ct = new Uint8Array(await s.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(text)));
  return { v: 1, alg: SEAL_ALG, epk: toB64(epk), iv: toB64(iv), ct: toB64(ct) };
}
