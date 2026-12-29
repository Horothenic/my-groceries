import assert from "node:assert/strict"
import test from "node:test"
import {
  addItems, emptyGroceries, findItem, mergeGroceries, parseGroceries, parseSpoken, parseTyped,
  findUsual, removeItems, removeUsual, restoreItem, sameGroceries, serializeGroceries, setUsual, updateItems,
} from "../../src/groceries.ts"

const flat = (items) => items.map(({ name, qty }) => (qty ? `${qty}|${name}` : name))

test("typed text splits on commas and keeps quantities", () => {
  assert.deepEqual(flat(parseTyped("leche, 2 kilos de tomate, pan y mantequilla, 7 up, 500g queso, una papaya, 1 pan")), [
    "Leche", "2 kilos|Tomate", "Pan y mantequilla", "7 up", "500 g|Queso", "Papaya", "Pan",
  ])
  assert.deepEqual(parseTyped(" , \n"), [])
})

test("spoken text splits on y / and", () => {
  assert.deepEqual(flat(parseSpoken("dos leches pan y media docena de huevos")), ["2|Leches pan", "1/2 docena|Huevos"])
  assert.deepEqual(flat(parseSpoken("leche, pan y huevos a la lista")), ["Leche", "Pan", "Huevos"])
  assert.deepEqual(flat(parseSpoken("mac and cheese and two apples to my list")), ["Mac and cheese", "2|Apples"])
  assert.deepEqual(flat(parseSpoken("la leche")), ["Leche"])
  assert.deepEqual(flat(parseSpoken("jugo de naranja")), ["Jugo de naranja"])
})

test("adding a known product does not repeat it", () => {
  let doc = addItems(emptyGroceries(), parseTyped("Leche, plátano"), "Ana", 1)
  doc = addItems(doc, parseTyped("3 leches, Platanos"), "Alexa", 2)
  assert.deepEqual(flat(doc.items).sort(), ["3|Leche", "Plátano"])
  assert.equal(findItem(doc, "la leche").name, "Leche")
})

test("undo brings a bought item back, once", () => {
  const list = addItems(emptyGroceries(), parseTyped("leche, pan"), "", 1)
  const leche = findItem(list, "leche")
  const bought = removeItems(list, [leche.id], 5)
  const back = restoreItem(bought, leche, 5)
  // Whoever already saw it leave gets it back too.
  assert.deepEqual(mergeGroceries(bought, back).items.map((item) => item.name), list.items.map((item) => item.name))
  assert.equal(restoreItem(addItems(bought, parseTyped("leches"), "", 6), leche, 7).items.length, 2)
  assert.equal(restoreItem(back, leche, 8), back)
})

test("merge commutes, keeps both edits and does not bring back deletions", () => {
  const base = addItems(emptyGroceries(), parseTyped("leche, pan, queso"), "", 1)
  const id = (name) => base.items.find((item) => item.name === name).id
  const phone = removeItems(updateItems(base, [id("Leche")], { brand: "Lala" }, 10), [id("Pan")], 11)
  const other = addItems(updateItems(base, [id("Queso")], { note: "Oaxaca" }, 12), parseTyped("café"), "Alexa", 13)
  const merged = mergeGroceries(phone, other)
  assert.ok(sameGroceries(merged, mergeGroceries(other, phone)))
  assert.ok(sameGroceries(merged, mergeGroceries(merged, base)))
  assert.deepEqual(merged.items.map((item) => item.name).sort(), ["Café", "Leche", "Queso"])
  assert.equal(merged.items.find((item) => item.name === "Leche").brand, "Lala")
  assert.equal(merged.items.find((item) => item.name === "Queso").note, "Oaxaca")
  assert.ok(sameGroceries(merged, parseGroceries(serializeGroceries(merged))))
})

test("a usual fills in quantity and brand, and what was said wins", () => {
  const base = setUsual(emptyGroceries(), { name: "Leche", brand: "Lala", qty: "4 L", note: "Deslactosada" }, 1)
  const [plain] = addItems(base, parseSpoken("la leche"), "Alexa", 2).items
  assert.deepEqual([plain.name, plain.brand, plain.qty, plain.note], ["Leche", "Lala", "4 L", "Deslactosada"])
  const [two] = addItems(base, parseSpoken("dos leches"), "Alexa", 2).items
  assert.deepEqual([two.qty, two.brand], ["2", "Lala"])
  const [almond] = addItems(base, parseSpoken("leche de almendra"), "Alexa", 2).items
  assert.deepEqual([almond.qty, almond.brand], ["", ""])
})

test("usuals merge, and a deleted one can be defined again", () => {
  const base = setUsual(emptyGroceries(), { name: "Leche", brand: "", qty: "4 L", note: "" }, 1)
  const gone = removeUsual(base, base.usuals[0].id, 2)
  assert.deepEqual(mergeGroceries(gone, base).usuals, [])
  const back = setUsual(gone, { name: "Leches", brand: "", qty: "2 L", note: "" }, 2)
  assert.deepEqual(mergeGroceries(back, base).usuals.map((usual) => usual.qty), ["2 L"])
  assert.ok(sameGroceries(back, parseGroceries(serializeGroceries(back))))
  assert.deepEqual(parseGroceries('{"version":1,"kind":"groceries","items":[]}').usuals, [])
})

test("every other name reaches the same product", () => {
  const base = setUsual(emptyGroceries(), { name: "Leche", brand: "", qty: "4 L", note: "Lala", aliases: ["la lechita", " milk ", "Leches", "Milk"] }, 1)
  assert.deepEqual(base.usuals[0].aliases, ["lechita", "milk"])
  let doc = addItems(base, parseSpoken("dos lechitas"), "Alexa", 2)
  assert.deepEqual([doc.items[0].name, doc.items[0].qty, doc.items[0].note], ["Leche", "2", "Lala"])
  doc = addItems(doc, parseTyped("milk, leche"), "", 3)
  assert.equal(doc.items.length, 1)
  assert.equal(findItem(doc, "la lechita").name, "Leche")

  // Added under another name before the usual existed.
  const early = addItems(emptyGroceries(), parseTyped("Milk"), "", 1)
  assert.equal(addItems({ ...early, usuals: base.usuals }, parseTyped("leche"), "", 2).items.length, 1)

  // "Use this every time" on an item keeps the other names.
  const updated = setUsual(base, { name: "milk", brand: "", qty: "2 L", note: "" }, 5)
  assert.deepEqual(updated.usuals.map(({ name, qty, aliases }) => [name, qty, aliases]), [["Leche", "2 L", ["lechita", "milk"]]])
  assert.equal(findUsual(updated.usuals, "crema"), null)
  assert.ok(sameGroceries(updated, parseGroceries(serializeGroceries(updated))))
})
