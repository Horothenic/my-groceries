import { useEffect, useState } from "react"
import {
  claudeInstructions,
  createClaudeLink,
  integrationsAvailable,
  linkStatus,
  removeLink,
  type LinkStatus,
} from "./integrations"
import { listError } from "./useGroceries"

/** Alexa adds to the list, Claude reads it. Both work with the app closed. */
export function IntegrationSettings({ fileId }: { fileId: string | null }) {
  const [status, setStatus] = useState<LinkStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [key, setKey] = useState("")
  const [copied, setCopied] = useState(false)
  const [confirming, setConfirming] = useState<"alexa" | "claude" | null>(null)
  const available = fileId !== null && integrationsAvailable()

  useEffect(() => {
    if (!available || !fileId) return
    let current = true
    const check = () =>
      linkStatus(fileId).then(
        (next) => {
          if (!current) return
          setStatus(next)
          setError("")
        },
        (caught) => current && setError(listError(caught)),
      )
    void check()
    // Alexa is connected from its own app, so look again on the way back.
    window.addEventListener("focus", check)
    return () => {
      current = false
      window.removeEventListener("focus", check)
    }
  }, [available, fileId])

  async function run(work: (id: string) => Promise<void>) {
    if (!fileId) return
    setBusy(true)
    setError("")
    setConfirming(null)
    try {
      await work(fileId)
    } catch (caught) {
      setError(listError(caught))
    } finally {
      setBusy(false)
    }
  }

  const disconnect = (kind: "alexa" | "claude") => (
    <button
      type="button"
      className="text-danger"
      disabled={busy}
      onClick={() => {
        if (confirming !== kind) {
          setConfirming(kind)
          return
        }
        void run(async (id) => {
          setStatus(await removeLink(id, kind))
          if (kind === "claude") setKey("")
        })
      }}
    >
      {confirming === kind ? "Tap to confirm" : "Disconnect"}
    </button>
  )

  return (
    <>
      <p className="settings-label">Alexa and Claude</p>
      <div className="settings-card">
        <div className="share-card">
          {!available ? (
            <p className="share-text">Sign in with Google Drive to connect Alexa and Claude.</p>
          ) : (
            <>
              <div className="share-member">
                <span>
                  <span className="source-name">Alexa</span>
                  <span className="opt-sub">{status?.alexa ? "Connected · In development" : "In development"}</span>
                </span>
                {status?.alexa && disconnect("alexa")}
              </div>
              {status && !status.alexa && (
                <p className="share-text">
                  Adding items by voice only works on the developer’s own Echo devices for now. It isn’t in the Alexa store.
                </p>
              )}
              {status?.alexa && (
                <p className="share-text">
                  Say “Alexa, abre mi despensa”, then “agrega leche y pan”. Or all at once: “Alexa, dile a mi despensa que agregue leche”,
                  “Alexa, pregúntale a mi despensa qué falta”, “Alexa, dile a mi despensa que quite el pan”.
                </p>
              )}
              <div className="share-member">
                <span>
                  <span className="source-name">Claude</span>
                  <span className="opt-sub">{status?.claude ? "Connected" : "Read the list and mark items as bought."}</span>
                </span>
                {status?.claude ? (
                  disconnect("claude")
                ) : (
                  <button
                    type="button"
                    className="menu-btn"
                    disabled={busy || !status}
                    onClick={() =>
                      void run(async (id) => {
                        setKey((await createClaudeLink(id)).key)
                        setCopied(false)
                        setStatus((now) => now && { ...now, claude: true })
                      })
                    }
                  >
                    Connect
                  </button>
                )}
              </div>
              {key && (
                <div>
                  <p className="share-text">Give this to Claude. The key is shown only now, and anyone who has it can read the list and mark items as bought.</p>
                  <textarea
                    className="popup-field popup-note share-key"
                    readOnly
                    aria-label="Instructions for Claude"
                    value={claudeInstructions(key)}
                    onFocus={(event) => event.target.select()}
                  />
                  <div className="share-actions" style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className="menu-btn"
                      onClick={() =>
                        void navigator.clipboard.writeText(claudeInstructions(key)).then(
                          () => setCopied(true),
                          () => setError("Could not copy. Select the text and copy it."),
                        )
                      }
                    >
                      {copied ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
          <div aria-live="polite">{error && <p className="share-note bad">{error}</p>}</div>
        </div>
      </div>
    </>
  )
}
