import { addItems, findItem, parseSpoken, productKey, removeItems, type Item } from "../../src/groceries"
import { alexaAccess } from "./alexaLink"
import { verifyAlexa } from "./alexaVerify"
import { changeList, GoogleError, readList, type ListAccess } from "./google"
import type { Env } from "./index"

type AlexaRequest = {
  session?: { new?: boolean }
  context?: { System?: { application?: { applicationId?: string }; user?: { accessToken?: string } } }
  request: {
    type: string
    locale?: string
    intent?: { name: string; slots?: Record<string, { value?: string } | undefined> }
  }
}

/** `link` shows the card that opens account linking in the Alexa app. */
type Reply = { say: string; ask?: string; link?: boolean }
type Language = "es" | "en"

const READ_LIMIT = 15

const TEXT = {
  es: {
    and: "y",
    of: " de ",
    ask: "¿Algo más?",
    welcome: "Bienvenido a Mis compras. ¿Qué agrego a tu lista?",
    help: "Mis compras lleva tu lista del súper. Puedes decir: agrega leche, quita el pan, o qué hay en la lista. ¿Qué hacemos?",
    linkFirst: "Para empezar, conecta tu cuenta de Google. Abre la app de Alexa, donde te dejé una tarjeta para hacerlo.",
    notHeard: "No entendí el producto. ¿Qué agrego?",
    added: (what: string) => `Agregué ${what}.`,
    removed: (what: string) => `Quité ${what}.`,
    missing: (what: string) => `No encontré ${what} en la lista.`,
    empty: "La lista está vacía.",
    list: (count: number, what: string) => (count === 1 ? `Falta comprar ${what}.` : `Faltan ${count} cosas: ${what}.`),
    more: (count: number) => `${count} más`,
    bye: "Listo.",
    relink: "Perdí el acceso a tu lista. En la app de Alexa, desactiva Mis compras y actívala otra vez para conectar tu cuenta.",
    failed: "No pude abrir la lista. Intenta otra vez en un momento.",
  },
  en: {
    and: "and",
    of: " of ",
    ask: "Anything else?",
    welcome: "Welcome to My Groceries. What should I add to your list?",
    help: "My Groceries keeps your shopping list. You can say: add milk, remove bread, or what's on the list. What would you like?",
    linkFirst: "To get started, connect your Google account. Open the Alexa app, where I left you a card to do it.",
    notHeard: "I didn't catch the item. What should I add?",
    added: (what: string) => `Added ${what}.`,
    removed: (what: string) => `Removed ${what}.`,
    missing: (what: string) => `I couldn't find ${what} on the list.`,
    empty: "The list is empty.",
    list: (count: number, what: string) => (count === 1 ? `You need ${what}.` : `You need ${count} things: ${what}.`),
    more: (count: number) => `${count} more`,
    bye: "Done.",
    relink: "I lost access to your list. In the Alexa app, disable My Groceries and enable it again to connect your account.",
    failed: "I couldn't open the list. Try again in a moment.",
  },
}

export async function handleAlexa(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const raw = await request.text()
  try {
    await verifyAlexa(request, raw)
  } catch (error) {
    console.warn("Alexa request refused:", error instanceof Error ? error.message : error)
    // Amazon checks that a request it did not sign gets exactly this.
    return Response.json({ error: "signature" }, { status: 400 })
  }
  const data = JSON.parse(raw) as AlexaRequest
  if (!env.ALEXA_SKILL_ID || data.context?.System?.application?.applicationId !== env.ALEXA_SKILL_ID) {
    console.warn("Alexa request refused: another skill")
    throw new Error("auth")
  }
  if (data.request.type === "SessionEndedRequest") return Response.json({ version: "1.0", response: {} })

  const language: Language = data.request.locale?.startsWith("es") ? "es" : "en"
  const reply = await answer(data, env, ctx, language).catch((error: unknown): Reply => {
    console.warn("Alexa request failed:", error instanceof Error ? error.message : "unknown")
    const dead = error instanceof GoogleError && error.message !== "network"
    return dead ? { say: TEXT[language].relink, link: true } : { say: TEXT[language].failed }
  })
  return Response.json({
    version: "1.0",
    response: {
      outputSpeech: { type: "PlainText", text: reply.ask && reply.ask !== reply.say ? `${reply.say} ${reply.ask}` : reply.say },
      ...(reply.ask ? { reprompt: { outputSpeech: { type: "PlainText", text: reply.ask } } } : {}),
      ...(reply.link ? { card: { type: "LinkAccount" } } : {}),
      shouldEndSession: !reply.ask,
    },
  })
}

