/** The list, its merge rules and the text parser. Shared by the app and the Worker, so no browser APIs here. */

export type Item = {
  id: string
  name: string
  /** Free text: "2", "1 kilo". Empty means just one. */
  qty: string
  brand: string
  /** Type, size, anything else that helps whoever is buying. */
  note: string
  /** Who added it last: a person's name, or "Alexa". Empty while the list is only in one browser. */
  by: string
  added: number
  /** When it last changed. The newest change wins, so nobody needs a common base to edit. */
  at: number
}

/** What a plain "leche" means in this house: how much, and which one. */
export type Usual = {
  /** Built from the name, so two people defining the same product meet in one entry. */
  id: string
  name: string
  /** Other ways to say it. */
  aliases: string[]
  brand: string
  qty: string
  note: string
  at: number
}

export type Groceries = {
  version: 1
  kind: "groceries"
  items: Item[]
  usuals: Usual[]
  /** Deleted ids and when. An item missing without a mark here was never seen, not deleted. */
  removed: Record<string, number>
}

export type NewItem = { name: string; qty: string }

export const APP_KEY = "my-groceries"

export function emptyGroceries(): Groceries {
  return { version: 1, kind: "groceries", items: [], usuals: [], removed: {} }
}

/** Newest change wins per item. Commutative and repeatable, so a lost write heals on the next sync. */
export function mergeGroceries(a: Groceries, b: Groceries): Groceries {
  const removed: Record<string, number> = {}
  for (const id of [...new Set([...Object.keys(a.removed), ...Object.keys(b.removed)])].sort()) {
    removed[id] = Math.max(a.removed[id] ?? 0, b.removed[id] ?? 0)
  }
  return {
    version: 1,
    kind: "groceries",
    items: newest([...a.items, ...b.items], removed).sort((x, y) => y.added - x.added || (x.id < y.id ? -1 : 1)),
    usuals: newest([...a.usuals, ...b.usuals], removed).sort((x, y) => (x.id < y.id ? -1 : 1)),
    removed,
  }
}

function newest<T extends { id: string; at: number }>(all: T[], removed: Record<string, number>): T[] {
  const kept = new Map<string, T>()
  for (const item of all) {
    if (item.at <= (removed[item.id] ?? -1)) continue
    const other = kept.get(item.id)
    if (!other || item.at > other.at || (item.at === other.at && content(item) > content(other))) kept.set(item.id, item)
  }
  return [...kept.values()]
}

export function sameGroceries(a: Groceries, b: Groceries): boolean {
  return serializeGroceries(mergeGroceries(a, emptyGroceries())) === serializeGroceries(mergeGroceries(b, emptyGroceries()))
}

export function serializeGroceries(doc: Groceries): string {
  return `${JSON.stringify(doc, null, 2)}\n`
}

export function parseGroceries(raw: string): Groceries | null {
  try {
    const data = JSON.parse(raw) as Partial<Groceries> | null
    if (!data || data.kind !== "groceries" || data.version !== 1 || !Array.isArray(data.items)) return null
    const removed: Record<string, number> = {}
    for (const [id, at] of Object.entries(data.removed ?? {})) if (typeof at === "number") removed[id] = at
    return {
      version: 1,
      kind: "groceries",
      items: data.items
        .filter((item) => !!item && typeof item.id === "string" && typeof item.name === "string")
        .map((item) => ({
          id: item.id,
          name: item.name,
          qty: text(item.qty),
          brand: text(item.brand),
          note: text(item.note),
          by: text(item.by),
          added: stamp(item.added),
          at: stamp(item.at),
        })),
      usuals: (Array.isArray(data.usuals) ? data.usuals : [])
        .filter((usual) => !!usual && typeof usual.id === "string" && typeof usual.name === "string")
        .map((usual) => ({
          id: usual.id,
          name: usual.name,
          aliases: (Array.isArray(usual.aliases) ? usual.aliases : []).filter((alias) => typeof alias === "string"),
          brand: text(usual.brand),
          qty: text(usual.qty),
          note: text(usual.note),
          at: stamp(usual.at),
        })),
      removed,
    }
  } catch {
    return null
  }
}

