/**
 * Cryptographic utilities for E2EE Chat
 * Implements a simplified version of X3DH and Double Ratchet logic using Web Crypto API.
 */

export interface KeyBundle {
  identityPublicKey: string;
  signedPreKey: string;
  signature: string;
  registrationId: number;
  oneTimePreKey: { keyId: number; publicKey: string } | null;
}

export async function generateIdentityKeys() {
  return await window.crypto.subtle.generateKey(
    {
      name: "ECDH",
      namedCurve: "P-256",
    },
    true,
    ["deriveKey", "deriveBits"]
  );
}

export async function exportKey(key: CryptoKey): Promise<string> {
  const exported = await window.crypto.subtle.exportKey("spki", key);
  return btoa(String.fromCharCode(...new Uint8Array(exported)));
}

export async function importPublicKey(spkiB64: string): Promise<CryptoKey> {
  const binaryDerString = atob(spkiB64);
  const binaryDer = new Uint8Array(binaryDerString.length);
  for (let i = 0; i < binaryDerString.length; i++) {
    binaryDer[i] = binaryDerString.charCodeAt(i);
  }
  return await window.crypto.subtle.importKey(
    "spki",
    binaryDer,
    {
      name: "ECDH",
      namedCurve: "P-256",
    },
    true,
    []
  );
}

export async function deriveSharedSecret(privateKey: CryptoKey, publicKey: CryptoKey): Promise<ArrayBuffer> {
  return await window.crypto.subtle.deriveBits(
    {
      name: "ECDH",
      public: publicKey,
    },
    privateKey,
    256
  );
}

export async function encryptMessage(sharedSecret: ArrayBuffer, plaintext: string): Promise<string> {
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const key = await window.crypto.subtle.importKey(
    "raw",
    sharedSecret,
    "AES-GCM",
    false,
    ["encrypt"]
  );

  const encoded = new TextEncoder().encode(plaintext);
  const ciphertext = await window.crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: iv,
    },
    key,
    encoded
  );

  const combined = new Uint8Array(iv.length + ciphertext.byteLength);
  combined.set(iv);
  combined.set(new Uint8Array(ciphertext), iv.length);

  return btoa(String.fromCharCode(...combined));
}

export async function decryptMessage(sharedSecret: ArrayBuffer, combinedB64: string): Promise<string> {
  const combined = new Uint8Array(
    atob(combinedB64)
      .split("")
      .map((c) => c.charCodeAt(0))
  );
  const iv = combined.slice(0, 12);
  const ciphertext = combined.slice(12);

  const key = await window.crypto.subtle.importKey(
    "raw",
    sharedSecret,
    "AES-GCM",
    false,
    ["decrypt"]
  );

  const decrypted = await window.crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: iv,
    },
    key,
    ciphertext
  );

  return new TextDecoder().decode(decrypted);
}

// Simplified X3DH for proof of concept
export async function performX3DHClient(
  myIdentityPriv: CryptoKey,
  myEphemeralPriv: CryptoKey,
  theirIdentityPub: CryptoKey,
  theirSignedPreKeyPub: CryptoKey,
  theirOneTimePreKeyPub: CryptoKey | null
): Promise<ArrayBuffer> {
  // DH1 = DH(IPK_A, SPK_B)
  const dh1 = await deriveSharedSecret(myIdentityPriv, theirSignedPreKeyPub);
  // DH2 = DH(EPK_A, IPK_B)
  const dh2 = await deriveSharedSecret(myEphemeralPriv, theirIdentityPub);
  // DH3 = DH(EPK_A, SPK_B)
  const dh3 = await deriveSharedSecret(myEphemeralPriv, theirSignedPreKeyPub);
  
  let dh4 = new ArrayBuffer(0);
  if (theirOneTimePreKeyPub) {
    // DH4 = DH(EPK_A, OPK_B)
    dh4 = await deriveSharedSecret(myEphemeralPriv, theirOneTimePreKeyPub);
  }

  // Concatenate and hash to get the master secret
  const combined = new Uint8Array(dh1.byteLength + dh2.byteLength + dh3.byteLength + dh4.byteLength);
  combined.set(new Uint8Array(dh1), 0);
  combined.set(new Uint8Array(dh2), dh1.byteLength);
  combined.set(new Uint8Array(dh3), dh1.byteLength + dh2.byteLength);
  if (dh4.byteLength > 0) {
    combined.set(new Uint8Array(dh4), dh1.byteLength + dh2.byteLength + dh3.byteLength);
  }

  return await window.crypto.subtle.digest("SHA-256", combined);
}

export async function performX3DHServer(
  theirIdentityPub: CryptoKey,
  theirEphemeralPub: CryptoKey,
  myIdentityPriv: CryptoKey,
  mySignedPreKeyPriv: CryptoKey,
  myOneTimePreKeyPriv: CryptoKey | null
): Promise<ArrayBuffer> {
  // DH1 = DH(SPK_B, IPK_A)
  const dh1 = await deriveSharedSecret(mySignedPreKeyPriv, theirIdentityPub);
  // DH2 = DH(IPK_B, EPK_A)
  const dh2 = await deriveSharedSecret(myIdentityPriv, theirEphemeralPub);
  // DH3 = DH(SPK_B, EPK_A)
  const dh3 = await deriveSharedSecret(mySignedPreKeyPriv, theirEphemeralPub);
  
  let dh4 = new ArrayBuffer(0);
  if (myOneTimePreKeyPriv) {
    // DH4 = DH(OPK_B, EPK_A)
    dh4 = await deriveSharedSecret(myOneTimePreKeyPriv, theirEphemeralPub);
  }

  const combined = new Uint8Array(dh1.byteLength + dh2.byteLength + dh3.byteLength + dh4.byteLength);
  combined.set(new Uint8Array(dh1), 0);
  combined.set(new Uint8Array(dh2), dh1.byteLength);
  combined.set(new Uint8Array(dh3), dh1.byteLength + dh2.byteLength);
  if (dh4.byteLength > 0) {
    combined.set(new Uint8Array(dh4), dh1.byteLength + dh2.byteLength + dh3.byteLength);
  }

  return await window.crypto.subtle.digest("SHA-256", combined);
}
