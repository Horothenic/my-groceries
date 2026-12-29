import { pkceChallenge, randomId, sameSecret, sha256, sign, unsign } from "./crypto"
import { createList, findLists, googleUserId, type FoundList, type ListAccess } from "./google"
import type { Env } from "./index"

/**
 * Account linking: this Worker is the OAuth server Alexa sends people to when they enable the skill.
 * They sign in with Google, pick a list, and Alexa gets tokens for that list only.
 *
 * KV keys:
 *   linking:<id>                            someone halfway through the pages below
 *   code:<hash>                             the one-use code Alexa trades for tokens
 *   grant:<id>                              which list an Alexa account uses, and through whose Google account
 *   linked:alexa:<fileId>:<userId>:<grant>  so the app can show and end a person's own links
 */
const CLIENT_ID = "alexa"
const COOKIE = "__Host-linking"
const LINKING_TTL = 900
const CODE_TTL = 300
const ACCESS_TTL = 3600
const DAY = 24 * 60 * 60
/** A link nobody uses for this long is forgotten. */
const GRANT_TTL = 365 * DAY
const RENEW_AFTER_MS = 30 * DAY * 1000
const REDIRECT_HOSTS = ["pitangui.amazon.com", "layla.amazon.com", "alexa.amazon.co.jp"]

type Linking = {
  redirectUri: string
  state: string
  challenge: string
  language: Language
  /** Known once they signed in. */
  refreshToken?: string
  lists?: FoundList[]
}
type Grant = ListAccess & { userId: string; renewed: number }
type Code = { grantId: string; redirectUri: string; challenge: string }
type Language = "es" | "en"

const TEXT = {
  es: {
    title: "Conectar Alexa",
    pick: "¿Qué lista quieres usar con Alexa?",
    one: "Alexa podrá leer esta lista, agregar y quitar productos.",
    yours: "Tu lista",
    sharedBy: (name: string) => `Lista de ${name}`,
    shared: "Lista compartida",
    connect: "Conectar",
    none: "Todavía no tienes una lista en My Groceries.",
    create: "Crear mi lista",
    join: "¿Alguien te compartió la suya? Ábrela primero en mygroceries.horothenic.com y luego vuelve a activar la skill.",
    expired: "Esta página ya no es válida. Vuelve a la app de Alexa y activa la skill otra vez.",
    failed: "No se pudo conectar con Google. Vuelve a la app de Alexa e inténtalo otra vez.",
  },
  en: {
    title: "Connect Alexa",
    pick: "Which list should Alexa use?",
    one: "Alexa will be able to read this list, and add and remove items.",
    yours: "Your list",
    sharedBy: (name: string) => `${name}’s list`,
    shared: "Shared list",
    connect: "Connect",
    none: "You don’t have a list in My Groceries yet.",
    create: "Create my list",
    join: "Did someone share theirs with you? Open it first at mygroceries.horothenic.com, then enable the skill again.",
    expired: "This page is no longer valid. Go back to the Alexa app and enable the skill again.",
    failed: "Could not connect to Google. Go back to the Alexa app and try again.",
  },
}

/** GET /alexa/authorize: Alexa opens this. Returns the id to carry through Google's sign-in. */
export async function startLinking(request: Request, env: Env, url: URL): Promise<{ id: string; cookie: string } | Response> {
  const language = languageOf(request)
  const param = (name: string) => url.searchParams.get(name) ?? ""
  const redirectUri = param("redirect_uri")
  const valid =
    param("client_id") === CLIENT_ID &&
    param("response_type") === "code" &&
    param("state") !== "" &&
    // Amazon may leave PKCE out. The code is still useless without the client secret.
    (param("code_challenge") === "" || param("code_challenge_method") === "S256") &&
    isAlexaRedirect(redirectUri)
  if (!valid || !env.ALEXA_CLIENT_SECRET) return page(language, `<p>${TEXT[language].expired}</p>`, 400)
  const id = randomId(32)
  await saveLinking(env, id, { redirectUri, state: param("state"), challenge: param("code_challenge"), language })
  return { id, cookie: `${COOKIE}=${id}; Path=/; Max-Age=${LINKING_TTL}; Secure; HttpOnly; SameSite=Lax` }
}