async function answer(data: AlexaRequest, env: Env, ctx: ExecutionContext, language: Language): Promise<Reply> {
  const t = TEXT[language]
  const intent = data.request.type === "IntentRequest" ? data.request.intent : undefined
  const slot = (name: string) => intent?.slots?.[name]?.value?.trim() ?? ""
  /** "Alexa, tell my groceries to add milk" is one shot; inside an open session, keep listening. */
  const more = data.session?.new === false ? { ask: t.ask } : {}

  switch (intent?.name) {
    case "AMAZON.StopIntent":
    case "AMAZON.CancelIntent":
    case "AMAZON.NoIntent":
      return { say: t.bye }
    case "AMAZON.HelpIntent":
    case "AMAZON.FallbackIntent":
      return { say: t.help, ask: t.help }
  }

  const access = await alexaAccess(env, data.context?.System?.user?.accessToken)
  if (!access) return { say: t.linkFirst, link: true }

  switch (intent?.name) {
    case undefined:
    case "AMAZON.NavigateHomeIntent":
      return { say: t.welcome, ask: t.welcome }
    case "AddIntent":
      return { ...(await add(env, ctx, access, slot("item") || slot("product"), language)), ...more }
    case "RemoveIntent": {
      const spoken = slot("item") || slot("product")
      let found: Item | null = null
      await changeList(env, ctx, access, (doc) => {
        found = findItem(doc, spoken)
        return found ? removeItems(doc, [(found as Item).id]) : doc
      })
      const gone = found as Item | null
      return { say: gone ? t.removed(gone.name.toLowerCase()) : spoken ? t.missing(spoken) : t.notHeard, ...more }
    }
    case "ReadIntent": {
      const { items } = await readList(env, access)
      if (items.length === 0) return { say: t.empty, ...more }
      const names = items.slice(0, READ_LIMIT).map((item) => speak(item, language))
      if (items.length > READ_LIMIT) names.push(t.more(items.length - READ_LIMIT))
      return { say: t.list(items.length, join(names, language)), ...more }
    }
    default:
      throw new Error("intent")
  }
}

async function add(env: Env, ctx: ExecutionContext, access: ListAccess, spoken: string, language: Language): Promise<Reply> {
  const t = TEXT[language]
  const items = parseSpoken(spoken)
  if (items.length === 0) return { say: t.notHeard, ask: t.notHeard }
  const doc = await changeList(env, ctx, access, (before) => addItems(before, items, "Alexa"))
  // Say what ended up on the list, so a usual ("4 L de leche Lala") can be heard and corrected.
  const added = items.map((item) => doc.items.find((known) => productKey(doc, known.name) === productKey(doc, item.name)) ?? item)
  return { say: t.added(join(added.map((item) => speak(item, language)), language)) }
}

/** Written units that sound wrong when read as letters. */
const UNITS: Record<Language, Record<string, string>> = {
  es: { l: "litros", lt: "litros", kg: "kilos", g: "gramos", gr: "gramos", ml: "mililitros", lb: "libras", pz: "piezas" },
  en: { l: "liters", kg: "kilos", g: "grams", ml: "milliliters", lb: "pounds", oz: "ounces", pz: "pieces" },
}

function speak(item: { name: string; qty: string; brand?: string }, language: Language): string {
  const name = [item.name.toLowerCase(), item.brand].filter(Boolean).join(" ")
  if (!item.qty) return name
  // "2 kilos de tomate", but "2 leches".
  const qty = item.qty.replace(/[a-z]+/gi, (word) => UNITS[language][word.toLowerCase()] ?? word)
  return /[a-z]/i.test(qty) ? `${qty}${TEXT[language].of}${name}` : `${qty} ${name}`
}

function join(parts: string[], language: Language): string {
  if (parts.length < 2) return parts.join("")
  return `${parts.slice(0, -1).join(", ")} ${TEXT[language].and} ${parts[parts.length - 1]}`
}
