import { isAlexaLinked, unlinkAlexa } from "./alexaLink"
import { randomId, sha256 } from "./crypto"
import { googleUserId, requireListFile, type ListAccess } from "./google"
import type { Env } from "./index"

/**
 * What the app's settings do. Alexa links itself (alexaLink.ts); here it is only shown and ended.
 *
 * KV keys:
 *   access:claude:<hash>    who may use a list: the hash of a Claude key
 *   linked:claude:<fileId>  that hash, so the app can show and end the link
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

  if (action === "claude") {
    const key = `mg_${randomId(32)}`
    await dropKey(env, access.fileId)
    const hash = await sha256(key)
    await env.SESSIONS.put(`access:claude:${hash}`, JSON.stringify(access))
    await env.SESSIONS.put(`linked:claude:${access.fileId}`, hash)
    return { key }
  }
  if (action !== "status" && action !== "remove") throw new Error("not-found")

  const userId = await googleUserId(env, access.refreshToken)
  if (action === "remove") {
    if (body.kind === "alexa") await unlinkAlexa(env, access.fileId, userId)
    else if (body.kind === "claude") await dropKey(env, access.fileId)
    else throw new Error("not-found")
  }
  const [alexa, claude] = await Promise.all([
    isAlexaLinked(env, access.fileId, userId),
    env.SESSIONS.get(`linked:claude:${access.fileId}`),
  ])
  const status = { alexa, claude: claude !== null }
  // KV can take a moment to forget what was just deleted.
  return action === "remove" ? { ...status, [body.kind as string]: false } : status
}

export async function findClaudeAccess(env: Env, key: string): Promise<ListAccess | null> {
  return env.SESSIONS.get<ListAccess>(`access:claude:${await sha256(key)}`, "json")
}

async function dropKey(env: Env, fileId: string) {
  const hash = await env.SESSIONS.get(`linked:claude:${fileId}`)
  if (!hash) return
  await env.SESSIONS.delete(`access:claude:${hash}`)
  await env.SESSIONS.delete(`linked:claude:${fileId}`)
}