export function updateItems(
  doc: Groceries,
  ids: Iterable<string>,
  change: Partial<Pick<Item, "name" | "brand" | "qty" | "note">>,
  now = Date.now(),
): Groceries {
  const wanted = new Set(ids)
  return {
    ...doc,
    items: doc.items.map((item) => (wanted.has(item.id) ? { ...item, ...change, at: Math.max(now, item.at + 1) } : item)),
  }
}

/** Items leave the list when they are bought or deleted. */
export function removeItems(doc: Groceries, ids: Iterable<string>, now = Date.now()): Groceries {
  const wanted = new Set(ids)
  const removed = { ...doc.removed }
  for (const item of doc.items) if (wanted.has(item.id)) removed[item.id] = Math.max(now, item.at)
  return { ...doc, items: doc.items.filter((item) => !wanted.has(item.id)), removed }
}

/** Undoes a removal, unless the same product came back some other way. */
export function restoreItem(doc: Groceries, item: Item, now = Date.now()): Groceries {
  const key = productKey(doc, item.name)
  if (doc.items.some((known) => known.id === item.id || productKey(doc, known.name) === key)) return doc
  const at = Math.max(now, item.at + 1, (doc.removed[item.id] ?? 0) + 1)
  return { ...doc, items: [...doc.items, { ...item, at }].sort((x, y) => y.added - x.added) }
}

/** The usual someone means, by its name or by any of its other names. */
export function findUsual(usuals: Usual[], name: string): Usual | null {
  const key = itemKey(name)
  return (
    usuals.find((usual) => itemKey(usual.name) === key) ??
    usuals.find((usual) => usual.aliases.some((alias) => itemKey(alias) === key)) ??
    null
  )
}

/** "Lechita" and "Leche" are one product once a usual says so. */
export function productKey(doc: Groceries, name: string): string {
  return itemKey(findUsual(doc.usuals, name)?.name ?? name)
}

export type UsualDetails = { name: string; brand: string; qty: string; note: string; aliases?: string[] }

