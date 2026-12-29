import { requireListFile, type ListAccess } from "./google"
import type { Env } from "./index"

const PAIR_TTL = 600
const MAX_BAD_CODES = 5

type Kind = "alexa" | "claude"

/**
 * KV keys:
 *   access:<kind>:<hash>   who may use a list: the hash of an Alexa user id or of a Claude key
 *   linked:<kind>:<fileId> that hash, so the app can show and end the link
 *   pair:<code>            a list waiting for Alexa to say the code
 */
export async function handleLinks(action: string, request: Request, env: Env): Promise<object> {
  const body = (await request.json().catch(() => null)) as { session?: unknown; fileId?: unknown; kind?: unknown } | null
  if (typeof body?.session !== "string" || typeof body.fileId !== "string") throw new Error("auth")
  const session = await env.SESSIONS.get(`session:${body.session}`)
  if (!session) throw new Error("auth")
  const access: ListAccess = {
    fileId: body.fileId,
    refreshToken: (JSON.parse(session) as { refreshToken: string }).refreshToken,
  }
  await requireListFile(env, access)

  if (action === "status") return status(env, access.fileId)
  if (action === "alexa") {
    let code = randomCode()
    while (await env.SESSIONS.get(`pair:${code}`)) code = randomCode()
    await env.SESSIONS.put(`pair:${code}`, JSON.stringify(access), { expirationTtl: PAIR_TTL })
    return { code }
  }
  if (action === "claude") {
    const key = `mg_${[...crypto.getRandomValues(new Uint8Array(32))].map((value) => value.toString(16).padStart(2, "0")).join("")}`
    await saveLink(env, "claude", key, access)
    return { key }
  }
  if (action === "remove" && (body.kind === "alexa" || body.kind === "claude")) {
    await dropLink(env, body.kind, access.fileId)
    return { ...(await status(env, access.fileId)), [body.kind]: false }
  }
  throw new Error("not-found")
}

/** The list behind an Alexa user id or a Claude key. */
export async function findAccess(env: Env, kind: Kind, secret: string): Promise<ListAccess | null> {
  const raw = await env.SESSIONS.get(`access:${kind}:${await sha256(secret)}`)
  return raw ? (JSON.parse(raw) as ListAccess) : null
}

/** Six digits are few, so an Alexa account only gets a handful of wrong ones. */
export async function pairAlexa(env: Env, userId: string, code: string): Promise<"ok" | "wrong" | "blocked"> {
  const triesKey = `tries:${await sha256(userId)}`
  const tries = Number((await env.SESSIONS.get(triesKey)) ?? 0)
  if (tries >= MAX_BAD_CODES) return "blocked"
  const raw = /^\d{6}$/.test(code) ? await env.SESSIONS.get(`pair:${code}`) : null
  if (!raw) {
    await env.SESSIONS.put(triesKey, String(tries + 1), { expirationTtl: PAIR_TTL })
    return "wrong"
  }
  await env.SESSIONS.delete(`pair:${code}`)
  await saveLink(env, "alexa", userId, JSON.parse(raw) as ListAccess)
  return "ok"
}

async function saveLink(env: Env, kind: Kind, secret: string, access: ListAccess) {
  await dropLink(env, kind, access.fileId)
  const hash = await sha256(secret)
  // An Alexa that moves to another list must not look connected to the old one.
  const before = await env.SESSIONS.get(`access:${kind}:${hash}`)
  if (before) await env.SESSIONS.delete(`linked:${kind}:${(JSON.parse(before) as ListAccess).fileId}`)
  await env.SESSIONS.put(`access:${kind}:${hash}`, JSON.stringify(access))
  await env.SESSIONS.put(`linked:${kind}:${access.fileId}`, hash)
}

async function dropLink(env: Env, kind: Kind, fileId: string) {
  const hash = await env.SESSIONS.get(`linked:${kind}:${fileId}`)
  if (!hash) return
  await env.SESSIONS.delete(`access:${kind}:${hash}`)
  await env.SESSIONS.delete(`linked:${kind}:${fileId}`)
}

async function status(env: Env, fileId: string): Promise<Record<Kind, boolean>> {
  const [alexa, claude] = await Promise.all([
    env.SESSIONS.get(`linked:alexa:${fileId}`),
    env.SESSIONS.get(`linked:claude:${fileId}`),
  ])
  return { alexa: alexa !== null, claude: claude !== null }
}

/** Never starts with zero: Alexa hears the code as a number. */
function randomCode(): string {
  return String(100_000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900_000))
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}
