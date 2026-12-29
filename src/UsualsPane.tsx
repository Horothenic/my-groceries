import { useState } from "react"
import { findUsual, itemKey, type Usual } from "./groceries"
import { CheckIcon, EditIcon, PlusIcon } from "./Icons"
import { ItemDialog, type ItemDetails } from "./ItemDialog"
import type { GroceriesState } from "./useGroceries"

const BLANK: ItemDetails = { name: "", brand: "", qty: "", note: "", aliases: [] }

/** What a plain "milk" means at home, and every other way to say it. Tap one to put it on the list. */
export function UsualsPane({ list, active }: { list: GroceriesState; active: boolean }) {
  const [editing, setEditing] = useState<Usual | "new" | null>(null)
  const current = editing === "new" ? null : editing
  const usuals = [...list.usuals].sort((a, b) => a.name.localeCompare(b.name))
  const onList = new Set(list.items.map((item) => findUsual(list.usuals, item.name)?.id))

  /** A name can only mean one product. */
  function problem(details: ItemDetails): string {
    const others = list.usuals.filter((usual) => usual.id !== current?.id)
    for (const name of [details.name, ...(details.aliases ?? [])]) {
      const taken = others.find((usual) => [usual.name, ...usual.aliases].some((known) => itemKey(known) === itemKey(name)))
      if (taken && name) return `“${name}” already means ${taken.name}.`
    }
    return ""
  }

  return (
    <>
      <div className={active ? "list" : "list off"}>
        <div className="pane-head">
          <h1>Usuals</h1>
          <button type="button" className="menu-btn" onClick={() => setEditing("new")}>Add usual</button>
        </div>
        <p className="list-sub">Tap one to put it on the list.</p>

        {usuals.length > 0 ? (
          <ul className="entry-rows">
            {usuals.map((usual) => {
              const added = onList.has(usual.id)
              const detail = [usual.brand, usual.qty, usual.note].filter(Boolean).join(" · ")
              return (
                <li key={usual.id}>
                  <div className="usual-row">
                    <button type="button" className="item-check" disabled={added} onClick={() => list.addUsual(usual.name)}>
                      <span className="entry-copy">
                        <strong>{usual.name}</strong>
                        {detail && <span className="entry-note">{detail}</span>}
                        {usual.aliases.length > 0 && <span className="entry-note">Also called {usual.aliases.join(", ")}</span>}
                      </span>
                      <span className={added ? "usual-add on" : "usual-add"}>
                        {added ? <><CheckIcon />&nbsp;On the list</> : <PlusIcon />}
                      </span>
                    </button>
                    <button type="button" className="item-edit" aria-label={`Edit ${usual.name}`} onClick={() => setEditing(usual)}>
                      <EditIcon />
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        ) : (
          <div className="empty">
            <p>Save what you always buy, with its quantity and brand.</p>
          </div>
        )}
      </div>

      {editing && (
        <ItemDialog
          title={current ? "Edit usual" : "Add usual"}
          item={current ?? BLANK}
          problem={problem}
          onClose={() => setEditing(null)}
          onSave={(details) => {
            if (current && itemKey(current.name) !== itemKey(details.name)) list.removeUsual(current.id)
            list.setUsual(details)
            setEditing(null)
          }}
          onDelete={
            current
              ? () => {
                  list.removeUsual(current.id)
                  setEditing(null)
                }
              : undefined
          }
        />
      )}
    </>
  )
}
