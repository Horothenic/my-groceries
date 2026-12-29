import { CloseIcon } from "./Icons"
import { IntegrationSettings } from "./IntegrationSettings"
import { ShareSettings } from "./ShareSettings"
import type { ThemeName } from "./theme"
import type { GroceriesState } from "./useGroceries"

export function Settings({
  list,
  theme,
  onTheme,
  onClose,
}: {
  list: GroceriesState
  theme: ThemeName
  onTheme: (theme: ThemeName) => void
  onClose: () => void
}) {
  const { source, link } = list
  return (
    <div className="settings">
      <header className="toolbar">
        <strong className="settings-title">Settings</strong>
        <button type="button" className="settings-close" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </header>
      <div className="settings-body">
        <p className="settings-label">Source</p>
        <div className="settings-card">
          <button
            type="button"
            className={source === "browser" ? "source-choice on" : "source-choice"}
            aria-pressed={source === "browser"}
            onClick={() => source !== "browser" && list.useBrowser()}
          >
            <span className="radio"><i /></span>
            <span>
              <span className="source-name">This browser</span>
              <span className="opt-sub">Stays on this device only.</span>
            </span>
          </button>
          <button
            type="button"
            className={source === "drive" ? "source-choice on" : "source-choice"}
            aria-pressed={source === "drive"}
            disabled={list.connecting}
            onClick={() => source !== "drive" && void list.connect()}
          >
            <span className="radio"><i /></span>
            <span>
              <span className="source-name">Google Drive</span>
              <span className="opt-sub">
                {list.connecting ? "Signing in…" : link ? (link.owned ? link.name : `${link.name} · Shared with you`) : "One file in your Drive."}
              </span>
            </span>
          </button>
          {source === "drive" && (
            <div className="source-options">
              <button type="button" className="settings-action" onClick={list.signOut}>Sign out</button>
            </div>
          )}
        </div>
        {(list.note || list.banner) && <p className="storage-note">{list.note || list.banner?.message}</p>}

        <ShareSettings list={list} />
        <IntegrationSettings fileId={link?.id ?? null} />

        <p className="settings-label">Theme</p>
        <div className="settings-choices">
          {(["dark", "light"] as const).map((name) => (
            <button key={name} type="button" className={theme === name ? "tag-pick on" : "tag-pick"} onClick={() => onTheme(name)}>
              {name[0].toUpperCase() + name.slice(1)}
            </button>
          ))}
        </div>

        <p className="settings-label">Legal</p>
        <p className="settings-legal">
          <a href="/privacy/" target="_blank" rel="noreferrer">Privacy Policy</a>
          <span aria-hidden="true"> · </span>
          <a href="/terms/" target="_blank" rel="noreferrer">Terms of Service</a>
        </p>
      </div>
    </div>
  )
}
