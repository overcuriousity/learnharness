/** Everything under /auth. proxy.ts has checked host and origin before. */
import { randomUUID } from "node:crypto";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { loginMode, oidcSettings, safeNext, type OidcSettings } from "./config.ts";
import { clientKey, Limit } from "./limit.ts";
import { CALLBACK_PATH, finishOidc, startOidc, type Identity } from "./oidc.ts";
import { accountPage, script, signInPage, stylesheet } from "./pages.ts";
import { addOptions, addPasskey, checkPasskey, signInOptions } from "./passkeys.ts";
import { hashPassword, passwordProblem, randomPassword, TooBusy, verifyPassword } from "./password.ts";
import { recall, remember } from "./pending.ts";
import { cookie, endSession, SESSION_COOKIE, signedIn, startSession, type SignedIn } from "./sessions.ts";
import { changeAccount, changeLogin, loginFile, readLogin, writeLogin } from "./store.ts";

const MAX_BODY = 64 * 1024;
const ACCOUNT = "/auth/account";
const CONFIRM = `/auth/sign-in?again=1&next=${encodeURIComponent(ACCOUNT)}`;

class Refusal extends Error { constructor(message: string, readonly status = 400) { super(message); } }

const passwords = new Limit(10, 5);
const others = new Limit(30, 10);

function limit(bucket: Limit, request: Request) {
	if (!bucket.take(clientKey(request.headers))) throw new Refusal("Too many attempts. Wait a minute and try again.", 429);
}

function json(body: object, cookies: string[] = [], status = 200): Response {
	const answer = Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
	for (const each of cookies) answer.headers.append("Set-Cookie", each);
	return answer;
}

