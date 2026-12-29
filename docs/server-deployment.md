# Server deployment

One trusted user behind a [login](#login), one Node process bound to `127.0.0.1`, nginx in front for TLS. Files: [`deploy/learnharness.service`](../deploy/learnharness.service), [`deploy/nginx.conf.example`](../deploy/nginx.conf.example).

## Install

Requires Linux, Node.js 26 (the version CI uses) and nginx; for web search, a SearXNG instance (or a Tavily, Brave, Exa, Firecrawl, Ollama or DeepSeek Search API key). Build on the server itself (or the same OS/CPU): the standalone output contains native binaries.

1. Create the service user and folders:
   ```bash
   sudo useradd --system --home-dir /var/lib/learnharness --shell /usr/sbin/nologin learnharness
   sudo install -d -o learnharness -g learnharness -m 0700 /var/lib/learnharness/data /var/lib/learnharness/secrets /var/lib/learnharness/home
   sudo install -d -g learnharness -m 0750 /srv/learnharness/library
   sudo install -d -o learnharness -g learnharness -m 0750 /srv/learnharness/library/uploads
   ```
2. Build:
   ```bash
   git clone https://github.com/overcuriousity/learnharness.git /opt/learnharness/src
   cd /opt/learnharness/src && npm ci --no-audit --no-fund && npm run plugins:setup && npm run build
   ```
   `npm run plugins:setup` installs the locked dependencies of the bundled plugins. `npm run build` builds those plugins, then runs `next build` and `scripts/build-server.mjs`, which copies `.next/static`, `public/` and the built plugins into `.next/standalone`. The build needs no network beyond `npm ci` and `npm run plugins:setup`.
3. Install the output: `sudo rsync -a --delete .next/standalone/ /opt/learnharness/app/`
4. Install Chromium for demo verification (e.g. Debian: `sudo apt install chromium`, binary `/usr/bin/chromium`). A snap-packaged Chromium does not run inside the unit's sandbox; use a native package.
5. Install the unit: copy `deploy/learnharness.service` to `/etc/systemd/system/`, set `LH_PUBLIC_ORIGIN` and `CHROME_PATH`, then `sudo systemctl daemon-reload && sudo systemctl enable --now learnharness`.
6. Install nginx: adapt `deploy/nginx.conf.example` (host name, certificate paths), then `sudo nginx -t && sudo systemctl reload nginx`.
7. Open the site and sign in: the first start creates the user `admin` and prints its password once, `journalctl -u learnharness | grep -A1 'First account'`. See [Login](#login).
8. Add a model key under Settings → Providers, and set `SEARXNG_URL` (or another engine's key) under Providers → Search.

**Updating:** `git pull` (or merge an upstream release, below), repeat steps 2–3, `sudo systemctl restart learnharness`.

**Updating a server that had no login yet:** add the two `X-Real-IP` lines from `deploy/nginx.conf.example` to your nginx configuration in the same step. Without them all clients share one limit for password attempts, or can make up their address. Afterwards the server asks for a login; the password is in the log, as in step 7.

## Login

On by default. Every page, file and API route needs it; only the sign-in page and `/healthz` are open. There are three ways in, and each is enough by itself:

- **Password.** At least 12 characters; 10 attempts a minute per client address.
- **Security key** (YubiKey or another passkey). Add it under **Account** in the sidebar. The key has to have a PIN or fingerprint. It is tied to the host of `LH_PUBLIC_ORIGIN`: after changing that, add it again.
- **OIDC.** Register a confidential client with the authorization code flow and the redirect address `<LH_PUBLIC_ORIGIN>/auth/oidc/callback` at your provider, set the `LH_OIDC_…` variables below and restart. Then sign in once with the password and press **Connect** under **Account**. A provider account that isn't connected is refused.

Changes under **Account** need a sign-in from the last ten minutes. A session ends after 14 days without use, and after 90 days in any case. Signing out everywhere stops new requests at once; a page that is already receiving updates is cut off by restarting the server.

**Locked out:** delete `login.json` (beside `auth.json`) and restart. That creates a new account and prints its password; keys and the OIDC connection have to be added again.

**`LH_LOGIN=off`** turns the login off, for a server that only a VPN or another login lets people reach. Without the login and without `LH_PUBLIC_ORIGIN` the server serves nothing and says so.

## Environment

| Variable | Purpose |
|---|---|
| `HOSTNAME=127.0.0.1`, `PORT=3000` | Listen address; only nginx talks to it. |
| `NODE_ENV=production`, `NEXT_TELEMETRY_DISABLED=1` | Production; no Next.js telemetry. |
| `LH_DATA_DIR` | Chats, graph, settings, jobs. |
| `LH_AUTH_FILE` | API keys (`auth.json`). Subscription credentials are stored in the same folder. |
| `LH_LIBRARY_DIR` | The only folder the agent's file tools can read; uploads land in its `uploads/`. Unset = no file tools. Must not overlap the data or auth folders. |
| `LH_PUBLIC_ORIGIN` | The browser-facing origin, e.g. `https://learn.example.org`. Required behind TLS: the API accepts only `localhost`, IP addresses and this host name, and same-origin checks would otherwise see `http:` — both refuse with 403. The login needs it too. When set, browser writes are accepted from this origin only. |
| `LH_LOGIN` | `off` turns the [login](#login) off. Leave it unset otherwise. |
| `LH_LOGIN_USER` | Username of the account the first start creates; `admin` if unset. |
| `LH_OIDC_ISSUER`, `LH_OIDC_CLIENT_ID`, `LH_OIDC_CLIENT_SECRET_FILE` | Sign-in at your OIDC provider: its issuer address, and the client ID and the file with the client secret from there. |
| `LH_OIDC_NAME` | Label of that button; `Sign in with SSO` if unset. |
| `LH_ALLOWED_HOSTS` | Optional: further host names the API answers to (comma-separated, no port). |
| `CHROME_PATH` | A Chrome/Chromium binary for demo verification. Without one, demo jobs fail with a clear message. Diagrams do not need it (they render natively). |
| `HOME` | The service user's home, `/var/lib/learnharness/home`: the Claude Code CLI's binary, configuration and sign-in live here. |
| `SEARXNG_URL`, `SEARXNG_AUTH_HEADER` | SearXNG search; settable in the environment or in Settings → Providers → Search. The header is the full `Authorization` value (e.g. `Basic …`) and is never shown again. `TAVILY_API_KEY`, `BRAVE_API_KEY`, `EXA_API_KEY`, `FIRECRAWL_API_KEY`, `OLLAMA_API_KEY` and `DEEPSEEK_SEARCH_API_KEY` work the same way. |

## Subscriptions

- **ChatGPT:** Settings → Providers → ChatGPT → Connect opens OpenAI's sign-in in your browser. Afterwards the browser is sent to `http://127.0.0.1:…/auth/callback?…` — the server's own address, so the page cannot be reached. Copy that page's address into the field under "Waiting for browser sign-in…" and press **Finish sign-in**; the server hands it to its own sign-in listener.
- **GitHub Copilot, Grok:** device codes; no extra step.

## Claude Code

Optional provider that runs the [Claude Code CLI](claude-code.md) on the server, as the `learnharness` user. Install and sign in with that user's home:

```bash
sudo -u learnharness env HOME=/var/lib/learnharness/home bash   # a shell as the service user
# then follow https://code.claude.com/docs/en/setup (native install → ~/.local/bin/claude)
# and run `claude` once to sign in
```

Then switch it on under Settings → Providers → External CLI → Claude Code (off by default) and pick a Claude Code model. The CLI's own account and configuration decide billing; see [Claude Code](claude-code.md).

## Antigravity

Optional provider that runs Google's Antigravity CLI (`agy`) on the server, set up the same way as Claude Code: install it and sign in as the service user, then switch it on under Settings → Providers → External CLI. Off by default. See [Antigravity](antigravity-acp.md).

**Enabling it can bypass the library-only rule.** The CLI brings its own file and terminal tools. LearnHarness asks it to use the app's tools instead, but cannot enforce that: actions the CLI's own rules allow never reach LearnHarness. It can then read whatever the `learnharness` user can, including the saved API keys and `login.json`; only the systemd unit's restrictions apply.

## Dictation

The microphone appears once an engine is chosen under Settings → Providers → Dictation and usable. Audio leaves the server or browser only while you dictate:

| Engine | Where the audio goes |
|---|---|
| Deepgram | Browser → `api.deepgram.com`; the server fetches a short-lived token there first. |
| OpenAI, Groq | Browser → server → `api.openai.com` / `api.groq.com`. |
| Custom transcription server | Browser → server → the address you enter. |
| Parakeet | Stays on the server. **Download** fetches the speech model (about 670 MB) from Hugging Face once, into `LH_DATA_DIR`. |

## Plugins

Settings → Core plugins lists the plugins that ship with the app; Settings → Community plugins loads others from `LH_DATA_DIR/plugins/`. All are off by default.

**Plugins are trusted code, not sandboxed.** Their server part runs inside the LearnHarness process as the `learnharness` user: the library-only rule for file tools does not apply to them, and they can read whatever that user can, including the saved API keys and `login.json`. **Coding questions** also runs code written by the agent and by you on the server, with the same rights. Only the systemd unit's restrictions apply. Enable only what you trust.

The community catalog is loaded from `learnharness.ai` and plugin files from GitHub when you browse or install. A plugin whose **Automatic updates** you switch on is checked at startup and at most daily.

## SearXNG

- Enable JSON output in the instance's `settings.yml`: `search: formats: [html, json]`. Otherwise every search answers 403.
- The limiter (bot detection) can block or rate-limit (429) a server-side client. For a private instance, turn it off, or add the LearnHarness host to the limiter's pass list.
- Engines: SearXNG, Tavily, Brave, Exa, Firecrawl, Ollama (hosted search at ollama.com, not a local model server) and DeepSeek Search (billed to your DeepSeek account; a DeepSeek model key alone does not enable it). Each becomes live when its key (SearXNG: its URL) is set. With several set and no choice in Settings → Agent → Search engine, the order is SearXNG → Tavily → Brave → Exa → Firecrawl → Ollama → DeepSeek Search, so a configured SearXNG keeps searches on your own instance. An engine picked there is used alone: if its key is missing, search is unavailable rather than falling back.
- With no engine configured, web search reports "not configured"; research still runs on pages it fetches directly.

## Backups

Back up `LH_DATA_DIR` and the folder holding `LH_AUTH_FILE` (it contains secrets — keep the copy private). Stop the service first, or copy twice and compare: files are rewritten whole, without locking. The library is your own content.

Back up before updating from v0.5.0 or earlier: later versions save chats in a newer format, which v0.5.0 refuses to open.

## Single instance

Run exactly one process per data folder. Jobs, compactions and the live-run registry live in that process's memory, and the stores rewrite whole JSON files without locking.

## Egress audit

`scripts/egress-audit.mjs` logs every outbound connection a Node process makes:

```bash
LH_EGRESS_LOG=/tmp/egress.jsonl NODE_OPTIONS="--import=/opt/learnharness/src/scripts/egress-audit.mjs" node server.js
node scripts/egress-audit.mjs summarize /tmp/egress.jsonl   # exit 1 if any external destination
```

Idle, the server makes none. Outbound traffic happens only when you cause it: model calls, web searches (to your SearXNG, or to the hosted engine in use: api.tavily.com, api.search.brave.com, api.exa.ai, api.firecrawl.dev, ollama.com or api.deepseek.com), pages the researcher fetches (plus r.jina.ai for pages it cannot parse, only with Settings → Agent → Jina reader fallback on), your OIDC provider when somebody signs in there, dictation and the Parakeet download ([Dictation](#dictation)), the community plugin catalog ([Plugins](#plugins)), and a model catalog refresh you start (pi.dev). The one exception is a community plugin with **Automatic updates** on, which is checked at startup and daily.

## Pulling upstream releases

```bash
git remote add upstream https://github.com/amosblomqvist/learnharness.git   # once
git fetch upstream --tags
git checkout -b merge-vX.Y.Z && git merge vX.Y.Z
npm ci && npm run plugins:setup && npm run typecheck && npm test && npm run lint
```

Conflicts in deleted desktop files: `git rm` them again. Rebuild, then run the egress audit before deploying.
