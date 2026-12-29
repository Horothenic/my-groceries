import { addItems, findItem, parseSpoken, productKey, removeItems, type Item } from "../../src/groceries"
import { verifyAlexa } from "./alexaVerify"
import { changeList, GoogleError, readList, type ListAccess } from "./google"
import type { Env } from "./index"
import { findAccess, pairAlexa } from "./links"

type AlexaRequest = {
  session?: { new?: boolean; user?: { userId?: string } }
  context?: { System?: { application?: { applicationId?: string }; user?: { userId?: string } } }
  request: {
    type: string
    locale?: string
    intent?: { name: string; slots?: Record<string, { value?: string } | undefined> }
  }
}

type Reply = { say: string; ask?: string }
type Language = "es" | "en"

const READ_LIMIT = 15

const TEXT = {
  es: {
    and: "y",
    of: " de ",
    ask: "¿Algo más?",
    welcome: "Mis compras. Di, por ejemplo: agrega leche y pan.",
    help: "Puedes decir: agrega leche, quita el pan, o qué hay en la lista. ¿Qué hacemos?",
    pairFirst: "Falta conectar tu lista. En la app My Groceries, abre Settings, toca Connect en Alexa, y dime: el código es, y los seis números.",
    paired: "Listo, ya estoy conectada a tu lista. Di, por ejemplo: agrega leche.",
    wrongCode: "Ese código no funciona. Revisa el número en la app y dime: el código es, y los seis números.",
    blocked: "Fueron muchos intentos. Espera diez minutos y pide un código nuevo en la app.",
    notHeard: "No entendí el producto. Di, por ejemplo: agrega leche.",
    added: (what: string) => `Agregué ${what}.`,
    removed: (what: string) => `Quité ${what}.`,
    missing: (what: string) => `No encontré ${what} en la lista.`,
    empty: "La lista está vacía.",
    list: (count: number, what: string) => (count === 1 ? `Falta comprar ${what}.` : `Faltan ${count} cosas: ${what}.`),
    more: (count: number) => `${count} más`,
    bye: "Listo.",
    relink: "Perdí el acceso a tu lista. Vuelve a conectar Alexa en los ajustes de My Groceries.",
    failed: "No pude abrir la lista. Intenta otra vez en un momento.",
  },
  en: {
    and: "and",
    of: " of ",
    ask: "Anything else?",
    welcome: "My Groceries. Say, for example: add milk and bread.",
    help: "You can say: add milk, remove bread, or what's on the list. What would you like?",
    pairFirst: "Your list isn't connected yet. In the My Groceries app, open Settings, tap Connect next to Alexa, and tell me: the code is, and the six digits.",
    paired: "Done, I'm connected to your list. Say, for example: add milk.",
    wrongCode: "That code doesn't work. Check the number in the app and tell me: the code is, and the six digits.",
    blocked: "That was too many tries. Wait ten minutes and ask for a new code in the app.",
    notHeard: "I didn't catch the item. Say, for example: add milk.",
    added: (what: string) => `Added ${what}.`,
    removed: (what: string) => `Removed ${what}.`,
    missing: (what: string) => `I couldn't find ${what} on the list.`,
    empty: "The list is empty.",
    list: (count: number, what: string) => (count === 1 ? `You need ${what}.` : `You need ${count} things: ${what}.`),
    more: (count: number) => `${count} more`,
    bye: "Done.",
    relink: "I lost access to your list. Connect Alexa again in the My Groceries settings.",
    failed: "I couldn't open the list. Try again in a moment.",
  },
}

export async function handleAlexa(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const raw = await request.text()
  await verifyAlexa(request, raw)
  const data = JSON.parse(raw) as AlexaRequest
  if (!env.ALEXA_SKILL_ID || data.context?.System?.application?.applicationId !== env.ALEXA_SKILL_ID) throw new Error("auth")
  if (data.request.type === "SessionEndedRequest") return Response.json({ version: "1.0", response: {} })

  const language: Language = data.request.locale?.startsWith("es") ? "es" : "en"
  const reply = await answer(data, env, ctx, language).catch((error: unknown): Reply => {
    const dead = error instanceof GoogleError && error.message !== "network"
    return { say: dead ? TEXT[language].relink : TEXT[language].failed }
  })
  return Response.json({
    version: "1.0",
    response: {
      outputSpeech: { type: "PlainText", text: reply.ask && reply.ask !== reply.say ? `${reply.say} ${reply.ask}` : reply.say },
      ...(reply.ask ? { reprompt: { outputSpeech: { type: "PlainText", text: reply.ask } } } : {}),
      shouldEndSession: !reply.ask,
    },
  })
}

async function answer(data: AlexaRequest, env: Env, ctx: ExecutionContext, language: Language): Promise<Reply> {
  const t = TEXT[language]
  const intent = data.request.type === "IntentRequest" ? data.request.intent : undefined
  const slot = (name: string) => intent?.slots?.[name]?.value?.trim() ?? ""
  const userId = data.context?.System?.user?.userId ?? data.session?.user?.userId ?? ""
  if (!userId) throw new Error("auth")
  /** "Alexa, tell my groceries to add milk" is one shot; inside an open session, keep listening. */
  const more = data.session?.new === false ? { ask: t.ask } : {}

  switch (intent?.name) {
    case "AMAZON.StopIntent":
    case "AMAZON.CancelIntent":
    case "AMAZON.NoIntent":
      return { say: t.bye }
    case "PairIntent": {
      const result = await pairAlexa(env, userId, slot("code").replace(/\D/g, ""))
      if (result === "ok") return { say: t.paired, ask: t.paired }
      return result === "blocked" ? { say: t.blocked } : { say: t.wrongCode, ask: t.wrongCode }
    }
  }

  const access = await findAccess(env, "alexa", userId)
  if (!access) return { say: t.pairFirst, ask: t.pairFirst }

  switch (intent?.name) {
    case undefined:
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
      return { say: t.help, ask: t.help }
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
