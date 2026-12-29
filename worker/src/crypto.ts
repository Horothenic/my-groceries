export function randomId(bytes: number): string {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)))
}

export async function sha256(value: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))))
}

export async function pkceChallenge(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))))
}

/** Returns `payload.signature`. */
export async function sign(secret: string, payload: string): Promise<string> {
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(payload))
  return `${payload}.${hex(new Uint8Array(signature))}`
}

/** The payload of something `sign` made with this secret, or null. */
export async function unsign(secret: string, signed: string): Promise<string | null> {
  const dot = signed.lastIndexOf(".")
  const payload = signed.slice(0, Math.max(dot, 0))
  const bytes = signed.slice(dot + 1).match(/^(?:[0-9a-f]{2}){32}$/) ? signed.slice(dot + 1).match(/../g)! : []
  if (!payload || bytes.length === 0) return null
  const signature = Uint8Array.from(bytes, (byte) => parseInt(byte, 16))
  const valid = await crypto.subtle.verify("HMAC", await hmacKey(secret), signature, new TextEncoder().encode(payload))
  return valid ? payload : null
}

/** Comparing hashes keeps the time it takes from telling how much of a guess was right. */
export async function sameSecret(a: string, b: string): Promise<boolean> {
  return (await sha256(a)) === (await sha256(b))
}

function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"])
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("")
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}
