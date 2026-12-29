import { useEffect, useState } from "react"
import {
  claudeInstructions,
  createClaudeLink,
  integrationsAvailable,
  linkStatus,
  removeLink,
  startAlexaLink,
  type LinkStatus,
} from "./integrations"
import { listError } from "./useGroceries"

/** Alexa adds to the list, Claude reads it. Both work with the app closed. */
export function IntegrationSettings({ fileId }: { fileId: string | null }) {
  const [status, setStatus] = useState<LinkStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [code, setCode] = useState("")
  const [key, setKey] = useState("")
  const [copied, setCopied] = useState(false)
  const [confirming, setConfirming] = useState<keyof LinkStatus | null>(null)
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
          if (next.alexa) setCode("")
        },
        (caught) => current && setError(listError(caught)),
      )
    void check()
    // While a code is on screen, notice when Alexa accepts it.
    const timer = code ? window.setInterval(check, 5000) : 0
    return () => {
      current = false
      window.clearInterval(timer)
    }
  }, [available, fileId, code])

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

  const disconnect = (kind: keyof LinkStatus) => (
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
                  <span className="opt-sub">{status?.alexa ? "Connected" : "Add items by voice."}</span>
                </span>
                {status?.alexa ? (
                  disconnect("alexa")
                ) : (
                  <button
                    type="button"
                    className="menu-btn"
                    disabled={busy || !status}
                    onClick={() => void run(async (id) => setCode((await startAlexaLink(id)).code))}
                  >
                    {code ? "New code" : "Connect"}
                  </button>
                )}
              </div>
              {code && (
                <div>
                  <p className="code-big">{code}</p>
                  <p className="share-text">
                    Say “Alexa, abre mis compras”, then “el código es” and these six digits. In English: “Alexa, open my groceries”, then “the
                    code is”. It works for 10 minutes.
                  </p>
                </div>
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
