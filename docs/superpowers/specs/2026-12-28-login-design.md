# Login: design

## Intent

The server can be reached from the internet without a VPN, and only its owner gets in. Today nothing asks for a login: the API checks host name and origin only, pages (chats included) check nothing, and whoever gets in can enable plugins, which run code on the server and can read the API keys.

One user now. More users may follow later, with accounts provisioned through OIDC.

Marked **[user]** = decided by the user, **[call]** = proposed here.

**Goals**
- Three ways to sign in: username and password, YubiKey (passkey), OIDC. **[user]**
- Nothing is served without a login except the sign-in page itself.
- Works in the browser and in the Android app.
- Few edits in upstream's files, so releases still merge easily.

**Non-goals:** several users (all chats, settings and keys share one data folder; that is a project of its own), roles, API tokens, e-mail, a second factor on top of the password, encryption of stored data.

**Would make it a failure:** a route that answers without a login; an update that silently leaves an exposed server open; a lockout without a way back in; noticeably harder upstream merges.

## Approaches

1. **Built into this fork (chosen by the user).** One service. The logic of `oc-kit` is written again in TypeScript and maintained here.
2. A separate login service using `oc-kit`, asked by nginx before every request. No server changes, but a second service.
3. Everything at the OIDC provider, through oauth2-proxy. Least to build, but no way in while the provider is down.

The rules follow `manifest/60-security.md` of the overcuriousity dev manifest where they fit an existing Next.js app. **[user]** (reference)

## Behaviour

### When it is on
- Always on in production. An existing server therefore asks for a login after the update. **[call]**
- It needs `LH_PUBLIC_ORIGIN` with `https://` (or localhost). If that is missing or plain `http://`, the server answers every request with a message saying what to set, instead of staying open. **[call]**
- `LH_LOGIN=off` turns it off, for servers that stay behind a VPN or another login. The log says so at every start. Any other value is an error and leaves it on. **[call]**
- `npm run dev` stays without a login. **[call]**
- The login exists on the public address only. Pages opened under another name from `LH_ALLOWED_HOSTS` or an IP address lead there. **[call]**

### First start and recovery
- If there is no account yet, the server creates one and prints a random password once to its log (`journalctl -u learnharness`). The username is `LH_LOGIN_USER`, or `admin`. **[call]**
- Locked out: delete `login.json` and restart. That creates a new account; keys and the OIDC link have to be added again. **[call]**
- An unreadable or damaged `login.json` refuses every login and is never overwritten. **[call]**

### Sign-in page (`/auth/sign-in`)
```
        LearnHarness

  Username  [______________]
  Password  [______________]
  [ Sign in ]

  [ Use a security key ]
  [ Sign in with SSO   ]
```
- Each way is enough by itself. **[call]**, told to the user before the choice
- The security key button is hidden where the browser has no support for it; the SSO button only shows when OIDC is configured. Its label is a setting. **[call]**
- A plain page without the app's shell or scripts, under a strict Content-Security-Policy, following the saved light or dark theme. **[call]**
- Afterwards the browser goes to the page it first asked for; only paths on this server are followed. **[call]**

### Security key
- Sign-in without typing a username. The key must store the credential and check its PIN or fingerprint, so a stolen key alone is not enough. A key that cannot do this is refused when it is added. **[call]**
- Tied to the host of `LH_PUBLIC_ORIGIN`. Changing the host name makes added keys useless. **[call]**
- Any passkey works, not only a YubiKey. Several can be added, each with a name. **[call]**

### OIDC
- Authorization code flow with PKCE, state and nonce, for any provider with standard discovery. Configured by `LH_OIDC_ISSUER`, `LH_OIDC_CLIENT_ID`, `LH_OIDC_CLIENT_SECRET_FILE` and optionally `LH_OIDC_NAME` (button label). The redirect address is `<LH_PUBLIC_ORIGIN>/auth/oidc/callback`. **[call]**
- The provider account is linked once: sign in with the password, then **Connect** on the account page. From then on it is recognised by issuer and subject, never by e-mail address. An unlinked provider account is refused with a message. **[call]**
- Provider down or configuration wrong: the server starts all the same, the other two ways work, and the log names the problem. **[call]**