/** Without `aliases` it only updates the other details of whichever usual that name already means. */
export function setUsual(doc: Groceries, details: UsualDetails, now = Date.now()): Groceries {
  const known = details.aliases ? null : findUsual(doc.usuals, details.name)
  const name = known?.name ?? details.name
  const id = usualId(name)
  const before = doc.usuals.find((usual) => usual.id === id)
  const seen = new Set([itemKey(name)])
  const aliases = (details.aliases ?? known?.aliases ?? []).map(withoutArticle).filter((alias) => {
    const key = itemKey(alias)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
  const at = Math.max(now, (before?.at ?? 0) + 1, (doc.removed[id] ?? 0) + 1)
  const next: Usual = { id, name, aliases, brand: details.brand, qty: details.qty, note: details.note, at }
  return { ...doc, usuals: [...doc.usuals.filter((usual) => usual.id !== id), next] }
}

export function removeUsual(doc: Groceries, id: string, now = Date.now()): Groceries {
  const gone = doc.usuals.find((usual) => usual.id === id)
  if (!gone) return doc
  return {
    ...doc,
    usuals: doc.usuals.filter((usual) => usual.id !== id),
    removed: { ...doc.removed, [id]: Math.max(now, gone.at) },
  }
}

function usualId(name: string): string {
  return `usual:${itemKey(name)}`
}

/** What was said wins over the usual quantity. Something already on the list is updated, not repeated. */
export function addItems(doc: Groceries, added: NewItem[], by: string, now = Date.now()): Groceries {
  let items = doc.items
  added.forEach(({ name: said, qty }, index) => {
    const usual = findUsual(doc.usuals, said)
    const name = usual?.name ?? said
    const known = items.find((item) => productKey(doc, item.name) === itemKey(name))
    if (!known) {
      const next: Item = {
        id: crypto.randomUUID(),
        name,
        qty: qty || (usual?.qty ?? ""),
        brand: usual?.brand ?? "",
        note: usual?.note ?? "",
        by,
        added: now + index,
        at: now,
      }
      items = [next, ...items]
    } else if (qty !== "" && qty !== known.qty) {
      items = items.map((item) => (item.id === known.id ? { ...known, qty, by, at: Math.max(now, known.at + 1) } : item))
    }
  })
  return { ...doc, items }
}

/** Finds what someone means by "la leche": the exact product first, then one that contains those words. */
export function findItem(doc: Groceries, spoken: string): Item | null {
  const key = productKey(doc, parseOne(spoken).name)
  if (!key) return null
  const { items } = doc
  return (
    items.find((item) => productKey(doc, item.name) === key) ??
    items.find((item) => ` ${itemKey(item.name)} `.includes(` ${key} `)) ??
    null
  )
}

/** Case, accents and a final "s" do not make a different product. */
export function itemKey(name: string): string {
  return plain(name)
    .split(/\s+/)
    .map((word) => (word.length > 3 ? word.replace(/s$/, "") : word))
    .join(" ")
    .trim()
}

/** Typed text only splits on commas and lines. */
export function parseTyped(raw: string): NewItem[] {
  return raw.split(/[,\n;]+/).map(parseOne).filter((item) => item.name !== "")
}

const TOGETHER = /\b(mac|half|salt|peanut butter) and (cheese|half|vinegar|pepper|jelly)\b/gi

/** Speech has no commas, so "leche, pan y huevos" also splits on "y" and "and". */
export function parseSpoken(raw: string): NewItem[] {
  return raw
    .replace(/\s+(a|en|de)\s+(la|mi|nuestra)\s+lista(\s+de\s+\S+)?\s*$/i, "")
    .replace(/\s+(to|on)\s+(the|my|our)(\s+\S+)?\s+list\s*$/i, "")
    .replace(TOGETHER, "$1\u0000$2")
    .split(/\s*,\s*(?:(?:y|e|and)\s+)?|\s+(?:y|e|and)\s+/i)
    .map((part) => parseOne(part.replace(/\u0000/g, " and ")))
    .filter((item) => item.name !== "")
}

const NUMBERS: Record<string, string> = {
  un: "", una: "", uno: "", a: "", an: "", one: "",
  dos: "2", tres: "3", cuatro: "4", cinco: "5", seis: "6", siete: "7", ocho: "8", nueve: "9", diez: "10", doce: "12",
  two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", twelve: "12",
  medio: "1/2", media: "1/2", half: "1/2",
}
const UNIT =
  /^(kilos?|kg|gramos?|grams?|g|litros?|liters?|l|libras?|pounds?|lbs?|onzas?|ounces?|oz|galon(?:es)?|gallons?|docenas?|dozens?|paquetes?|packs?|packages?|latas?|cans?|bolsas?|bags?|cajas?|box(?:es)?|botellas?|bottles?|frascos?|jars?|piezas?|manojos?|bunch(?:es)?|rollos?|rolls?)$/

function withoutArticle(raw: string): string {
  let words = raw.trim().split(/\s+/)
  while (words.length > 1 && /^(el|la|los|las|the|some|unos|unas|más|more)$/i.test(words[0])) words = words.slice(1)
  return words.join(" ")
}

function parseOne(raw: string): NewItem {
  let words = withoutArticle(raw.trim().replace(/[.!?]+$/, "")).split(" ").filter(Boolean)
  let qty = ""
  // "7 Up" is a drink, not seven of something.
  if (words.length > 1 && !/^7 ?up\b/i.test(words.join(" "))) {
    const first = plain(words[0])
    const glued = /^(\d+(?:[.,/]\d+)?)([a-z]+)$/.exec(first)
    const number = /^\d+(?:[.,/]\d+)?$/.test(first) ? first : glued && UNIT.test(glued[2]) ? glued[1] : NUMBERS[first]
    if (number !== undefined) {
      const unit = glued ? glued[2] : UNIT.test(plain(words[1])) ? words[1].toLowerCase() : ""
      const rest = words.slice(unit && !glued ? 2 : 1)
      const product = unit && /^(de|of)$/i.test(rest[0] ?? "") ? rest.slice(1) : rest
      if (product.length > 0) {
        words = product
        qty = unit ? `${number || "1"} ${unit}` : number === "1" ? "" : number
      }
    }
  }
  const name = words.join(" ").slice(0, 120)
  return { name: name.charAt(0).toLocaleUpperCase() + name.slice(1), qty }
}

function plain(value: string): string {
  return value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim()
}

/** Key order must not matter when two copies carry the same time. */
function content(item: object): string {
  return JSON.stringify(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
}

function text(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function stamp(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}
