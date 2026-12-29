import { useEffect, useRef, useState } from "react"
import {
  claimDriveSessionFromUrl,
  clearDriveToken,
  driveConfigured,
  driveErrorMessage,
  driveNeedsSignIn,
  driveSignInCancelled,
  driveTokenForSave,
  ensureDriveToken,
  hasDriveSession,
  requestDriveToken,
} from "./drive"
import {
  addItems,
  emptyGroceries,
  mergeGroceries,
  parseGroceries,
  parseTyped,
  removeItems,
  removeUsual,
  restoreItem,
  sameGroceries,
  serializeGroceries,
  setUsual,
  updateItems,
  type Groceries,
  type Item,
  type UsualDetails,
} from "./groceries"
import {
  createListFile,
  fetchMyName,
  findListFile,
  getListFile,
  inviteMember,
  listMembers,
  pickListFile,
  readList,
  removeMember,
  writeList,
  type ListLink,
  type Member,
} from "./listDrive"

export type SourceId = "browser" | "drive"
export type Banner = { kind: "signin" | "error"; message: string }

const DOC_KEY = "my-groceries-doc"
const SOURCE_KEY = "my-groceries-source"
const LINK_KEY = "my-groceries-file"
const ME_KEY = "my-groceries-me"
const DIRTY_KEY = "my-groceries-dirty"
const INVITE_KEY = "my-groceries-invite"
const SAVE_DELAY_MS = 700
const REFRESH_EVERY_MS = 15_000

export type GroceriesState = ReturnType<typeof useGroceries>

