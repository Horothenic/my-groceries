import { Buffer } from "node:buffer"
import { X509Certificate, createVerify } from "node:crypto"

const MAX_AGE_MS = 150_000
const PEM = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g

/** Amazon's rules for a skill hosted as a web service. Throws "auth" when a request is not from Alexa. */
export async function verifyAlexa(request: Request, body: string, now = Date.now()): Promise<void> {
  const chainUrl = request.headers.get("SignatureCertChainUrl") ?? ""
  const signature = request.headers.get("Signature-256") ?? ""
  if (!signature || !validChainUrl(chainUrl)) throw new Error("auth")

  const response = await fetch(chainUrl, { cf: { cacheTtl: 3600, cacheEverything: true } })
  if (!response.ok) throw new Error("network")
  if (!validSignature(await response.text(), signature, body, now)) throw new Error("auth")

  const timestamp = Date.parse((JSON.parse(body) as { request?: { timestamp?: string } }).request?.timestamp ?? "")
  if (!(Math.abs(now - timestamp) <= MAX_AGE_MS)) throw new Error("auth")
}

/** Only Amazon can publish under this address, which is what makes the certificate it serves trustworthy. */
export function validChainUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.protocol === "https:" &&
      url.hostname === "s3.amazonaws.com" &&
      (url.port === "" || url.port === "443") &&
      url.pathname.startsWith("/echo.api/")
    )
  } catch {
    return false
  }
}

export function validSignature(chainPem: string, signature: string, body: string, now: number): boolean {
  try {
    const chain = (chainPem.match(PEM) ?? []).map((pem) => new X509Certificate(pem))
    const [leaf] = chain
    if (!leaf) return false
    if (!(leaf.subjectAltName ?? "").split(/,\s*/).includes("DNS:echo-api.amazon.com")) return false
    for (const [index, cert] of chain.entries()) {
      if (now < Date.parse(cert.validFrom) || now > Date.parse(cert.validTo)) return false
      const issuer = chain[index + 1]
      if (issuer && !cert.verify(issuer.publicKey)) return false
    }
    return createVerify("RSA-SHA256").update(body, "utf8").verify(leaf.publicKey, Buffer.from(signature, "base64"))
  } catch {
    return false
  }
}
