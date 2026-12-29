/** The two pages of the login: plain HTML with one stylesheet and one script, nothing from the app. */
import { readThemeBoot } from "../theme-boot.ts";
import type { Account } from "./store.ts";

const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const day = (time: number) => new Date(time).toISOString().slice(0, 10);

const HEADERS = {
	"Cache-Control": "no-store",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "no-referrer",
	"Cross-Origin-Opener-Policy": "same-origin",
	"Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};
const send = (body: string, type: string, status = 200) =>
	new Response(body, { status, headers: { ...HEADERS, "Content-Type": `${type}; charset=utf-8` } });

const page = (title: string, body: string, status?: number) => send(`<!doctype html>
<html lang="en" class="${readThemeBoot().theme.mode}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · LearnHarness</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/auth/style.css">
<script type="module" src="/auth/login.js"></script>
</head>
<body><main>
${body}
</main></body>
</html>`, "text/html", status);

const message = (text = "") => `<p id="message" role="alert">${escape(text)}</p>`;

export function signInPage({ next, oidcName, error, status }: { next: string; oidcName?: string; error?: string; status?: number }): Response {
	return page("Sign in", `<h1>LearnHarness</h1>
${message(error)}
<form data-send="/auth/sign-in" data-next="${escape(next)}">
<label>Username <input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus></label>
<label>Password <input name="password" type="password" autocomplete="current-password" required></label>
<button class="main">Sign in</button>
</form>
<button id="use-key" data-next="${escape(next)}" hidden>Use a security key</button>
${oidcName ? `<a class="button" href="/auth/oidc/start?next=${encodeURIComponent(next)}">${escape(oidcName)}</a>` : ""}`, status);
}

export function accountPage({ account, oidcSetUp, error }: { account: Account; oidcSetUp: boolean; error?: string }): Response {
	const keys = account.passkeys.map((key) => `<li>
<form data-send="/auth/account/passkeys/rename"><input type="hidden" name="id" value="${escape(key.id)}">
<label>Name <input name="name" value="${escape(key.name)}" maxlength="80" required></label>
<small>Added ${day(key.createdAt)}${key.usedAt ? `, last used ${day(key.usedAt)}` : ""}</small>
<div class="row"><button>Rename</button>
<button type="button" data-post="/auth/account/passkeys/remove" data-id="${escape(key.id)}" data-again="Really remove?">Remove</button></div></form>
</li>`).join("\n");
	const oidc = account.oidc
		? `<p>Connected as ${escape(account.oidc.name)}.</p>
<button data-post="/auth/account/oidc/disconnect" data-again="Really disconnect?">Disconnect</button>`
		: `<p>Not connected.</p>
${oidcSetUp ? '<button data-post="/auth/account/oidc/connect">Connect</button>' : ""}`;
	return page("Account", `<p><a href="/">Back to LearnHarness</a></p>
<h1>Account</h1>
<p>Signed in as ${escape(account.username)}.</p>
${message(error)}
<section><h2>Security keys</h2>
${keys ? `<ul>${keys}</ul>` : "<p>None yet.</p>"}
<form id="add-key" hidden><label>Name <input name="name" placeholder="YubiKey" maxlength="80"></label><button>Add a security key</button></form>
</section>
${account.oidc || oidcSetUp ? `<section><h2>Single sign-on</h2>
${oidc}
</section>` : ""}
<section><h2>Password</h2>
<form data-send="/auth/account/password">
<input type="text" name="username" autocomplete="username" value="${escape(account.username)}" hidden>
<label>New password <input name="password" type="password" autocomplete="new-password" minlength="12" required></label>
<label>New password again <input name="repeat" type="password" autocomplete="new-password" minlength="12" required></label>
<button>Change password</button>
</form>
</section>
<section><h2>Sign out</h2>
<div class="row"><button data-post="/auth/account/sign-out">Sign out</button>
<button data-post="/auth/account/sign-out-everywhere">Sign out everywhere</button></div>
</section>`);
}

export function stylesheet(): Response {
	const { theme, vars } = readThemeBoot();
	return send(`:root { color-scheme: ${theme.mode};
${Object.entries(vars).map(([name, value]) => `${name}: ${value};`).join("\n")}
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; background: var(--background); color: var(--foreground); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 24rem; margin: 0 auto; padding: 12vh 1rem 3rem; }
h1 { font-size: 1.5rem; margin: 0 0 1rem; }
h2 { font-size: 1.1rem; margin: 0 0 .5rem; }
section { border-top: 1px solid var(--border); padding: 1.25rem 0; margin-top: 1.25rem; }
form { display: grid; gap: .75rem; }
label { display: grid; gap: .25rem; }
input { width: 100%; font: inherit; color: inherit; background: var(--card); border: 1px solid var(--input); border-radius: 6px; padding: .55rem .7rem; }
button, .button { display: block; width: 100%; font: inherit; text-align: center; text-decoration: none; cursor: pointer; min-height: 44px; padding: .55rem .9rem; margin-top: .75rem; color: var(--foreground); background: var(--card); border: 1px solid var(--border); border-radius: 6px; }
form button { margin-top: 0; }
button:hover, .button:hover { background: var(--accent); }
.main, .main:hover { background: var(--primary); color: var(--primary-foreground); border-color: var(--primary); }
button:disabled { opacity: .6; cursor: default; }
:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
a { color: inherit; }
small { color: var(--muted-foreground); }
ul { list-style: none; margin: 0 0 1rem; padding: 0; display: grid; gap: 1rem; }
.row { display: flex; gap: .75rem; }
.row button { margin-top: 0; }
#message { color: var(--destructive); font-weight: 600; margin: 0 0 1rem; }
#message:empty { display: none; }
`, "text/css");
}

export const script = () => send(SCRIPT, "text/javascript");

const SCRIPT = `const say = (text) => { document.getElementById("message").textContent = text; };

const post = async (address, body = {}) => {
	const answer = await fetch(address, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
	const result = await answer.json().catch(() => ({}));
	if (result.signIn) { location.assign(result.signIn); return new Promise(() => {}); }
	if (!answer.ok) throw new Error(result.error || "That didn't work (" + answer.status + ").");
	return result;
};

const run = async (button, work) => {
	say("");
	button.disabled = true;
	try { await work(); } catch (error) {
		say(error.name === "NotAllowedError" ? "The security key wasn't used in time, or it was cancelled."
			: error.name === "InvalidStateError" ? "This security key has been added already."
			: error.message);
	} finally { button.disabled = false; }
};

// After signing in, Back must not lead to the sign-in page again.
const goOn = (result, next) => next ? location.replace(next) : location.assign(result.go || location.pathname);

for (const form of document.querySelectorAll("form[data-send]")) form.addEventListener("submit", (event) => {
	event.preventDefault();
	const fields = Object.fromEntries(new FormData(form));
	run(event.submitter || form.querySelector("button"), async () => {
		if ("repeat" in fields && fields.repeat !== fields.password) throw new Error("The two passwords differ.");
		goOn(await post(form.dataset.send, fields), form.dataset.next);
	});
});

for (const button of document.querySelectorAll("button[data-post]")) button.addEventListener("click", () => {
	if (button.dataset.again) {
		button.textContent = button.dataset.again;
		delete button.dataset.again;
		return;
	}
	run(button, async () => goOn(await post(button.dataset.post, { id: button.dataset.id })));
});

if (window.PublicKeyCredential?.parseRequestOptionsFromJSON) {
	const use = document.getElementById("use-key");
	if (use) {
		use.hidden = false;
		use.addEventListener("click", () => run(use, async () => {
			const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(await post("/auth/passkey/options"));
			const key = await navigator.credentials.get({ publicKey });
			goOn(await post("/auth/passkey", key.toJSON()), use.dataset.next);
		}));
	}
	const add = document.getElementById("add-key");
	if (add) {
		add.hidden = false;
		add.addEventListener("submit", (event) => {
			event.preventDefault();
			run(add.querySelector("button"), async () => {
				const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(await post("/auth/account/passkeys/options"));
				const key = await navigator.credentials.create({ publicKey });
				goOn(await post("/auth/account/passkeys", { key: key.toJSON(), name: add.elements.name.value }));
			});
		});
	}
}
`;