/** One list. It lives in this browser, and in one Drive file once Drive is the source. */
export function useGroceries() {
  const [doc, setDoc] = useState<Groceries>(() => parseGroceries(read(DOC_KEY) ?? "") ?? emptyGroceries())
  const [source, setSource] = useState<SourceId>(() => (read(SOURCE_KEY) === "drive" ? "drive" : "browser"))
  const [link, setLink] = useState<ListLink | null>(() => readJson<ListLink>(LINK_KEY))
  const [invite, setInvite] = useState<string | null>(takeInvite)
  const [banner, setBanner] = useState<Banner | null>(null)
  const [note, setNote] = useState("")
  const [refreshing, setRefreshing] = useState(false)
  const [connecting, setConnecting] = useState(false)
  /** Signed in, waiting for the choice between the browser's items and a clean start. */
  const [choice, setChoice] = useState<{ token: string } | null>(null)
  const docRef = useRef(doc)
  const linkRef = useRef(link)
  const sourceRef = useRef(source)
  const edits = useRef(0)
  const running = useRef<Promise<boolean> | null>(null)
  const saveTimer = useRef(0)
  const connectGen = useRef(0)

  function keepDoc(next: Groceries) {
    docRef.current = next
    setDoc(next)
    write(DOC_KEY, serializeGroceries(next))
  }

  function keepSource(next: SourceId) {
    sourceRef.current = next
    setSource(next)
    write(SOURCE_KEY, next)
  }

  function keepLink(next: ListLink | null) {
    linkRef.current = next
    setLink(next)
    write(LINK_KEY, next && JSON.stringify(next))
  }

  function edit(next: Groceries) {
    if (next === docRef.current) return
    keepDoc(next)
    edits.current += 1
    if (sourceRef.current !== "drive") return
    write(DIRTY_KEY, "1")
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => void saveNow(), SAVE_DELAY_MS)
  }

  /** A sync already in flight may have read the list before the last edit, so follow it with another. */
  async function saveNow(): Promise<boolean> {
    if (running.current) await running.current
    return sync(true)
  }

  function sync(loud = false): Promise<boolean> {
    if (running.current) return running.current
    const run = syncOnce(loud).finally(() => {
      running.current = null
    })
    running.current = run
    return run
  }

  async function syncOnce(loud: boolean): Promise<boolean> {
    const id = linkRef.current?.id
    if (sourceRef.current !== "drive" || !id) return false
    const current = () => sourceRef.current === "drive" && linkRef.current?.id === id
    try {
      const token = await ensureDriveToken(true)
      if (!token) throw new Error(hasDriveSession() ? "network" : "auth")
      // A file in the trash still downloads, so ask for it explicitly now and then.
      if (loud) await getListFile(token, id)
      const remote = await readList(token, id)
      if (!current()) return true
      const seen = edits.current
      const merged = mergeGroceries(docRef.current, remote)
      if (!sameGroceries(merged, docRef.current)) keepDoc(merged)
      if (!sameGroceries(merged, remote)) await writeList(token, id, merged)
      if (!current()) return true
      if (edits.current === seen) write(DIRTY_KEY, null)
      setBanner(null)
      return true
    } catch (error) {
      if (!current()) return false
      const reason = error instanceof Error ? error.message : ""
      if (driveNeedsSignIn(error)) {
        if (!hasDriveSession()) setBanner({ kind: "signin", message: "Sign in to Google Drive to update this list." })
      } else if (loud || reason === "missing" || reason === "invalid") {
        // Losing the file always matters; a network blip during a background refresh does not.
        setBanner({ kind: "error", message: listError(error) })
      }
      return false
    }
  }
  const syncRef = useRef(sync)
  syncRef.current = sync

  useEffect(() => {
    void claimDriveSessionFromUrl().then(() => syncRef.current())
    return () => window.clearTimeout(saveTimer.current)
  }, [])

  useEffect(() => {
    if (source !== "drive") return
    const wake = () => {
      if (document.visibilityState === "visible") void syncRef.current()
    }
    const timer = window.setInterval(wake, REFRESH_EVERY_MS)
    const events: Array<[EventTarget, string]> = [
      [document, "visibilitychange"],
      [window, "pageshow"],
      [window, "focus"],
      [window, "online"],
    ]
    for (const [target, name] of events) target.addEventListener(name, wake)
    return () => {
      window.clearInterval(timer)
      for (const [target, name] of events) target.removeEventListener(name, wake)
    }
  }, [source])

  async function refresh() {
    if (refreshing) return
    setRefreshing(true)
    // Long enough that the tap feels acknowledged.
    const pause = new Promise((resolve) => window.setTimeout(resolve, 480))
    if (sourceRef.current === "drive") await saveNow()
    await pause
    setRefreshing(false)
  }

  async function withToken<T>(work: (token: string) => Promise<T>): Promise<T> {
    const token = await driveTokenForSave()
    if (!token) throw new Error("auth")
    return work(token)
  }

  async function connect() {
    if (!driveConfigured()) {
      setNote("Google Drive is not configured for this build.")
      return
    }
    const gen = ++connectGen.current
    setConnecting(true)
    setNote("")
    try {
      const token = await requestDriveToken("select_account")
      if (connectGen.current !== gen) return
      if (sourceRef.current === "drive" && linkRef.current) {
        // Signing back in to a list that is already linked.
        setBanner(null)
        await saveNow()
      } else if (docRef.current.items.length + docRef.current.usuals.length > 0) {
        setChoice({ token })
        return
      } else {
        await openList(token, true)
      }
    } catch (error) {
      if (!driveSignInCancelled(error)) setNote(driveErrorMessage(error, "Could not connect Google Drive."))
    }
    if (connectGen.current === gen) setConnecting(false)
  }

  async function finishConnect(token: string, useBrowser: boolean) {
    setChoice(null)
    try {
      await openList(token, useBrowser)
    } catch (error) {
      setNote(listError(error))
    }
    setConnecting(false)
  }

  function cancelConnect() {
    connectGen.current += 1
    setChoice(null)
    setConnecting(false)
  }

  /** With an invite waiting it opens that list; otherwise this account's list, or a new one. */
  async function openList(token: string, keepItems: boolean): Promise<boolean> {
    const next = invite ? await openInvited(token) : ((await findListFile(token)) ?? (await createListFile(token)))
    if (!next) return false
    const name = await fetchMyName(token).catch(() => "")
    write(ME_KEY, name)
    if (!keepItems) keepDoc(emptyGroceries())
    adopt(next)
    await saveNow()
    return true
  }

  /** Null when the user closes Google's picker. */
  async function openInvited(token: string): Promise<ListLink | null> {
    const known = await findListFile(token)
    if (known && !known.owned && (!invite || known.id === invite)) return known
    const id = await pickListFile(token, invite)
    if (!id) return null
    await readList(token, id)
    return getListFile(token, id)
  }

  function adopt(next: ListLink) {
    keepLink(next)
    keepSource("drive")
    write(INVITE_KEY, null)
    setInvite(null)
    setBanner(null)
    setNote("")
  }

  /** Moves from this account's own list to one shared with it. The own file stays in Drive. */
  async function join(): Promise<boolean> {
    if (!(await flush())) throw new Error("unsaved")
    return withToken(async (token) => {
      const next = await openInvited(token)
      if (!next) return false
      if (next.id !== linkRef.current?.id) keepDoc(emptyGroceries())
      adopt(next)
      await saveNow()
      return true
    })
  }

  /** Saves pending changes first. False means some are still only on this device. */
  async function flush(): Promise<boolean> {
    if (sourceRef.current !== "drive" || !read(DIRTY_KEY)) return true
    window.clearTimeout(saveTimer.current)
    await saveNow()
    return !read(DIRTY_KEY)
  }

  /** The items stay in this browser either way, so nothing is lost by leaving Drive. */
  function useBrowser() {
    connectGen.current += 1
    window.clearTimeout(saveTimer.current)
    keepSource("browser")
    keepLink(null)
    write(DIRTY_KEY, null)
    setBanner(null)
    setNote("")
  }

  return {
    items: doc.items,
    usuals: doc.usuals,
    source,
    link: source === "drive" ? link : null,
    // The owner opening their own link has nothing to accept.
    invite: invite === link?.id ? null : invite,
    banner,
    note,
    refreshing,
    connecting,
    choice,
    /** Adds a usual as it is, without reading its name as typed text. */
    addUsual: (name: string) =>
      edit(addItems(docRef.current, [{ name, qty: "" }], sourceRef.current === "drive" ? (read(ME_KEY) ?? "") : "")),
    add: (text: string) =>
      edit(addItems(docRef.current, parseTyped(text), sourceRef.current === "drive" ? (read(ME_KEY) ?? "") : "")),
    update: (id: string, change: Partial<Pick<Item, "name" | "brand" | "qty" | "note">>) =>
      edit(updateItems(docRef.current, [id], change)),
    remove: (id: string) => edit(removeItems(docRef.current, [id])),
    restore: (item: Item) => edit(restoreItem(docRef.current, item)),
    setUsual: (details: UsualDetails) => edit(setUsual(docRef.current, details)),
    removeUsual: (id: string) => edit(removeUsual(docRef.current, id)),
    refresh,
    connect,
    finishConnect,
    cancelConnect,
    join,
    useBrowser,
    signOut: () => {
      useBrowser()
      clearDriveToken()
      write(ME_KEY, null)
    },
    members: (): Promise<Member[]> =>
      withToken((token) => (linkRef.current ? listMembers(token, linkRef.current.id) : Promise.resolve([]))),
    inviteMember: (email: string) =>
      withToken(async (token) => {
        if (linkRef.current) await inviteMember(token, linkRef.current.id, email)
      }),
    removeMember: (permissionId: string) =>
      withToken(async (token) => {
        if (linkRef.current) await removeMember(token, linkRef.current.id, permissionId)
      }),
  }
}

export function listError(error: unknown): string {
  const reason = error instanceof Error ? error.message : ""
  if (reason === "missing") return "The list file is gone, or this account can no longer open it."
  if (reason === "forbidden") return "Google Drive blocked this request."
  if (reason === "rejected") return "Google did not accept that. Check the email address."
  if (reason === "unsaved") return "Some changes are not in Drive yet. Try again when you are online."
  return driveErrorMessage(error, "Could not sync the list.")
}

function takeInvite(): string | null {
  const url = new URL(window.location.href)
  const id = url.searchParams.get("list")
  if (id !== null) {
    url.searchParams.delete("list")
    window.history.replaceState({}, "", url.toString())
    if (/^[\w-]{10,200}$/.test(id)) write(INVITE_KEY, id)
  }
  return read(INVITE_KEY)
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function readJson<T>(key: string): T | null {
  try {
    return JSON.parse(read(key) ?? "null") as T | null
  } catch {
    return null
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    /* Storage can be blocked in a private window. */
  }
}
