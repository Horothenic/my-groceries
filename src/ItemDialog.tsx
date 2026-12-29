import { useState } from "react"
import { Popup } from "./Popup"

export type ItemDetails = { name: string; brand: string; qty: string; note: string; aliases?: string[] }

/** The details of a product, for an item on the list or for a usual. */
export function ItemDialog({
  title,
  item,
  rememberable = false,
  problem,
  onClose,
  onSave,
  onDelete,
}: {
  title: string
  item: ItemDetails
  /** Offers to keep these details as the usual for this product. */
  rememberable?: boolean
  /** Why these details cannot be saved, if they cannot. */
  problem?: (details: ItemDetails) => string
  onClose: () => void
  onSave: (details: ItemDetails, remember: boolean) => void
  onDelete?: () => void
}) {
  const [name, setName] = useState(item.name)
  const [brand, setBrand] = useState(item.brand)
  const [qty, setQty] = useState(item.qty)
  const [note, setNote] = useState(item.note)
  const [aliases, setAliases] = useState(item.aliases?.join(", ") ?? "")
  const [remember, setRemember] = useState(false)
  const details: ItemDetails = {
    name: name.trim(),
    brand: brand.trim(),
    qty: qty.trim(),
    note: note.trim(),
    ...(item.aliases ? { aliases: aliases.split(",").map((alias) => alias.trim()).filter(Boolean) } : {}),
  }
  const wrong = problem?.(details) ?? ""
  const ready = details.name !== "" && !wrong

  return (
    <Popup
      title={title}
      onClose={onClose}
      onSubmit={() => ready && onSave(details, remember)}
    >
      {(close) => (
        <>
          <label className="field-label">
            Item
            <input className="popup-field" value={name} maxLength={120} placeholder="Milk" onChange={(event) => setName(event.target.value)} />
          </label>
          {item.aliases && (
            <label className="field-label">
              Also called
              <input
                className="popup-field"
                value={aliases}
                maxLength={300}
                placeholder="Lechita, milk…"
                autoCapitalize="none"
                onChange={(event) => setAliases(event.target.value)}
              />
            </label>
          )}
          <label className="field-label">
            Brand
            <input className="popup-field" value={brand} maxLength={80} placeholder="Any" onChange={(event) => setBrand(event.target.value)} />
          </label>
          <label className="field-label">
            Quantity
            <input className="popup-field" value={qty} maxLength={40} placeholder="2, 1 kilo…" onChange={(event) => setQty(event.target.value)} />
          </label>
          <label className="field-label">
            Note
            <input className="popup-field" value={note} maxLength={200} placeholder="Type, size…" onChange={(event) => setNote(event.target.value)} />
          </label>
          {rememberable && (
            <label className="remember">
              <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
              Use this every time I add “{name.trim() || "this"}”
            </label>
          )}
          {wrong && <p className="share-note bad" role="alert">{wrong}</p>}
          <div className="picker-actions">
            {onDelete ? <button type="button" className="text-danger" onClick={onDelete}>Delete</button> : <span />}
            <div className="picker-actions-right">
              <button type="button" className="menu-btn" onClick={close}>Cancel</button>
              <button type="submit" className="save-btn" disabled={!ready}>Save</button>
            </div>
          </div>
        </>
      )}
    </Popup>
  )
}