/** Back from Google: show which list Alexa will get. */
export async function chooseList(
  request: Request,
  env: Env,
  id: string,
  tokens: { access_token: string; refresh_token: string } | null,
): Promise<Response> {
  const linking = await currentLinking(request, env, id)
  if (!linking) return page(languageOf(request), `<p>${TEXT[languageOf(request)].expired}</p>`, 400)
  const t = TEXT[linking.language]
  if (!tokens) return page(linking.language, `<p>${t.failed}</p>`, 400)
  const lists = await findLists(tokens.access_token).catch(() => null)
  if (!lists) return page(linking.language, `<p>${t.failed}</p>`, 502)
  await saveLinking(env, id, { ...linking, refreshToken: tokens.refresh_token, lists })

  if (lists.length === 0) {
    return page(linking.language, `<p>${t.none}</p>${form("", `<button>${t.create}</button>`)}<p class="small">${t.join}</p>`)
  }
  const label = (list: FoundList) => (list.owned ? t.yours : list.owner ? t.sharedBy(list.owner) : t.shared)
  const choices = lists
    .map(
      (list, index) =>
        `<label><input type="radio" name="list" value="${index}"${index === 0 ? " checked" : ""}> ${escapeHtml(label(list))}</label>`,
    )
    .join("")
  return page(linking.language, `<p>${lists.length > 1 ? t.pick : t.one}</p>${form(choices, `<button>${t.connect}</button>`)}`)
}

/** POST /alexa/choose: they agreed, so send Alexa its code. */
export async function finishLinking(request: Request, env: Env, url: URL): Promise<Response> {
  const id = cookieOf(request)
  const linking = request.headers.get("Origin") === url.origin ? await currentLinking(request, env, id) : null
  if (!linking?.refreshToken || !linking.lists) {
    return page(languageOf(request), `<p>${TEXT[languageOf(request)].expired}</p>`, 400)
  }
  const chosen = (await request.formData()).get("list")
  let fileId = linking.lists[Number(chosen ?? 0)]?.id
  if (!fileId && linking.lists.length > 0) return page(linking.language, `<p>${TEXT[linking.language].expired}</p>`, 400)
  await env.SESSIONS.delete(`linking:${id}`)
  let userId: string
  try {
    userId = await googleUserId(env, linking.refreshToken)
    fileId ??= await createList(env, linking.refreshToken)
  } catch {
    return page(linking.language, `<p>${TEXT[linking.language].failed}</p>`, 502)
  }

  const grantId = randomId(16)
  await saveGrant(env, grantId, { fileId, refreshToken: linking.refreshToken, userId, renewed: Date.now() })
  const code = randomId(32)
  const record: Code = { grantId, redirectUri: linking.redirectUri, challenge: linking.challenge }
  await env.SESSIONS.put(`code:${await sha256(code)}`, JSON.stringify(record), { expirationTtl: CODE_TTL })

  const back = new URL(linking.redirectUri)
  back.searchParams.set("state", linking.state)
  back.searchParams.set("code", code)
  return new Response(null, {
    status: 303,
    headers: { Location: back.toString(), "Cache-Control": "no-store", "Set-Cookie": `${COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax` },
  })
}

/** POST /alexa/token: Alexa trades a code, or renews. It waits 4.5 seconds at most, so nothing here asks Google. */
export async function alexaToken(request: Request, env: Env): Promise<Response> {
  const form = new URLSearchParams(await request.text())
  const client = clientOf(request, form)
  if (!env.ALEXA_CLIENT_SECRET || client.id !== CLIENT_ID || !(await sameSecret(client.secret, env.ALEXA_CLIENT_SECRET))) {
    return oauth({ error: "invalid_client" }, 401)
  }
  if (form.get("grant_type") === "authorization_code") {
    const key = `code:${await sha256(form.get("code") ?? "")}`
    const raw = await env.SESSIONS.get(key)
    if (!raw) return oauth({ error: "invalid_grant" }, 400)
    await env.SESSIONS.delete(key)
    const code = JSON.parse(raw) as Code
    const matches =
      form.get("redirect_uri") === code.redirectUri &&
      (code.challenge === "" || (await pkceChallenge(form.get("code_verifier") ?? "")) === code.challenge)
    return matches ? oauth(await tokensFor(env, code.grantId)) : oauth({ error: "invalid_grant" }, 400)
  }
  if (form.get("grant_type") === "refresh_token") {
    const [kind, grantId] = ((await unsign(env.ALEXA_CLIENT_SECRET, form.get("refresh_token") ?? "")) ?? "").split(".")
    const grant = kind === "refresh" ? await readGrant(env, grantId) : null
    if (!grant) return oauth({ error: "invalid_grant" }, 400)
    if (Date.now() - grant.renewed > RENEW_AFTER_MS) await saveGrant(env, grantId, { ...grant, renewed: Date.now() })
    return oauth(await tokensFor(env, grantId))
  }
  return oauth({ error: "unsupported_grant_type" }, 400)
}

/** The list behind the access token Alexa sends with each request. */
export async function alexaAccess(env: Env, token: string | undefined): Promise<ListAccess | null> {
  if (!token || !env.ALEXA_CLIENT_SECRET) return null
  const [kind, grantId, expires] = ((await unsign(env.ALEXA_CLIENT_SECRET, token)) ?? "").split(".")
  if (kind !== "access" || Number(expires) < Date.now()) return null
  return readGrant(env, grantId)
}

