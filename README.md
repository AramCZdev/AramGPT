# AramGPT

A free, ChatGPT-style web chat for [AramGPT](discord.html), powered by the [Groq API](https://groq.com/). The Groq key lives in a `.env` file on the server, so it is never sent to the browser.

## Features

- Multiple chats with search, rename and delete, saved in your browser
- Streaming replies through a tiny Python proxy — no browser-side API key
- Model picker in the composer: **Automatic**, **gpt-oss-120b**, **gpt-oss-20b**, **qwen3.8-27b**
- The AramGPT Discord system prompt, applied server-side, with the Arch + Cinnamon tweak
- Black background with a red theme, responsive on mobile
- Copy any message, or edit one of your messages to regenerate the reply from that point
- Markdown replies with fenced code blocks, language labels, and copy buttons — including code that is still streaming
- First-visit privacy policy gate, plus **/aiprivacypolicy** and a **Privacy policy** button in Settings
- Chat commands: type **/** for the command list; **/clearmemory** clears only the current chat, **/aiprivacypolicy** opens the policy
- Empty sends reply with the Discord bot's **"Give me something to answer!"** line, without calling Groq
- Settings for default model, Enter-to-send, streaming replies, export/clear chats
- No sign-in, no sign-up, no premium tier

## Run locally

Python 3.8+ is all you need — no packages to install.

```bash
cp .env.example .env
# edit .env and put your real Groq key in GROQ_API_KEY
python3 server.py
```

Then open <http://127.0.0.1:8000>. Optional environment variables: `HOST` and `PORT`.

On the first visit you must accept the privacy policy before the chat opens. Acceptance is saved in your browser; you can re-read the policy any time from **Settings → Privacy policy**.

## Settings

The gear in the sidebar opens settings saved only in your browser:

- **Default model** — also updates the model shown in the composer
- **Send with Enter** — turn off to use Enter for a new line and Ctrl/⌘ + Enter to send
- **Stream replies** — show words as they arrive, or wait for the full answer
- **AramGPT-Discord text link** — plain link at the bottom to the bot's website (`discord.html`)
- **Privacy policy** — re-open the first-visit policy
- **Export chats** — download all chats as JSON
- **Clear all chats** — delete every chat saved in this browser

The website policy follows the same structure as the AramGPT Discord bot's policy, adapted for browser localStorage and the Python proxy. The Discord bot has its own landing page at `discord.html`, linked from a plain text line at the bottom of Settings.

## Commands

Type these in the chat:

| Command | What it does |
| --- | --- |
| `/clearmemory` | Deletes all messages in the current chat only; the chat title and other chats stay |
| `/aiprivacypolicy` | Opens the privacy policy popup |

## Models

| Menu label | Groq model ID |
| --- | --- |
| Automatic | `openai/gpt-oss-120b` (falls back to `openai/gpt-oss-20b` on a 403 or 429) |
| gpt-oss-120b | `openai/gpt-oss-120b` |
| gpt-oss-20b | `openai/gpt-oss-20b` |
| qwen3.8-27b | `qwen/qwen3.8-27b` |

The selected model is remembered in the browser.

## Deploying

This needs a server, so plain GitHub Pages will not work anymore. Deploy the folder to any host that runs Python (Render, Railway, Fly.io, a VPS, etc.), set `GROQ_API_KEY` as an environment variable there, and expose `PORT`. The server serves the static files and `/api/chat` from one process.

## Security notes

- `.env` is in `.gitignore` and the server returns 404 for it, `server.py`, and `.git/...`.
- The system prompt is added on the server, so clients cannot strip or edit it.
- Chat history still lives in the visitor's own `localStorage`; there is no account or database.

## Files

- `server.py` — static server + streaming Groq proxy (reads `.env`)
- `system-prompt.txt` — copy of the Discord bot's system prompt with the Cinnamon tweak
- `index.html`, `styles.css`, `app.js` — the chat UI
- `discord.html`, `discord.css` — the AramGPT-Discord landing page (blue theme with red AramGPT accents), including the Public Servers section
- `.env.example`, `.gitignore`, `favicon.ico` (new AramGPT icon, used in the tab and throughout the UI)

Made by [AramCZ](https://github.com/The-AramGPT-Foundation).

