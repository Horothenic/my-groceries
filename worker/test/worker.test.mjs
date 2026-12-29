/** Runs the Worker in Cloudflare's own runtime with Google, Drive and Amazon's certificate faked. */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, createSign, randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test, { after, before } from "node:test"
import { build } from "esbuild"
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare"

const ORIGIN = "http://localhost:5176"
const SKILL = "amzn1.ask.skill.test"
const FILE = "drive-file-0001"
const CHAIN = "https://s3.amazonaws.com/echo.api/echo-api-cert.pem"
let dir, mf, kv, leafKey
const pem = {}
const google = { doc: null, dead: false, lists: [], user: "111", created: 0, granted: false }
const tokens = {}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "my-groceries-"))
  const ssl = (...args) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" })
  ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "2", "-subj", "/CN=Test CA")
  for (const [name, host] of [["leaf", "echo-api.amazon.com"], ["other", "example.com"]]) {
    writeFileSync(join(dir, "san.txt"), `subjectAltName=DNS:${host}`)
    ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", `${name}.key`, "-out", `${name}.csr`, "-subj", `/CN=${host}`)
    ssl("x509", "-req", "-in", `${name}.csr`, "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-days", "1", "-out", `${name}.pem`, "-extfile", "san.txt")
  }
  const read = (name) => readFileSync(join(dir, name), "utf8")
  leafKey = read("leaf.key")
  pem.good = read("leaf.pem") + read("ca.pem")
  pem.other = read("other.pem") + read("ca.pem")
  pem.otherKey = read("other.key")
  const { outputFiles } = await build({
    entryPoints: [new URL("../src/index.ts", import.meta.url).pathname],
    bundle: true, format: "esm", platform: "neutral", external: ["node:*"], write: false,
  })
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: "2025-11-01",
    compatibilityFlags: ["nodejs_compat"],
    kvNamespaces: ["SESSIONS"],
    bindings: { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret", ALLOWED_ORIGINS: ORIGIN, ALEXA_SKILL_ID: SKILL, ALEXA_CLIENT_SECRET: "alexa-secret" },
    outboundService: outbound, // every fetch the Worker makes
  }))
  kv = await mf.getKVNamespace("SESSIONS")
  await kv.put("session:s1", JSON.stringify({ refreshToken: "refresh-1" }))
})

after(async () => {
  await mf?.dispose()
  rmSync(dir, { recursive: true, force: true })
})

async function outbound(request) {
  const url = new URL(request.url)
  if (url.hostname === "oauth2.googleapis.com") {
    if (google.dead) return Response.json({ error: "invalid_grant" }, { status: 400 })
    return Response.json({ access_token: "access-1", expires_in: 3600, ...(google.granted ? {} : { refresh_token: "refresh-1" }) })
  }
  if (url.href === CHAIN) return new Response(pem.good)
  if (url.href === CHAIN.replace("cert", "other")) return new Response(pem.other)
  assert.equal(request.headers.get("Authorization"), "Bearer access-1")
  if (url.pathname.endsWith("/about")) return Response.json({ user: { permissionId: google.user, emailAddress: "me@example.com" } })
  if (url.pathname === "/drive/v3/files") {
    if (request.method === "GET") return Response.json({ files: google.lists })
    google.created += 1
    return Response.json({ id: FILE })
  }
  if (!url.pathname.endsWith(FILE)) return new Response("", { status: 404 })
  if (request.method === "PATCH") {
    google.doc = await request.json()
    return Response.json({})
  }
  if (url.searchParams.get("alt") === "media") return Response.json(google.doc)
  return Response.json({ id: FILE, appProperties: { app: "my-groceries" }, capabilities: { canEdit: true } })
}

const empty = () => ({ version: 1, kind: "groceries", items: [], removed: {} })
const names = () => google.doc.items.map((item) => item.name).sort()