function redirect(to: string, cookies: string[] = []): Response {
	const answer = new Response(null, { status: 303, headers: { Location: to, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
	for (const each of cookies) answer.headers.append("Set-Cookie", each);
	return answer;
}

async function body(request: Request): Promise<Record<string, unknown>> {
	if (!request.headers.get("content-type")?.startsWith("application/json")) throw new Refusal("JSON expected.", 415);
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of (request.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
		size += chunk.length;
		if (size > MAX_BODY) throw new Refusal("Too much data.", 413);
		chunks.push(chunk);
	}
	try {
		const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
	} catch { /* Answered below. */ }
	throw new Refusal("JSON expected.");
}

const text = (value: unknown) => typeof value === "string" ? value : "";
const keyName = (value: unknown) => text(value).trim().slice(0, 80) || "Security key";

function usableOidc(): OidcSettings | undefined {
	const settings = oidcSettings();
	return typeof settings === "object" ? settings : undefined;
}

export async function handleLogin(request: Request): Promise<Response> {
	const mode = loginMode();
	const { pathname, search, searchParams } = new URL(request.url);
	if (mode.state !== "on") return new Response("Not found\n", { status: 404 });
	const { origin } = mode;
	const route = `${request.method} ${pathname}`;
	const showSignIn = (error?: string, status?: number, next = "/") =>
		signInPage({ next, oidcName: usableOidc()?.name, error, status });
	try {
		switch (route) {
			case "GET /auth/style.css": return stylesheet();
			case "GET /auth/login.js": return script();

			case "GET /auth/sign-in": {
				const next = safeNext(searchParams.get("next"));
				if (!searchParams.has("again") && signedIn(request.headers)) return redirect(next);
				return showSignIn(undefined, undefined, next);
			}
			case "POST /auth/sign-in": {
				limit(passwords, request);
				const { username, password } = await body(request);
				const account = readLogin()?.accounts.find((each) => each.username === text(username).trim());
				if (!(await verifyPassword(text(password), account?.passwordHash)) || !account) throw new Refusal("Wrong username or password.", 401);
				return json({}, [startSession(account.id, request.headers)]);
			}

			case "POST /auth/passkey/options": {
				limit(others, request);
				const options = await signInOptions(origin);
				return json(options, [remember({ kind: "passkey-sign-in", challenge: options.challenge })]);
			}
			case "POST /auth/passkey": {
				limit(others, request);
				const step = recall(request.headers, "passkey-sign-in");
				const answer = await body(request) as unknown as AuthenticationResponseJSON;
				const accountId = step && await checkPasskey(origin, step.challenge, answer).catch(tell("A security key was refused"));
				if (!accountId) throw new Refusal("This security key wasn't accepted.", 401);
				return json({}, [startSession(accountId, request.headers)]);
			}

			case "GET /auth/oidc/start": {
				limit(others, request);
				return await toProvider(origin, safeNext(searchParams.get("next")));
			}
			case `GET ${CALLBACK_PATH}`: {
				limit(others, request);
				return await fromProvider(request, origin, search);
			}
		}

		if (!pathname.startsWith(ACCOUNT)) throw new Refusal("Not found", 404);
		const current = signedIn(request.headers);
		if (!current) {
			if (route === `GET ${ACCOUNT}`) return redirect(`/auth/sign-in?next=${encodeURIComponent(ACCOUNT)}`);
			return json({ error: "Sign in first.", signIn: `/auth/sign-in?next=${encodeURIComponent(ACCOUNT)}` }, [], 401);
		}
		return await account(request, route, current, origin);
	} catch (error) {
		const [message, status] = error instanceof Refusal ? [error.message, error.status]
			: error instanceof TooBusy ? ["The server is busy with other sign-ins. Try again in a moment.", 429]
			: [ "Signing in doesn't work right now. The server's log says why.", 500] as const;
		if (status === 500) console.error("[login]", error);
		if (request.method === "GET" && status !== 404) return showSignIn(message, status);
		return json({ error: message }, [], status);
	}
}

async function account(request: Request, route: string, { account: me, session, fresh }: SignedIn, origin: string): Promise<Response> {
	switch (route) {
		case `GET ${ACCOUNT}`: return accountPage({ account: me, oidcSetUp: !!usableOidc() });
		case `POST ${ACCOUNT}/sign-out`:
			endSession(session);
			return json({ go: "/auth/sign-in" }, [cookie(SESSION_COOKIE, "", 0)]);
		case `POST ${ACCOUNT}/sign-out-everywhere`:
			changeLogin((record) => { record.sessions = record.sessions.filter((each) => each.accountId !== me.id); });
			return json({ go: "/auth/sign-in" }, [cookie(SESSION_COOKIE, "", 0)]);
	}
	if (request.method !== "POST") throw new Refusal("Not found", 404);
	// A cookie alone must not be enough to change how one gets in.
	if (!fresh) return json({ error: "Sign in again to change this.", signIn: CONFIRM }, [], 403);
	const input = await body(request);
	switch (route) {
		case `POST ${ACCOUNT}/password`: {
			const problem = passwordProblem(text(input.password));
			if (problem) throw new Refusal(problem);
			const passwordHash = await hashPassword(text(input.password));
			changeAccount(me.id, (each, record) => {
				each.passwordHash = passwordHash;
				record.sessions = record.sessions.filter((other) => other.accountId !== me.id || other.hash === session.hash);
			});
			return json({});
		}
		case `POST ${ACCOUNT}/passkeys/options`: {
			const options = await addOptions(origin, me);
			return json(options, [remember({ kind: "passkey-add", challenge: options.challenge, accountId: me.id })]);
		}
		case `POST ${ACCOUNT}/passkeys`: {
			const step = recall(request.headers, "passkey-add");
			const added = step?.accountId === me.id
				&& await addPasskey(origin, me.id, step.challenge, input.key as RegistrationResponseJSON, keyName(input.name)).catch(tell("A new security key was refused"));
			if (!added) throw new Refusal("This security key wasn't accepted. It has to store the login itself and check a PIN or fingerprint.");
			return json({});
		}
		case `POST ${ACCOUNT}/passkeys/rename`:
			changeAccount(me.id, (each) => { for (const key of each.passkeys) if (key.id === input.id) key.name = keyName(input.name); });
			return json({});
		case `POST ${ACCOUNT}/passkeys/remove`:
			changeAccount(me.id, (each) => { each.passkeys = each.passkeys.filter((key) => key.id !== input.id); });
			return json({});
		case `POST ${ACCOUNT}/oidc/connect`: {
			const answer = await toProvider(origin, ACCOUNT, me.id);
			return json({ go: answer.headers.get("Location")! }, answer.headers.getSetCookie());
		}
		case `POST ${ACCOUNT}/oidc/disconnect`:
			changeAccount(me.id, (each) => { delete each.oidc; });
			return json({});
	}
	throw new Refusal("Not found", 404);
}

const tell = (what: string) => (error: unknown) => {
	console.warn(`[login] ${what}:`, error instanceof Error ? error.message : error, error instanceof Error && error.cause ? error.cause : "");
	return undefined;
};

async function toProvider(origin: string, next: string, connectTo?: string): Promise<Response> {
	const settings = usableOidc();
	if (!settings) throw new Refusal("Single sign-on isn't set up.", 404);
	const started = await startOidc(settings, origin, next === ACCOUNT).catch(tell("The OIDC provider can't be used"));
	if (!started) throw new Refusal("The sign-in provider can't be reached. Use another way to sign in.", 502);
	return redirect(started.url, [remember({ kind: "oidc", ...started.step, next, connectTo })]);
}

async function fromProvider(request: Request, origin: string, search: string): Promise<Response> {
	const settings = usableOidc();
	const step = recall(request.headers, "oidc");
	const identity = settings && step && await finishOidc(settings, origin, search, step).catch(tell("An OIDC sign-in was refused"));
	if (!identity) throw new Refusal("Signing in at the provider didn't work. Try again.", 401);
	const same = (each?: Identity) => each?.issuer === identity.issuer && each.subject === identity.subject;
	if (step.connectTo) {
		const current = signedIn(request.headers);
		if (current?.account.id !== step.connectTo) throw new Refusal("Sign in first, then connect the provider.", 401);
		changeAccount(step.connectTo, (account, record) => {
			if (record.accounts.some((each) => each.id !== account.id && same(each.oidc))) throw new Refusal("This provider account belongs to someone else here.");
			account.oidc = identity;
		});
		return redirect(ACCOUNT);
	}
	const account = readLogin()?.accounts.find((each) => same(each.oidc));
	if (!account) throw new Refusal("This provider account isn't connected. Sign in another way, then connect it on the account page.", 403);
	return redirect(step.next, [startSession(account.id, request.headers)]);
}

/** Runs once at the start: says in the log what is on, and creates the first account. */
export async function startLogin(): Promise<void> {
	if (process.env.NODE_ENV !== "production") return;
	const mode = loginMode();
	if (mode.state === "off") return console.warn("[login] LH_LOGIN=off: this server asks nobody for a login.");
	if (mode.state === "broken") return console.error(`[login] Nothing is served: ${mode.reason}`);
	const oidc = oidcSettings();
	if (typeof oidc === "string") console.error(`[login] Single sign-on is off: ${oidc}`);
	try {
		if (readLogin()) return;
		const password = randomPassword(), username = process.env.LH_LOGIN_USER?.trim() || "admin";
		writeLogin({ version: 1, accounts: [{ id: randomUUID(), username, passwordHash: await hashPassword(password), passkeys: [] }], sessions: [] });
		console.log(`[login] First account created. Username: ${username}  Password: ${password}\n[login] This is shown only once. Change it at ${mode.origin}${ACCOUNT}`);
	} catch (error) {
		console.error(`[login] Nobody can sign in, because ${loginFile()} can't be used:`, error);
	}
}
