import { useEffect, type FormEvent, type ReactNode } from "react"
import { usePopupExit } from "./popupExit"

/** Centered dialog. `children` gets the function that closes it with its exit animation. */
export function Popup({
  title,
  onClose,
  onSubmit,
  children,
}: {
  title: string
  onClose: () => void
  onSubmit?: () => void
  children: (close: () => void) => ReactNode
}) {
  const popup = usePopupExit(onClose)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.stopImmediatePropagation()
      popup.finish()
    }
    document.addEventListener("keydown", onKey, true)
    return () => document.removeEventListener("keydown", onKey, true)
  }, [popup.finish])

  return (
    <div className={popup.leaving ? "popup leaving" : "popup"} onMouseDown={popup.finish}>
      <form
        className={popup.leaving ? "picker-card leaving" : "picker-card"}
        role="dialog"
        aria-modal="true"
        aria-labelledby="popup-title"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event: FormEvent) => {
          event.preventDefault()
          onSubmit?.()
        }}
      >
        <h2 id="popup-title">{title}</h2>
        {children(popup.finish)}
      </form>
    </div>
  )
}