async function link(action, extra = {}, headers = { Origin: ORIGIN }) {
  const response = await mf.dispatchFetch(`http://worker/links/${action}`, {
    method: "POST", headers, body: JSON.stringify({ session: "s1", fileId: FILE, ...extra }),
  })
  return { status: response.status, body: await response.json() }
}

async function alexa(intent, slots = {}, options = {}) {
  const user = { userId: "amzn-user", accessToken: "token" in options ? options.token : tokens.main }
  const body = JSON.stringify({
    session: { new: options.fresh ?? true, user },
    context: { System: { application: { applicationId: options.skill ?? SKILL }, user } },
    request: {
      type: intent ? "IntentRequest" : "LaunchRequest",
      requestId: randomUUID(),
      timestamp: new Date(Date.now() - (options.age ?? 0)).toISOString(),
      locale: options.locale ?? "es-MX",
      ...(intent ? { intent: { name: intent, slots: Object.fromEntries(Object.entries(slots).map(([k, value]) => [k, { name: k, value }])) } } : {}),
    },
  })
  const signature = createSign("RSA-SHA256").update(body, "utf8").sign(options.key ?? leafKey, "base64")
  const response = await mf.dispatchFetch("http://worker/alexa", {
    method: "POST",
    headers: { SignatureCertChainUrl: options.chain ?? CHAIN, "Signature-256": signature },
    body: options.tamper ? body.replace("es-MX", "en-US") : body,
  })
  const data = await response.json()
  return {
    status: response.status,
    say: data.response?.outputSpeech?.text,
    end: data.response?.shouldEndSession,
    ...(data.response?.card ? { card: data.response.card.type } : {}),
  }
}

const REDIRECT = "https://pitangui.amazon.com/api/skill/link/M123"
const VERIFIER = "a-verifier-only-amazon-knows-0123456789abcdef"
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url")
const get = (path, headers = {}) => mf.dispatchFetch(`https://worker${path}`, { redirect: "manual", headers })

function authorize(extra = {}) {
  const query = { client_id: "alexa", response_type: "code", state: "amazon-state", redirect_uri: REDIRECT, code_challenge: CHALLENGE, code_challenge_method: "S256", ...extra }
  return get(`/alexa/authorize?${new URLSearchParams(query)}`, { "Accept-Language": "es-MX,es" })
}

/** Enables the skill like a person would: Alexa's page, Google, then the page with the lists. */
async function signIn(extra) {
  const start = await authorize(extra)
  const cookie = start.headers.get("Set-Cookie").split(";")[0]
  const state = new URL(start.headers.get("Location")).searchParams.get("state")
  return { cookie, callback: `/auth/callback?state=${state}&code=google-code` }
}

async function choose(cookie, list, origin = "https://worker") {
  const response = await mf.dispatchFetch("https://worker/alexa/choose", {
    method: "POST", redirect: "manual",
    headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/x-www-form-urlencoded" },
    body: list === undefined ? "" : `list=${list}`,
  })
  return { status: response.status, to: response.headers.get("Location") && new URL(response.headers.get("Location")) }
}

async function token(form) {
  const response = await mf.dispatchFetch("https://worker/alexa/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: "alexa", client_secret: "alexa-secret", ...form }).toString(),
  })
  return { status: response.status, body: await response.json() }
}

const trade = (code, extra = {}) => token({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: VERIFIER, ...extra })

async function linkAlexa(list = 0) {
  const { cookie, callback } = await signIn()
  await get(callback, { Cookie: cookie })
  return (await trade((await choose(cookie, list)).to.searchParams.get("code"))).body
}

