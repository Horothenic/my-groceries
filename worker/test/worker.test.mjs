/** Runs the Worker in Cloudflare's own runtime with Google, Drive and Amazon's certificate faked. */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createSign, randomUUID } from "node:crypto"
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
const google = { doc: null, dead: false }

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
    bindings: { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret", ALLOWED_ORIGINS: ORIGIN, ALEXA_SKILL_ID: SKILL },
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
    return Response.json({ access_token: "access-1", expires_in: 3600 })
  }
  if (url.href === CHAIN) return new Response(pem.good)
  if (url.href === CHAIN.replace("cert", "other")) return new Response(pem.other)
  assert.equal(request.headers.get("Authorization"), "Bearer access-1")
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
  const user = { userId: options.user ?? "amzn-user" }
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
  return { status: response.status, say: data.response?.outputSpeech?.text, end: data.response?.shouldEndSession }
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
  for (const bad of [
    { tamper: true },
    { age: 200_000 },
    { skill: "amzn1.ask.skill.someone-else" },
    { key: pem.otherKey },
    { chain: CHAIN.replace("cert", "other"), key: pem.otherKey },
    { chain: "https://evil.example/echo.api/cert.pem" },
    { chain: "https://s3.amazonaws.com/echo.api/../evil/cert.pem" },
    { chain: "http://s3.amazonaws.com/echo.api/echo-api-cert.pem" },
  ]) assert.equal((await alexa("ReadIntent", {}, bad)).status, 401, JSON.stringify(Object.keys(bad)))
})

test("links need the app, a session and a list this account can edit", async () => {
  assert.equal((await link("status", {}, {})).status, 401)
  assert.equal((await link("status", {}, { Origin: "https://evil.example" })).status, 401)
  assert.equal((await link("status", { session: "nope" })).status, 401)
  assert.equal((await link("claude", { fileId: "someone-elses" })).status, 404)
  assert.deepEqual((await link("status")).body, { alexa: false, claude: false })
})

test("Alexa pairs with a code, then adds, reads and removes", async () => {
  google.doc = empty()
  assert.match((await alexa("AddIntent", { item: "leche" })).say, /Falta conectar/)
  assert.match((await alexa("PairIntent", { code: "12" })).say, /no funciona/)
  const { code } = (await link("alexa")).body
  assert.match(code, /^[1-9]\d{5}$/)
  assert.match((await alexa("PairIntent", { code })).say, /Listo/)
  assert.match((await alexa("PairIntent", { code }, { user: "second" })).say, /no funciona/)
  assert.equal((await link("status")).body.alexa, true)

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
  assert.match((await alexa(null)).say, /Mis compras/)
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
  assert.match((await alexa("ReadIntent")).say, /Perdí el acceso/)
  google.dead = false
  await link("remove", { kind: "alexa" })
  assert.match((await alexa("ReadIntent")).say, /Falta conectar/)
})

test("wrong codes run out", async () => {
  for (let i = 0; i < 5; i += 1) await alexa("PairIntent", { code: "999" }, { user: "guesser" })
  const { code } = (await link("alexa")).body
  assert.match((await alexa("PairIntent", { code }, { user: "guesser" })).say, /muchos intentos/)
})
