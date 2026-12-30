# My Groceries

A shared shopping list kept in a file you own. Same crest family as My Git, My List, My Fitness and My Money; the mark is a cart inside the shield.

- Share it with your family through Google Drive.
- Add to it by voice with Alexa.
- Let Claude read it and take off what it bought.

The public site is [https://mygroceries.horothenic.com/](https://mygroceries.horothenic.com/).

## Run

```bash
npm install
npm run dev
```

Open [http://localhost:5176/](http://localhost:5176/). The list stays in this browser until you connect Drive.

```bash
cd worker && npm install && npm test
```

The tests cover the list rules and run the Worker in Cloudflare's local runtime with Google and Alexa faked.

## How it works

The list is one file, `my-groceries.json`, in the owner's Drive. Every item carries the time it last changed; the newest change wins and deletions are recorded, so several people, Alexa and Claude can edit at once (`src/groceries.ts`, used by both the app and the Worker).

The Worker in `worker/` keeps the long Google sign-in, like in My Money. It is also how Alexa and Claude reach the list with the app closed.

## Google and Cloudflare setup

1. Create a Google Cloud project of its own, as My List and My Fitness have. Sharing My Money's would show that name at sign-in, and the sign-in kept for Alexa and Claude would also reach My Money's files. Enable the **Google Drive API** and the **Google Picker API**, set up the consent screen with the `drive.file` scope, and create an OAuth client of type **Web application**:
   - Origins: `http://localhost:5176`, `http://127.0.0.1:5176`, `https://mygroceries.horothenic.com`
   - Redirect URI: `https://my-groceries-auth.horothenic.workers.dev/auth/callback`

   While the consent screen is in **Testing**, Google ends every sign-in after 7 days, and that also stops Alexa and Claude. Publish it (Production) before relying on them.
2. Create the KV namespace, put its id in `worker/wrangler.toml`, then deploy:

```bash
cd worker
npx wrangler login
npx wrangler kv namespace create SESSIONS
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler deploy
```

3. Copy `.env.example` to `.env.local` and set `VITE_GOOGLE_CLIENT_ID` and `VITE_AUTH_URL=https://my-groceries-auth.horothenic.workers.dev`. Add both as GitHub repository secrets for Pages. `VITE_GOOGLE_API_KEY` is only for when Google's picker asks for a developer key.

Pages only deploys the app. After changing anything in `worker/`, or `src/groceries.ts`, run `npx wrangler deploy` again.

## Sharing

1. Owner: Settings → Google Drive → invite by Google email.
2. Member: open the link, choose Google Drive, and pick the shared file when Google asks. With the `drive.file` scope a shared file stays invisible until it is picked once.

## Usuals

A usual says what a plain word means at home: "leche" can be 4 L, brand Lala, deslactosada. Set them in the Usuals tab, or tick "Use this every time" when editing an item. They live in the shared file, so they apply to everyone and to Alexa. A quantity you say or type wins over the usual one.

"Also called" holds other names for the same product, so "lechita" and "milk" also add Leche. Tapping a usual puts it on the list.

## Alexa

Amazon closed its own shopping list to other apps on July 1, 2024 ([notice](https://developer.amazon.com/en-US/docs/alexa/ask-overviews/deprecated-features.html)), so "Alexa, agrega leche a la lista" cannot reach this app. This is a skill instead: "Alexa, dile a mi despensa que agregue leche".

The app is called My Groceries everywhere. Only Alexa in Spanish calls it "Mi Despensa", which is easier to say; in English the skill is "my groceries".

Say its name every time. With "mis compras", and with Alexa+ (early access) on, the Echo looked for one of Amazon's own lists instead of opening the skill.

**It stays in development.** It works on every Echo of the Amazon account that created it, with no review and no need to publish. Each Alexa account links its own list by signing in with Google (`worker/src/alexaLink.ts`), so publishing it later needs no rework.

1. Sign in to the [Alexa developer console](https://developer.amazon.com/alexa/console/ask) with the Amazon account your Echo uses.
2. Create a skill: type **Custom**, hosting **Provision your own**. Its language must match the Echo's.
3. Build → Interaction Model → JSON Editor: paste `alexa/es-MX.json`, `alexa/es-US.json` or `alexa/en-US.json`.
4. Build → Endpoint → HTTPS: `https://my-groceries-auth.horothenic.workers.dev/alexa`, with the option for a sub-domain that has a **wildcard certificate**.
5. Create the account linking secret. This stores it in the Worker and leaves it in the clipboard (macOS):

```bash
cd worker && openssl rand -hex 32 | tr -d '\n' | tee >(pbcopy) | npx wrangler secret put ALEXA_CLIENT_SECRET
```

6. Build → Account Linking: turn it on, **Auth Code Grant**, and fill in:
   - Web Authorization URI: `https://my-groceries-auth.horothenic.workers.dev/alexa/authorize`
   - Access Token URI: `https://my-groceries-auth.horothenic.workers.dev/alexa/token`
   - Client ID: `alexa`
   - Secret: paste it from the clipboard
   - Scope: `list`
7. Save and build the model, and build it again after any change to the name or the phrases. In the Test tab, set testing to **Development**.
8. Put the skill id (`amzn1.ask.skill.…`) in `ALEXA_SKILL_ID` in `worker/wrangler.toml` and deploy the Worker.
9. Distribution → Skill Preview: fill it in from `alexa/ficha.md`, so the Alexa app shows what to say.
10. In the Alexa app: More → Skills & Games → Your Skills → Dev → enable it, and sign in with Google.

Then:

- "Alexa, dile a mi despensa que agregue dos leches y pan"
- "Alexa, pregúntale a mi despensa qué falta"
- "Alexa, dile a mi despensa que quite el pan"

## Claude

Settings → Claude → Connect shows a key and the instructions to paste into Claude. The key only reaches this list and can be ended from the same place.

| Request | What it does |
|---|---|
| `GET /v1/list` | What is left to buy: `id`, `name`, `brand`, `qty`, `note` |
| `POST /v1/bought` `{"ids": []}` | Takes bought items off the list |

Both need `Authorization: Bearer <key>`.
