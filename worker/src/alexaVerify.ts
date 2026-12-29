import { Buffer } from "node:buffer"
import { X509Certificate, createVerify } from "node:crypto"

const MAX_AGE_MS = 150_000
const PEM = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g

/** Amazon's rules for a skill hosted as a web service. Throws the reason when a request is not from Alexa. */
export async function verifyAlexa(request: Request, body: string, now = Date.now()): Promise<void> {
  const chainUrl = request.headers.get("SignatureCertChainUrl") ?? ""
  const signature = request.headers.get("Signature-256") ?? ""
  if (!signature) throw new Error("no Signature-256 header")
  if (!validChainUrl(chainUrl)) throw new Error(`certificate address: ${chainUrl.slice(0, 200)}`)

  const response = await fetch(chainUrl, { cf: { cacheTtl: 3600, cacheEverything: true } })
  if (!response.ok) throw new Error(`certificate download: ${response.status} ${chainUrl}`)
  const problem = signatureProblem(await response.text(), signature, body, now)
  if (problem) throw new Error(`${problem} (${chainUrl})`)

  const timestamp = Date.parse((JSON.parse(body) as { request?: { timestamp?: string } }).request?.timestamp ?? "")
  if (!(Math.abs(now - timestamp) <= MAX_AGE_MS)) throw new Error("timestamp")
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

/** Why the signature cannot be trusted, or null when it can. */
export function signatureProblem(chainPem: string, signature: string, body: string, now: number): string | null {
  try {
    const chain = (chainPem.match(PEM) ?? []).map((pem) => new X509Certificate(pem))
    const [leaf] = chain
    if (!leaf) return "no certificate"
    if (!(leaf.subjectAltName ?? "").split(/,\s*/).includes("DNS:echo-api.amazon.com")) return `certificate name: ${leaf.subjectAltName}`
    for (const [index, cert] of chain.entries()) {
      if (now < Date.parse(cert.validFrom) || now > Date.parse(cert.validTo)) return `certificate ${index} dates: ${cert.validFrom} to ${cert.validTo}`
      const issuer = chain[index + 1]
      if (issuer && !cert.verify(issuer.publicKey)) return `certificate ${index} issuer`
    }
    const valid = createVerify("RSA-SHA256").update(body, "utf8").verify(leaf.publicKey, Buffer.from(signature, "base64"))
    return valid ? null : "signature"
  } catch (error) {
    return `certificate check failed: ${error instanceof Error ? error.message : "unknown"}`
  }
}