async function claude(path, key, body) {
  const response = await mf.dispatchFetch(`http://worker/v1/${path}`, {
    method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${key}` }, ...(body ? { body: JSON.stringify(body) } : {}),
  })
  return { status: response.status, body: await response.json() }
}

test("refuses requests that Alexa did not sign", async () => {
  google.doc = empty()
  assert.equal((await alexa("ReadIntent")).status, 200)
  assert.equal((await alexa("ReadIntent", {}, { skill: "amzn1.ask.skill.someone-else" })).status, 401)
  for (const bad of [
    { tamper: true },
    { age: 200_000 },
    { key: pem.otherKey },
    { chain: CHAIN.replace("cert", "other"), key: pem.otherKey },
    { chain: "https://evil.example/echo.api/cert.pem" },
    { chain: "https://s3.amazonaws.com/echo.api/../evil/cert.pem" },
    { chain: "http://s3.amazonaws.com/echo.api/echo-api-cert.pem" },
  ]) assert.equal((await alexa("ReadIntent", {}, bad)).status, 400, JSON.stringify(Object.keys(bad)))
})

test("links need the app, a session and a list this account can edit", async () => {
  assert.equal((await link("status", {}, {})).status, 401)
  assert.equal((await link("status", {}, { Origin: "https://evil.example" })).status, 401)
  assert.equal((await link("status", { session: "nope" })).status, 401)
  assert.equal((await link("claude", { fileId: "someone-elses" })).status, 404)
  assert.deepEqual((await link("status")).body, { alexa: false, claude: false })
})

test("anyone can link their own Alexa by signing in", async () => {
  const mine = { id: FILE, ownedByMe: true, capabilities: { canEdit: true } }
  const shared = { id: "other-file", ownedByMe: false, owners: [{ displayName: "Ana <b>" }], capabilities: { canEdit: true } }
  google.lists = [mine, shared, { id: "read-only", capabilities: { canEdit: false } }]
  const { cookie, callback } = await signIn()
  const page = await (await get(callback, { Cookie: cookie })).text()
  assert.match(page, /Lista de Ana &#60;b&#62;[\s\S]*Tu lista/)
  assert.equal(page.match(/type="radio"/g).length, 2)

  const { status, to } = await choose(cookie, 1)
  assert.equal(status, 303)
  assert.equal(to.origin + to.pathname, REDIRECT)
  assert.equal(to.searchParams.get("state"), "amazon-state")
  const { body } = await trade(to.searchParams.get("code"))
  assert.deepEqual([body.token_type, body.expires_in], ["bearer", 3600])
  assert.equal((await trade(to.searchParams.get("code"))).body.error, "invalid_grant", "a code works once")
  assert.equal((await choose(cookie, 1)).status, 400, "and so does the page")
  tokens.main = body.access_token

  const renewed = await token({ grant_type: "refresh_token", refresh_token: body.refresh_token })
  assert.equal(renewed.status, 200)
  google.doc = empty()
  assert.equal((await alexa("ReadIntent", {}, { token: renewed.body.access_token })).say, "La lista está vacía.")
  assert.equal((await alexa("ReadIntent", {}, { token: body.refresh_token })).card, "LinkAccount", "a refresh token opens nothing")
  assert.equal((await link("status")).body.alexa, true)
})

test("linking refuses whoever is not Alexa or not the same browser", async () => {
  for (const bad of [
    { client_id: "other" }, { state: "" }, { code_challenge_method: "plain" },
    { redirect_uri: "https://evil.example/api/skill/link/M1" }, { redirect_uri: "https://pitangui.amazon.com.evil.example/api/skill/link/M1" },
    { redirect_uri: "http://pitangui.amazon.com/api/skill/link/M1" }, { redirect_uri: "https://pitangui.amazon.com/elsewhere" },
  ]) assert.equal((await authorize(bad)).status, 400, JSON.stringify(bad))

  const other = await signIn()
  assert.equal((await get(other.callback)).status, 400, "no cookie")
  const { cookie, callback } = await signIn()
  assert.equal((await choose(cookie, 0)).status, 400, "before signing in")
  await get(callback, { Cookie: cookie })
  assert.equal((await choose(cookie, 0, "https://evil.example")).status, 400)
  assert.equal((await choose(cookie, 9)).status, 400)
  const code = (await choose(cookie, 1)).to.searchParams.get("code")
  assert.equal((await trade(code, { client_secret: "guess" })).status, 401)
  assert.equal((await trade(code, { code_verifier: "guess" })).body.error, "invalid_grant")
  assert.equal((await token({ grant_type: "refresh_token", refresh_token: "refresh.abc.00" })).body.error, "invalid_grant")
  assert.equal((await alexa("ReadIntent", {}, { token: tokens.main.replace(/.$/, (c) => (c === "0" ? "1" : "0")) })).card, "LinkAccount")

  const plain = await signIn({ code_challenge: "", code_challenge_method: "" })
  await get(plain.callback, { Cookie: plain.cookie })
  const plainCode = (await choose(plain.cookie, 1)).to.searchParams.get("code")
  assert.equal((await token({ grant_type: "authorization_code", code: plainCode, redirect_uri: REDIRECT })).status, 200, "PKCE is optional")

  const cancelled = await signIn()
  const page = await get(cancelled.callback.replace("code=google-code", "error=access_denied"), { Cookie: cancelled.cookie })
  assert.match(await page.text(), /No se pudo conectar/)
})

test("someone without a list gets one", async () => {
  const lists = google.lists
  google.lists = []
  const before = google.created
  const { cookie, callback } = await signIn()
  assert.match(await (await get(callback, { Cookie: cookie })).text(), /Crear mi lista/)
  assert.equal((await choose(cookie)).status, 303)
  assert.equal(google.created, before + 1)
  assert.deepEqual(google.doc.items, [])
  google.lists = lists
})

test("each member's Alexa is their own", async () => {
  google.doc = empty()
  google.user = "222"
  const ana = (await linkAlexa(1)).access_token
  assert.equal((await alexa("ReadIntent", {}, { token: ana })).say, "La lista está vacía.")
  assert.equal((await link("remove", { kind: "alexa" })).body.alexa, false)
  assert.equal((await alexa("ReadIntent", {}, { token: ana })).card, "LinkAccount")
  google.user = "111"
  assert.equal((await link("status")).body.alexa, true)
  assert.equal((await alexa("ReadIntent")).say, "La lista está vacía.")
})

test("Alexa adds, reads and removes", async () => {
  google.doc = empty()
  const unlinked = await alexa("AddIntent", { item: "leche" }, { token: undefined })
  assert.match(unlinked.say, /conecta tu cuenta/)
  assert.deepEqual([unlinked.card, unlinked.end], ["LinkAccount", true])
  assert.match((await alexa("AMAZON.HelpIntent", {}, { token: undefined })).say, /Puedes decir/)
  assert.deepEqual(names(), [])

  const added = await alexa("AddIntent", { item: "leche, 2 kilos de tomate y pan" })
  assert.deepEqual(added, { status: 200, say: "Agregué leche, 2 kilos de tomate y pan.", end: true })
  assert.deepEqual(names(), ["Leche", "Pan", "Tomate"])
  assert.equal(google.doc.items[0].by, "Alexa")
  assert.deepEqual(await alexa("AddIntent", { product: "huevos" }, { fresh: false }), { status: 200, say: "Agregué huevos. ¿Algo más?", end: false })
  assert.match((await alexa("ReadIntent")).say, /^Faltan 4 cosas: .*2 kilos de tomate/)
  assert.equal((await alexa("RemoveIntent", { item: "el pan" })).say, "Quité pan.")
  assert.equal((await alexa("RemoveIntent", { item: "caviar" })).say, "No encontré caviar en la lista.")
  assert.deepEqual(names(), ["Huevos", "Leche", "Tomate"])
  assert.equal((await alexa("AddIntent", { item: "two apples" }, { locale: "en-US" })).say, "Added 2 apples.")
  const launch = await alexa(null)
  assert.match(launch.say, /Mis compras.*\?$/)
  assert.equal(launch.end, false)
})

test("Alexa uses the usual and says it back", async () => {
  google.doc = { ...empty(), usuals: [{ id: "usual:leche", name: "Leche", aliases: ["lechita"], brand: "Lala", qty: "4 L", note: "Deslactosada", at: 1 }] }
  assert.equal((await alexa("AddIntent", { item: "leche y pan" })).say, "Agregué 4 litros de leche Lala y pan.")
  const leche = google.doc.items.find((item) => item.name === "Leche")
  assert.deepEqual([leche.brand, leche.qty, leche.note], ["Lala", "4 L", "Deslactosada"])
  assert.equal(google.doc.usuals.length, 1)
  assert.equal((await alexa("AddIntent", { item: "la lechita" })).say, "Agregué 4 litros de leche Lala.")
  assert.equal(names().filter((name) => name === "Leche").length, 1)
  assert.equal((await alexa("RemoveIntent", { item: "la lechita" })).say, "Quité leche.")
})

test("an Alexa change survives a phone writing over it", async () => {
  google.doc = empty()
  await alexa("AddIntent", { item: "café" })
  google.doc = empty()
  await new Promise((resolve) => setTimeout(resolve, 5_500))
  // Earlier tests may still be putting their own items back, so only look for this one.
  assert.ok(names().includes("Café"))
})

test("signing in to the app after linking Alexa asks for consent in the same window", async () => {
  const start = async (path) => new URL((await get(path)).headers.get("Location"))
  const back = (to) => `/auth/callback?state=${to.searchParams.get("state")}&code=google-code`
  const first = await start(`/auth/start?return_to=${encodeURIComponent(ORIGIN)}`)
  google.granted = true
  const second = await start(back(first))
  assert.equal(second.hostname, "accounts.google.com")
  assert.deepEqual([second.searchParams.get("prompt"), second.searchParams.get("login_hint")], ["consent", "me@example.com"])
  const third = await start(`/auth/start?return_to=${encodeURIComponent(ORIGIN)}`)
  const again = await start(back(third))
  assert.match(await (await get(back(again))).text(), /need_consent/, "never loops")
  google.granted = false
  const page = await (await get(back(second))).text()
  assert.match(page, /"error":null,"session":"[0-9a-f]{64}"/)
})

test("Claude reads the list and marks items as bought", async () => {
  await alexa("AddIntent", { item: "leche y pan" })
  const { key } = (await link("claude")).body
  assert.equal((await claude("list", key.replace(/.$/, (c) => (c === "0" ? "1" : "0")))).status, 401)
  const { items } = (await claude("list", key)).body
  assert.deepEqual(items.map((item) => item.name).sort(), names())
  assert.deepEqual(Object.keys(items[0]), ["id", "name", "brand", "qty", "note"])
  const leche = items.find((item) => item.name === "Leche").id
  const result = (await claude("bought", key, { ids: [leche, "nope"] })).body
  assert.deepEqual([result.bought, result.notFound, result.items.length], [[leche], ["nope"], items.length - 1])
  assert.equal(names().includes("Leche"), false)
  assert.equal((await claude("bought", key, { ids: "all" })).status, 400)

  const second = (await link("claude")).body.key
  assert.equal((await claude("list", key)).status, 401)
  assert.equal((await link("remove", { kind: "claude" })).body.claude, false)
  assert.equal((await claude("list", second)).status, 401)
})

test("a dead Google sign-in is explained, and disconnecting works", async () => {
  google.dead = true
  const dead = await alexa("ReadIntent")
  assert.match(dead.say, /Perdí el acceso/)
  assert.equal(dead.card, "LinkAccount")
  google.dead = false
  await link("remove", { kind: "alexa" })
  assert.equal((await alexa("ReadIntent")).card, "LinkAccount")
})