### Account page (`/auth/account`)
- Change the password (at least 12 characters), add, rename and remove keys, connect and disconnect the provider, sign out, sign out everywhere. **[call]**
- Every change needs a sign-in from the last 10 minutes; otherwise it asks for one first. **[call]**
- Reached through an **Account** entry above **Settings** in the sidebar, shown only while login is on. **[call]**
- Changing the password signs out all other sessions. **[call]**

### Sessions
- Cookie `__Host-learnharness-session`: HttpOnly, Secure, SameSite=Lax. It holds a random value; the server stores only its hash. A new one is issued at every sign-in. **[call]**
- Ends after 14 days without use, as in `oc-kit`, and after 90 days in any case. Survives a restart. **[call]**
- Signing out everywhere stops new requests at once. A page that is already receiving updates can go on receiving them until its connection ends; restarting the server cuts it. **[call]**
- When a session ends while the app is open, the next request leads to the sign-in page and then back. An answer already running goes on on the server. **[call]**

### What needs a login
- Everything, pages and static files included, except `/auth/*` and `/healthz`. The rule names what is open, not what is closed, so a route that upstream adds is closed from the start. **[call]**
- Pages redirect to the sign-in page; `/api` answers 401.
- The host and origin checks stay and run first, for `/auth` as well. The sign-in form is therefore sent by a script: nginx's `no-referrer` makes browsers send plain forms with `Origin: null`, which the check refuses.
- The markdown conversion route skips `proxy.ts` on purpose, so it checks the login itself.

### Guessing passwords
- Passwords are stored as argon2id hashes (built into Node; the deployment already requires Node 26). An unknown username takes as long as a wrong password. **[call]**
- Per client address 10 attempts a minute, 5 at once, as in `oc-kit`; an IPv6 /64 counts as one address. In addition only a few hashes are computed at a time, so attempts cannot exhaust the server. No account lockout, because then anybody could lock the owner out. **[call]**
- nginx passes the client address on; the example config sets that header itself and never takes it from the client. The nginx change belongs to the update: without it all clients share one limit, or can forge the address. The limit covers passwords only, so a flood of attempts never blocks the key or SSO. **[call]**

### Storage
`login.json` beside `auth.json` (mode 0600): account, password hash, keys, OIDC link, sessions. Accounts are a list with ids, so that more can follow. **[call]**

## Android app
- The sign-in page loads in the app like any page of the server, with the e-paper look. The app stays signed in across restarts.
- When the user presses the SSO button, the provider's pages stay in the app until they lead back to the server. At any other time other sites open in the browser, as before. The provider needs a certificate Android trusts and has to accept a sign-in inside an app, without a security key. Otherwise the password is the way in on the tablet. **[call]**
- No security key in the app: Android's web view offers it only to apps that the server's domain names as its own, and Google's guide does not say whether hardware keys work there. The button is hidden. **[call]**
- "Forget login" also deletes the session cookie. The app never reopens on a sign-in page address. Login through nginx keeps working. **[call]**
- Version 0.1.0 already works with the password; SSO needs the update.

## Constraints
- New code in its own files: `src/server/login/`, `app/auth/`. Edits in upstream files are limited to `proxy.ts`, the markdown route's check, one element in `app/layout.tsx`, one sidebar entry, the startup hook and `package.json`.
- Two new libraries, both MIT: `@simplewebauthn/server` and `openid-client`. No cryptography or OIDC checks of our own.
- The server contacts the provider only for a sign-in or when connecting it.
- The updated nginx example, systemd unit and `docs/server-deployment.md` are part of the change. The guide warns that enabled plugins can read `login.json`, like the other secrets.

## Checks
- Every route in `app/` answers 401 or a redirect without a session: the test lists the routes from the folder, so new ones are covered.
- Unit tests: sessions, expiry, limits, `next` addresses, damaged file, unlinked and wrong OIDC answers (state, nonce, issuer, audience, signature), key without PIN check.
- In a real browser against the production build: all three ways, with a virtual security key and a local test provider; an ended session; a long answer still streams.
- Android: unit tests for which address stays in the app, device tests in CI for password and SSO.
- Only the user can check: the real YubiKey, the real provider, the tablet.

## Left to the builder
Code structure, wording of short messages, how the open app notices a 401, layout of the two pages within the sketch.
