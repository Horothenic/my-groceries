import { APP_KEY, emptyGroceries, mergeGroceries, parseGroceries, sameGroceries, serializeGroceries, type Groceries } from "../../src/groceries"
import type { Env } from "./index"

export class GoogleError extends Error {}

/** What Alexa and Claude need to reach a list while nobody has the app open. */
export type ListAccess = { fileId: string; refreshToken: string }

const FILES = "https://www.googleapis.com/drive/v3/files"
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files"
/** A phone that read the list just before us can write over our change within this time. */
const CONFIRM_AFTER_MS = [4_000, 12_000]

export async function refreshGoogleToken(
  env: Env,
  refreshToken: string,
): Promise<{ access_token: string; expires_in?: number; refresh_token?: string }> {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  })
  const tokens = (await response.json().catch(() => ({}))) as {
    access_token?: string
    expires_in?: number
    refresh_token?: string
    error?: string
  }
  if (response.ok && tokens.access_token) return { ...tokens, access_token: tokens.access_token }
  throw new GoogleError(tokens.error === "invalid_grant" || tokens.error === "invalid_token" ? "auth" : "network")
}

export type FoundList = { id: string; owned: boolean; owner: string }

/** The lists this account can edit and already opened with the app. A shared one goes first, as in the app. */
export async function findLists(token: string): Promise<FoundList[]> {
  const query = `trashed = false and appProperties has { key='app' and value='${APP_KEY}' }`
  const fields = "files(id,ownedByMe,owners(displayName),capabilities(canEdit))"
  const response = await driveFetch(
    `${FILES}?spaces=drive&pageSize=20&orderBy=${encodeURIComponent("modifiedTime desc")}&fields=${fields}&q=${encodeURIComponent(query)}`,
    token,
  )
  const { files = [] } = (await response.json()) as {
    files?: { id: string; ownedByMe?: boolean; owners?: { displayName?: string }[]; capabilities?: { canEdit?: boolean } }[]
  }
  return files
    .filter((file) => file.capabilities?.canEdit)
    .map((file) => ({ id: file.id, owned: file.ownedByMe === true, owner: file.owners?.[0]?.displayName ?? "" }))
    .sort((a, b) => Number(a.owned) - Number(b.owned))
}

/** For someone who starts with Alexa and never opened the app. */
export async function createList(env: Env, refreshToken: string): Promise<string> {
  const { access_token } = await refreshGoogleToken(env, refreshToken)
  const response = await driveFetch(`${FILES}?fields=id`, access_token, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "my-groceries.json",
      mimeType: "application/json",
      writersCanShare: false,
      appProperties: { app: APP_KEY },
    }),
  })
  const { id } = (await response.json()) as { id: string }
  await upload(access_token, id, emptyGroceries())
  return id
}

/** Drive's own id for whoever signed in. It needs no permission beyond `drive.file`. */
export async function googleUserId(env: Env, refreshToken: string): Promise<string> {
  const { access_token } = await refreshGoogleToken(env, refreshToken)
  const response = await driveFetch("https://www.googleapis.com/drive/v3/about?fields=user(permissionId)", access_token)
  const id = ((await response.json()) as { user?: { permissionId?: string } }).user?.permissionId
  if (!id) throw new GoogleError("network")
  return id
}

/** Empty when Drive does not say. */
export async function googleEmail(token: string): Promise<string> {
  try {
    const response = await driveFetch("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)", token)
    return ((await response.json()) as { user?: { emailAddress?: string } }).user?.emailAddress ?? ""
  } catch {
    return ""
  }
}

/** Fails unless this account can edit the file and the file is one of ours. */
export async function requireListFile(env: Env, access: ListAccess): Promise<void> {
  const { access_token } = await refreshGoogleToken(env, access.refreshToken)
  const fields = "id,trashed,appProperties,capabilities(canEdit)"
  const response = await driveFetch(`${FILES}/${encodeURIComponent(access.fileId)}?fields=${fields}`, access_token)
  const file = (await response.json()) as {
    trashed?: boolean
    appProperties?: { app?: string }
    capabilities?: { canEdit?: boolean }
  }
  if (file.trashed || file.appProperties?.app !== APP_KEY || !file.capabilities?.canEdit) throw new GoogleError("missing")
}

export async function readList(env: Env, access: ListAccess): Promise<Groceries> {
  const { access_token } = await refreshGoogleToken(env, access.refreshToken)
  return download(access_token, access.fileId)
}

/**
 * Applies a change to the list in Drive. Drive cannot refuse a stale write, and no phone holds a copy
 * of this change yet, so look again a little later and put it back if someone wrote over it.
 */
export async function changeList(
  env: Env,
  ctx: ExecutionContext,
  access: ListAccess,
  change: (doc: Groceries) => Groceries,
): Promise<Groceries> {
  const { access_token } = await refreshGoogleToken(env, access.refreshToken)
  const before = await download(access_token, access.fileId)
  const mine = change(before)
  if (sameGroceries(before, mine)) return mine
  await upload(access_token, access.fileId, mine)
  ctx.waitUntil(confirmChange(access_token, access.fileId, mine))
  return mine
}

async function confirmChange(token: string, fileId: string, mine: Groceries) {
  let waited = 0
  for (const at of CONFIRM_AFTER_MS) {
    await new Promise((resolve) => setTimeout(resolve, at - waited))
    waited = at
    try {
      const now = await download(token, fileId)
      const merged = mergeGroceries(now, mine)
      if (!sameGroceries(merged, now)) await upload(token, fileId, merged)
    } catch {
      /* The next check, or the next change, tries again. */
    }
  }
}

async function download(token: string, fileId: string): Promise<Groceries> {
  const doc = parseGroceries(await (await driveFetch(`${FILES}/${encodeURIComponent(fileId)}?alt=media`, token)).text())
  if (!doc) throw new GoogleError("invalid")
  return doc
}

async function upload(token: string, fileId: string, doc: Groceries): Promise<void> {
  await driveFetch(`${UPLOAD}/${encodeURIComponent(fileId)}?uploadType=media`, token, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: serializeGroceries(doc),
  })
}

async function driveFetch(url: string, token: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string>), Authorization: `Bearer ${token}` } })
  if (response.ok) return response
  throw new GoogleError(({ 401: "auth", 403: "forbidden", 404: "missing" } as Record<number, string>)[response.status] ?? "network")
}
