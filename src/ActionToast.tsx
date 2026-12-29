import { useEffect, useState } from "react"

const NOTE_MS = 5000
const NOTE_EXIT_MS = 180

export type ActionNote = { id: number; label: string; detail: string; undo: () => void }

/** What just happened, with a few seconds to take it back. Give it `key={note.id}` so each action starts over. */
export function ActionToast({ note, onDone }: { note: ActionNote; onDone: (id: number) => void }) {
  const [leaving, setLeaving] = useState(false)

  useEffect(() => {
    const timer = window.setTimeout(() => (leaving ? onDone(note.id) : setLeaving(true)), leaving ? NOTE_EXIT_MS : NOTE_MS)
    return () => window.clearTimeout(timer)
  }, [leaving])

  return (
    <div className={leaving ? "action-note leaving" : "action-note"} role="status">
      <span className="action-note-copy">
        <strong>{note.label}</strong>
        <span>{note.detail}</span>
      </span>
      <button
        type="button"
        disabled={leaving}
        onClick={() => {
          note.undo()
          setLeaving(true)
        }}
      >
        Undo
      </button>
      <span className="action-note-meter" style={{ animationDuration: `${NOTE_MS}ms` }} aria-hidden="true" />
    </div>
  )
}
