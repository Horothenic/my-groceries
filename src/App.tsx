import { useEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from "react"
import { ActionToast, type ActionNote } from "./ActionToast"
import type { Item } from "./groceries"
import { EditIcon, PeopleIcon, PlusIcon, RefreshIcon, SettingsIcon } from "./Icons"
import { ItemDialog } from "./ItemDialog"
import { Logo } from "./Logo"
import { Popup } from "./Popup"
import { Settings } from "./Settings"
import { rememberTheme, storedTheme, type ThemeName } from "./theme"
import { UsualsPane } from "./UsualsPane"
import { useGroceries } from "./useGroceries"

type Pane = "list" | "usuals"

const PANE_KEY = "my-groceries-pane"

export function App() {
  const list = useGroceries()
  const [theme, setTheme] = useState<ThemeName>(storedTheme)
  const [settingsOpen, setSettingsOpen] = useState(list.invite !== null)
  const [pane, setPane] = useState<Pane>(storedPane)
  const [draft, setDraft] = useState("")
  const [editing, setEditing] = useState<Item | null>(null)
  const [note, setNote] = useState<ActionNote | null>(null)
  const noteSeq = useRef(0)
  const { items } = list

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#f6f8fa" : "#24292F")
    rememberTheme(theme)
  }, [theme])

  function choosePane(next: Pane) {
    setPane(next)
    try {
      localStorage.setItem(PANE_KEY, next)
    } catch {
      /* Storage can be blocked in a private window. */
    }
  }

  function add(event: FormEvent) {
    event.preventDefault()
    if (!draft.trim()) return
    list.add(draft)
    setDraft("")
  }

  function takeOff(item: Item, label: "Bought" | "Deleted") {
    list.remove(item.id)
    noteSeq.current += 1
    setNote({ id: noteSeq.current, label, detail: item.name, undo: () => list.restore(item) })
  }

  return (
    <div className="app">
      <header className="toolbar">
        <Logo />
        <span className="name">My Groceries</span>
        <div className="toolbar-actions">
          <button
            type="button"
            className={list.refreshing ? "menu-btn icon-btn busy" : "menu-btn icon-btn"}
            aria-label="Refresh"
            disabled={list.refreshing}
            onClick={() => void list.refresh()}
          >
            <RefreshIcon />
          </button>
          <button type="button" className="menu-btn icon-btn" aria-label="Settings" onClick={() => setSettingsOpen(true)}>
            <SettingsIcon />
          </button>
        </div>
      </header>

      <div className="segment" role="tablist" aria-label="Sections">
        {(["list", "usuals"] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={pane === id}
            className={pane === id ? "seg on" : "seg"}
            onClick={() => choosePane(id)}
          >
            {id === "list" ? "List" : "Usuals"}
          </button>
        ))}
      </div>

      <main className="list-scroll">
        {/* Both stay on the page: in landscape the styles show them side by side. */}
        <div className={pane === "list" ? "list" : "list off"}>
          <div className="pane-head">
            <h1>To buy</h1>
          </div>
          <p className="list-sub">
            {items.length === 1 ? "1 item" : `${items.length} items`}
            {list.link && !list.link.owned && <PeopleIcon />}
          </p>
          <form className="add-form" onSubmit={add}>
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="Milk, 2 avocados…"
              aria-label="Add items"
              autoComplete="off"
              enterKeyHint="done"
            />
            <button type="submit" className="save-btn" aria-label="Add" disabled={!draft.trim()}>
              <PlusIcon />
            </button>
          </form>

          {items.length > 0 ? (
            <ul className="entry-rows">
              {items.map((item) => (
                <li key={item.id}>
                  <ItemRow
                    item={item}
                    onBought={() => takeOff(item, "Bought")}
                    onEdit={() => setEditing(item)}
                    onDelete={() => takeOff(item, "Deleted")}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty">
              <p>Nothing to buy.</p>
            </div>
          )}
        </div>
        <UsualsPane list={list} active={pane === "usuals"} />
      </main>

      {note && !settingsOpen && (
        <ActionToast key={note.id} note={note} onDone={(id) => setNote((now) => (now?.id === id ? null : now))} />
      )}

      {list.banner && !settingsOpen && (
        <div className={`drive-banner ${list.banner.kind}`} role="status">
          <p>{list.banner.message}</p>
          <div className="drive-banner-actions">
            {list.banner.kind === "signin" ? (
              <button type="button" className="save-btn" onClick={() => void list.connect()}>Sign in</button>
            ) : (
              <button type="button" className="menu-btn" onClick={() => void list.refresh()}>Try again</button>
            )}
          </div>
        </div>
      )}

      {settingsOpen && <Settings list={list} theme={theme} onTheme={setTheme} onClose={() => setSettingsOpen(false)} />}

      {editing && (
        <ItemDialog
          title="Edit item"
          item={editing}
          rememberable
          onClose={() => setEditing(null)}
          onSave={(details, remember) => {
            list.update(editing.id, details)
            if (remember) list.setUsual(details)
            setEditing(null)
          }}
          onDelete={() => {
            takeOff(editing, "Deleted")
            setEditing(null)
          }}
        />
      )}

      {list.choice && (
        <Popup title="Connect Google Drive" onClose={list.cancelConnect}>
          {(close) => (
            <>
              <p className="delete-detail">
                This browser already has items. Add them to the Drive list, or start fresh with only what Drive has.
              </p>
              <div className="drive-connect-actions">
                <button type="button" className="menu-btn" onClick={close}>Cancel</button>
                <button type="button" className="menu-btn" onClick={() => list.choice && void list.finishConnect(list.choice.token, false)}>
                  Start fresh
                </button>
                <button type="button" className="save-btn" autoFocus onClick={() => list.choice && void list.finishConnect(list.choice.token, true)}>
                  Use this browser
                </button>
              </div>
            </>
          )}
        </Popup>
      )}
    </div>
  )
}

function storedPane(): Pane {
  try {
    return localStorage.getItem(PANE_KEY) === "usuals" ? "usuals" : "list"
  } catch {
    return "list"
  }
}

/** Tap to mark as bought, swipe left to delete. */
function ItemRow({ item, onBought, onEdit, onDelete }: { item: Item; onBought: () => void; onEdit: () => void; onDelete: () => void }) {
  const [offset, setOffset] = useState(0)
  const [dragging, setDragging] = useState(false)
  const start = useRef<{ x: number; offset: number } | null>(null)
  const dragged = useRef(false)
  const opened = offset <= -72
  const detail = [item.brand, item.note, item.by].filter(Boolean).join(" · ")

  function move(event: ReactPointerEvent<HTMLDivElement>) {
    if (!start.current) return
    const delta = event.clientX - start.current.x
    if (!dragged.current) {
      if (Math.abs(delta) < 8) return
      dragged.current = true
      setDragging(true)
      // Only now: capturing on the first touch would take the click away from the buttons inside.
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    setOffset(Math.min(0, Math.max(-88, start.current.offset + delta)))
  }

  function end() {
    start.current = null
    if (!dragged.current) return
    setDragging(false)
    setOffset((current) => (current <= -48 ? -72 : 0))
  }

  return (
    <div className="entry-swipe">
      <button type="button" className={offset === 0 ? "entry-swipe-delete idle" : "entry-swipe-delete"} tabIndex={opened ? 0 : -1} aria-hidden={!opened} onClick={onDelete}>
        Delete
      </button>
      <div
        className={`entry-row static item-row${dragging ? " dragging" : ""}`}
        style={{ transform: `translateX(${offset}px)` }}
        onPointerDown={(event) => {
          dragged.current = false
          start.current = { x: event.clientX, offset }
        }}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onPointerLeave={() => {
          if (!dragged.current) start.current = null
        }}
        onClickCapture={(event) => {
          // The click that ends a swipe, or the tap that closes an open row, is not a check.
          if (!dragged.current && !opened) return
          event.stopPropagation()
          if (!dragged.current) setOffset(0)
          dragged.current = false
        }}
      >
        <button type="button" className="item-check" aria-label={`Mark ${item.name} as bought`} onClick={onBought}>
          <span className="item-box" />
          <span className="entry-copy">
            <strong>{item.name}</strong>
            {detail && <span className="entry-note">{detail}</span>}
          </span>
          {item.qty && <span className="item-qty">{item.qty}</span>}
        </button>
        <button type="button" className="item-edit" aria-label={`Edit ${item.name}`} onClick={onEdit}>
          <EditIcon />
        </button>
      </div>
    </div>
  )
}