export async function isAlexaLinked(env: Env, fileId: string, userId: string): Promise<boolean> {
  return (await env.SESSIONS.list({ prefix: `linked:alexa:${fileId}:${userId}:` })).keys.length > 0
}

/** Ends this person's links to the list. Other members keep theirs. */
export async function unlinkAlexa(env: Env, fileId: string, userId: string): Promise<void> {
  const { keys } = await env.SESSIONS.list({ prefix: `linked:alexa:${fileId}:${userId}:` })
  await Promise.all(keys.flatMap(({ name }) => [env.SESSIONS.delete(`grant:${name.split(":").pop()}`), env.SESSIONS.delete(name)]))
}

/** Signed instead of stored, so an hourly renewal writes nothing. Deleting the grant ends them all. */
async function tokensFor(env: Env, grantId: string) {
  return {
    access_token: await sign(env.ALEXA_CLIENT_SECRET, `access.${grantId}.${Date.now() + ACCESS_TTL * 1000}`),
    token_type: "bearer",
    expires_in: ACCESS_TTL,
    refresh_token: await sign(env.ALEXA_CLIENT_SECRET, `refresh.${grantId}`),
  }
}

async function readGrant(env: Env, id: string): Promise<Grant | null> {
  return env.SESSIONS.get<Grant>(`grant:${id}`, "json")
}

async function saveGrant(env: Env, id: string, grant: Grant) {
  const expires = { expirationTtl: GRANT_TTL }
  await env.SESSIONS.put(`grant:${id}`, JSON.stringify(grant), expires)
  await env.SESSIONS.put(`linked:alexa:${grant.fileId}:${grant.userId}:${id}`, "1", expires)
}

async function saveLinking(env: Env, id: string, linking: Linking) {
  await env.SESSIONS.put(`linking:${id}`, JSON.stringify(linking), { expirationTtl: LINKING_TTL })
}

/** Only for the browser that started it: a link sent to someone else must not connect their list. */
async function currentLinking(request: Request, env: Env, id: string): Promise<Linking | null> {
  return id && cookieOf(request) === id ? env.SESSIONS.get<Linking>(`linking:${id}`, "json") : null
}

function cookieOf(request: Request): string {
  return new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]+)`).exec(request.headers.get("Cookie") ?? "")?.[1] ?? ""
}

function isAlexaRedirect(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === "https:" && url.port === "" && REDIRECT_HOSTS.includes(url.hostname) && url.pathname.startsWith("/api/skill/link/")
  } catch {
    return false
  }
}

function clientOf(request: Request, form: URLSearchParams): { id: string; secret: string } {
  const basic = /^Basic (.+)$/.exec(request.headers.get("Authorization") ?? "")?.[1]
  if (!basic) return { id: form.get("client_id") ?? "", secret: form.get("client_secret") ?? "" }
  try {
    const [id, ...secret] = atob(basic).split(":")
    return { id, secret: secret.join(":") }
  } catch {
    return { id: "", secret: "" }
  }
}

function languageOf(request: Request): Language {
  return /^\s*es\b/i.test(request.headers.get("Accept-Language") ?? "") ? "es" : "en"
}

function oauth(body: object, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } })
}

const form = (fields: string, button: string) => `<form method="post" action="/alexa/choose">${fields}${button}</form>`

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

function page(language: Language, body: string, status = 200): Response {
  const html = `<!doctype html>
<html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>My Groceries</title>
<style>
  :root { color-scheme: light dark; --bg: #f6f7f9; --card: #fff; --line: #d9dce1; --text: #1c1f24; --muted: #646b76; --on: #fff; }
  @media (prefers-color-scheme: dark) { :root { --bg: #202327; --card: #2b2f36; --line: #3b4048; --text: #eceef1; --muted: #a3a9b3; --on: #1c1f24; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
  main { width: min(400px, 100%); padding: 24px; border: 1px solid var(--line); border-radius: 12px; background: var(--card); }
  h1 { margin: 0; font-size: 22px; } .app, .small { color: var(--muted); font-size: 14px; } .app { margin: 0 0 4px; }
  label { display: flex; align-items: center; gap: 10px; min-height: 48px; padding: 8px 12px; margin-bottom: 8px; border: 1px solid var(--line); border-radius: 8px; }
  input { width: 18px; height: 18px; accent-color: var(--text); }
  button { width: 100%; min-height: 48px; margin-top: 8px; border: 0; border-radius: 8px; background: var(--text); color: var(--on); font: inherit; font-weight: 600; cursor: pointer; }
</style></head>
<body><main><p class="app">My Groceries</p><h1>${TEXT[language].title}</h1>${body}</main></body></html>`
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    },
  })
}
