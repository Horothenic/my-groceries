import { removeItems, type Groceries } from "../../src/groceries"
import { changeList, readList, type ListAccess } from "./google"
import type { Env } from "./index"
import { findClaudeAccess } from "./links"

/** GET /v1/list */
export async function listForClaude(request: Request, env: Env): Promise<object> {
  return describe(await readList(env, await requireKey(request, env)))
}

/** POST /v1/bought {"ids": [...]} */
export async function markBought(request: Request, env: Env, ctx: ExecutionContext): Promise<object> {
  const access = await requireKey(request, env)
  const body = (await request.json().catch(() => null)) as { ids?: unknown } | null
  if (!Array.isArray(body?.ids) || !body.ids.every((id): id is string => typeof id === "string")) throw new Error("ids")
  const ids = body.ids
  let bought: string[] = []
  const doc = await changeList(env, ctx, access, (before) => {
    bought = before.items
      .filter((item) => ids.includes(item.id))
      .map((item) => item.id)
    return removeItems(before, bought)
  })
  return { bought, notFound: ids.filter((id) => !bought.includes(id)), ...describe(doc) }
}

function describe(doc: Groceries) {
  return { items: doc.items.map(({ id, name, brand, qty, note }) => ({ id, name, brand, qty, note })) }
}

async function requireKey(request: Request, env: Env): Promise<ListAccess> {
  const key = /^Bearer (mg_[0-9a-f]{64})$/.exec(request.headers.get("Authorization") ?? "")?.[1]
  const access = key ? await findClaudeAccess(env, key) : null
  if (!access) throw new Error("auth")
  return access
}
