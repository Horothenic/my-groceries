import { useEffect, useState, type FormEvent } from "react"
import { driveSignInCancelled } from "./drive"
import { inviteUrl, type Member } from "./listDrive"
import { listError, type GroceriesState } from "./useGroceries"

type Note = { text: string; bad?: boolean }

/** Invite people to the list, or join someone else's. */
export function ShareSettings({ list }: { list: GroceriesState }) {
  const [busy, setBusy] = useState("")
  const [note, setNote] = useState<Note | null>(null)
  const [members, setMembers] = useState<Member[]>([])
  const [email, setEmail] = useState("")
  /** The person waiting for a second tap. */
  const [confirming, setConfirming] = useState<string | null>(null)
  const { link } = list
  const owned = link?.owned === true

  useEffect(() => {
    if (!owned) return
    let current = true
    list.members().then(
      (found) => current && setMembers(found),
      () => undefined,
    )
    return () => {
      current = false
    }
  }, [owned, link?.id])

  async function run(name: string, work: () => Promise<Note | null>) {
    setBusy(name)
    setNote(null)
    setConfirming(null)
    try {
      setNote(await work())
    } catch (error) {
      if (!driveSignInCancelled(error)) setNote({ text: listError(error), bad: true })
    } finally {
      setBusy("")
    }
  }

  function invite(event: FormEvent) {
    event.preventDefault()
    const address = email.trim()
    if (!address) return
    void run("invite", async () => {
      await list.inviteMember(address)
      setEmail("")
      setMembers(await list.members())
      return { text: `Invite sent to ${address}.` }
    })
  }

  function copyLink() {
    if (!link) return
    const url = inviteUrl(link.id)
    void run("copy", async () => {
      try {
        await navigator.clipboard.writeText(url)
        return { text: "Link copied. It only works for people you invited." }
      } catch {
        return { text: url }
      }
    })
  }

  return (
    <>
      <p className="settings-label">Shared list</p>
      <div className="settings-card">
        <div className="share-card">
          {!link ? (
            <p className="share-text">
              {list.invite
                ? "You have an invite. Choose Google Drive above, then pick the shared file in Google’s window."
                : "Choose Google Drive above to share this list."}
            </p>
          ) : (
            <>
              {owned ? (
                <>
                  {members.map((member) => (
                    <div className="share-member" key={member.id}>
                      <span>
                        <span className="source-name">{member.name}</span>
                        <span className="opt-sub">
                          {member.role === "owner" ? "Owner" : member.name === member.email ? "Can edit" : `${member.email} · Can edit`}
                        </span>
                      </span>
                      {member.role !== "owner" && (
                        <button
                          type="button"
                          className="text-danger"
                          disabled={busy !== ""}
                          onClick={() => {
                            if (confirming !== member.id) {
                              setConfirming(member.id)
                              return
                            }
                            void run("remove", async () => {
                              await list.removeMember(member.id)
                              setMembers(await list.members())
                              return { text: `${member.name} no longer has access.` }
                            })
                          }}
                        >
                          {confirming === member.id ? "Tap to confirm" : "Remove"}
                        </button>
                      )}
                    </div>
                  ))}
                  <form className="share-form" onSubmit={invite}>
                    <input
                      className="popup-field"
                      type="email"
                      autoCapitalize="none"
                      autoComplete="off"
                      placeholder="Their Google email"
                      aria-label="Email to invite"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                    />
                    <button type="submit" className="menu-btn on" disabled={busy !== "" || !email.trim()}>
                      {busy === "invite" ? "Sending…" : "Invite"}
                    </button>
                  </form>
                </>
              ) : (
                <p className="share-text">Shared with you. Changes here reach everyone on the list.</p>
              )}
              {owned && (
                <div className="share-actions">
                  <button type="button" className="menu-btn" disabled={busy !== ""} onClick={copyLink}>
                    Copy invite link
                  </button>
                  <button
                    type="button"
                    className={list.invite ? "save-btn" : "menu-btn"}
                    disabled={busy !== ""}
                    onClick={() =>
                      void run("join", async () => ((await list.join()) ? { text: "You are in. This is the shared list now." } : null))
                    }
                  >
                    {busy === "join" ? "Opening…" : "Join another list"}
                  </button>
                </div>
              )}
            </>
          )}
          <div aria-live="polite">{note && <p className={note.bad ? "share-note bad" : "share-note"}>{note.text}</p>}</div>
        </div>
      </div>
    </>
  )
}
