/** The login (server fork): nothing answers without one, and each of the three ways in holds. */
import { Browser, folder, ORIGIN, SecurityKey, startProvider } from "./login-support.ts";
import assert from "node:assert/strict";
import { globSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { generateKeyPair } from "jose";
import { NextRequest } from "next/server";
import { proxy } from "../proxy.ts";
import { loginMode, oidcSettings, safeNext } from "../src/server/login/config.ts";
import { handleLogin, startLogin } from "../src/server/login/http.ts";
import { clientKey, Limit } from "../src/server/login/limit.ts";
import { hashPassword, TooBusy, verifyPassword } from "../src/server/login/password.ts";
import { SESSION_COOKIE, signedIn } from "../src/server/login/sessions.ts";
import { changeLogin, readLogin, writeLogin } from "../src/server/login/store.ts";
import { createPluginDocumentRoute } from "../src/server/plugin-transport.ts";

const file = path.join(folder, "login.json");
const PASSWORD = "a long enough password";
const passwordHash = await hashPassword(PASSWORD);
let visitors = 0;
/** Each from an address of its own, so that the limits don't mix. */
const visitor = () => new Browser(handleLogin, `198.51.100.${++visitors}`);

async function owner(): Promise<Browser> {
	const browser = visitor();
	assert.equal((await browser.go("/auth/sign-in", { username: "admin", password: PASSWORD })).status, 200);
	return browser;
}
const through = (browser: Browser, target: string, body?: unknown, headers?: Record<string, string>) => proxy(new NextRequest(browser.request(target, body, headers)));
const letThrough = (answer: Response) => answer.headers.get("x-middleware-next") === "1";
const errorOf = async (answer: Response) => ((await answer.json()) as { error: string }).error;

beforeEach(() => writeLogin({ version: 1, accounts: [{ id: "account-1", username: "admin", passwordHash, passkeys: [] }], sessions: [] }));

describe("when the login is on", () => {
	const production = { NODE_ENV: "production" };
	it("always in production, never silently off", () => {
		assert.deepEqual(loginMode({ NODE_ENV: "development" }), { state: "off" });
		assert.deepEqual(loginMode({ ...production, LH_LOGIN: "off" }), { state: "off" });
		assert.deepEqual(loginMode({ ...production, LH_PUBLIC_ORIGIN: ORIGIN }), { state: "on", origin: ORIGIN });
		assert.deepEqual(loginMode({ ...production, LH_PUBLIC_ORIGIN: "http://localhost:3000" }), { state: "on", origin: "http://localhost:3000" });
		for (const env of [{}, { LH_PUBLIC_ORIGIN: "http://learn.example.org" }, { LH_PUBLIC_ORIGIN: "learn.example.org" }, { LH_PUBLIC_ORIGIN: ORIGIN, LH_LOGIN: "no" }, { LH_ALLOWED_HOSTS: "learn.example.org" }]) {
			assert.equal(loginMode({ ...production, ...env }).state, "broken", JSON.stringify(env));
		}
	});

	it("serves nothing at all while the settings are broken", () => {
		delete process.env.LH_PUBLIC_ORIGIN;
		try {
			for (const target of ["/", "/api/chats", "/auth/sign-in", "/healthz"]) assert.equal(through(visitor(), target).status, 503, target);
		} finally { process.env.LH_PUBLIC_ORIGIN = ORIGIN; }
	});

	it("names what is missing for OIDC", () => {
		assert.equal(oidcSettings({}), undefined);
		assert.equal(typeof oidcSettings({ LH_OIDC_ISSUER: "https://id.example.org" }), "string");
		assert.equal(typeof oidcSettings({ LH_OIDC_ISSUER: "http://id.example.org", LH_OIDC_CLIENT_ID: "a", LH_OIDC_CLIENT_SECRET_FILE: "/b" }), "string");
	});
});

describe("the gate", () => {
	const routes = globSync("app/**/{route.ts,page.tsx}").map((each) => `/${path.dirname(each).slice(4)}`.replace(/^\/$/, "/").replace(/\[[^\]]+\]/g, "x"));

	it("closes every route of the app without a session, and opens it with one", async () => {
		assert.ok(routes.length > 60, `${routes.length} routes found`);
		const stranger = visitor(), signed = await owner();
		for (const route of [...routes, "/_next/static/chunks/a.js", "/fonts/a.woff2", "/not/there", "/authx", "/auth/", "/auth/x"]) {
			if (route.startsWith("/auth/") && route !== "/auth/" && route !== "/auth/x") continue;
			for (const body of [undefined, {}]) {
				const answer = through(stranger, route, body);
				assert.ok(!letThrough(answer) && [307, 401].includes(answer.status), `${body ? "POST" : "GET"} ${route}: ${answer.status}`);
				assert.ok(letThrough(through(signed, route, body)), `${route} with a session`);
			}
		}
	});

	it("sends pages to the sign-in page on the public address and answers the API with 401", async () => {
		const page = through(visitor(), "/chat/abc?prompt=hi");
		assert.equal(page.headers.get("location"), `${ORIGIN}/auth/sign-in?next=${encodeURIComponent("/chat/abc?prompt=hi")}`);
		const api = through(visitor(), "/api/chats");
		assert.equal(api.status, 401);
		assert.equal(api.headers.get("x-learnharness-login"), "required");
	});

	it("checks the login in the one route that skips proxy.ts", async () => {
		const route = createPluginDocumentRoute({ convertDocument: async () => new Response("converted") });
		const send = (browser: Browser) => route.POST(browser.request("/api/plugins/x/documents/markdown", {}), { params: Promise.resolve({ id: "x" }) });
		assert.equal((await send(visitor())).status, 401);
		assert.equal((await send(await owner())).status, 200);
	});

	it("refuses writes from other sites before it looks at the login", async () => {
		const signed = await owner();
		for (const target of ["/api/chats", "/auth/account/password", "/auth/sign-in", "/"]) {
			assert.equal(through(signed, target, {}, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }).status, 403, target);
		}
	});

	it("answers /healthz to everybody", async () => assert.equal(await through(visitor(), "/healthz").text(), "ok\n"));

	it("lets nobody in, and changes nothing, when login.json is damaged or gone", async () => {
		const signed = await owner();
		writeFileSync(file, "{ damaged");
		assert.equal(through(signed, "/api/chats").status, 500);
		assert.equal((await visitor().go("/auth/sign-in", { username: "admin", password: PASSWORD })).status, 500);
		await startLogin();
		assert.equal(readFileSync(file, "utf8"), "{ damaged");
		rmSync(file);
		assert.equal(through(signed, "/api/chats").status, 401);
	});
});

describe("first start", () => {
	it("creates one account, shows its password once and keeps the file private", async (test) => {
		rmSync(file);
		const log = test.mock.method(console, "log", () => {});
		await startLogin();
		const text = String(log.mock.calls[0]!.arguments[0]);
		const [, username, password] = /Username: (\S+) {2}Password: (\S+)/.exec(text)!;
		assert.equal(statSync(file).mode & 0o777, 0o600);
		assert.ok(!readFileSync(file, "utf8").includes(password!));
		assert.equal((await visitor().go("/auth/sign-in", { username, password })).status, 200);
		await startLogin();
		assert.equal(log.mock.callCount(), 1);
	});
});

describe("password", () => {
	it("says the same for a wrong password and an unknown name", async () => {
		const wrong = await visitor().go("/auth/sign-in", { username: "admin", password: "wrong" });
		const unknown = await visitor().go("/auth/sign-in", { username: "nobody", password: PASSWORD });
		assert.deepEqual([wrong.status, unknown.status], [401, 401]);
		assert.equal(await errorOf(wrong), await errorOf(unknown));
	});

	it("limits attempts per address, without locking anybody else out", async () => {
		const guesser = visitor();
		const statuses = [];
		for (let i = 0; i < 6; i++) statuses.push((await guesser.go("/auth/sign-in", { username: "admin", password: "x" })).status);
		assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429]);
		await owner();
	});

	it("computes only a few hashes at a time", async () => {
		const results = await Promise.allSettled(Array.from({ length: 14 }, () => verifyPassword("x", passwordHash)));
		assert.equal(results.filter((each) => each.status === "rejected" && each.reason instanceof TooBusy).length, 4);
		assert.equal(await verifyPassword(PASSWORD, passwordHash), true);
	});

	it("changing it signs out all other sessions", async () => {
		const here = await owner(), there = await owner();
		assert.equal((await here.go("/auth/account/password", { password: "short" })).status, 400);
		assert.equal((await here.go("/auth/account/password", { password: "another long password" })).status, 200);
		assert.ok(letThrough(through(here, "/api/chats")));
		assert.equal(through(there, "/api/chats").status, 401);
		assert.equal((await visitor().go("/auth/sign-in", { username: "admin", password: PASSWORD })).status, 401);
	});
});

describe("sessions", () => {
	const DAY = 86_400_000;
	it("cookie: bound to this host, hidden from scripts; the file holds only its hash", async () => {
		const browser = visitor();
		const answer = await browser.go("/auth/sign-in", { username: "admin", password: PASSWORD });
		assert.match(answer.headers.getSetCookie()[0]!, /^__Host-learnharness-session=[\w-]{43}; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax$/);
		assert.ok(!readFileSync(file, "utf8").includes(browser.cookies.get(SESSION_COOKIE)!));
	});

	it("ends after 14 days without use, and after 90 days in any case", async () => {
		const { headers } = (await owner()).request("/");
		const start = Date.now();
		assert.equal(signedIn(headers, start + 15 * DAY), undefined);
		for (let day = 10; day < 90; day += 10) assert.ok(signedIn(headers, start + day * DAY), `day ${day}`);
		assert.equal(signedIn(headers, start + 90 * DAY), undefined);
	});

	it("is replaced at every sign-in and gone after signing out", async () => {
		const browser = await owner();
		const old = browser.cookies.get(SESSION_COOKIE)!;
		await browser.go("/auth/sign-in", { username: "admin", password: PASSWORD });
		assert.notEqual(browser.cookies.get(SESSION_COOKIE), old);
		assert.equal(readLogin()!.sessions.length, 1);
		const kept = browser.request("/api/chats");
		await browser.go("/auth/account/sign-out", {});
		assert.equal(proxy(new NextRequest(kept)).status, 401);
	});

	it("signs out everywhere", async () => {
		const here = await owner(), there = await owner();
		await here.go("/auth/account/sign-out-everywhere", {});
		assert.equal(through(there, "/api/chats").status, 401);
	});

	it("changes to the login need a sign-in from the last ten minutes", async () => {
		const browser = await owner();
		changeLogin((record) => { record.sessions[0]!.signedInAt -= 11 * 60_000; });
		for (const action of ["password", "passkeys/options", "passkeys", "passkeys/remove", "passkeys/rename", "oidc/connect", "oidc/disconnect"]) {
			const answer = await browser.go(`/auth/account/${action}`, { password: "another long password" });
			assert.equal(answer.status, 403, action);
			assert.match(((await answer.json()) as { signIn: string }).signIn, /^\/auth\/sign-in\?again=1/);
		}
		assert.ok(letThrough(through(browser, "/api/chats")));
	});

	it("the account page and its actions refuse strangers themselves", async () => {
		assert.equal((await visitor().go("/auth/account")).status, 303);
		assert.equal((await visitor().go("/auth/account/password", { password: "another long password" })).status, 401);
	});
});

describe("security key", () => {
	const add = async (browser: Browser, key: SecurityKey) => {
		const options = await (await browser.go("/auth/account/passkeys/options", {})).json() as { challenge: string };
		return browser.go("/auth/account/passkeys", { name: "YubiKey", key: key.create(options) });
	};
	const use = async (browser: Browser, key: SecurityKey) => {
		const options = await (await browser.go("/auth/passkey/options", {})).json() as { challenge: string };
		return browser.go("/auth/passkey", key.get(options));
	};

	it("signs in without a username", async () => {
		const key = new SecurityKey();
		assert.equal((await add(await owner(), key)).status, 200);
		const browser = visitor();
		assert.equal((await use(browser, key)).status, 200);
		assert.ok(letThrough(through(browser, "/api/chats")));
	});

	it("asks the browser for a stored credential and a PIN", async () => {
		const options = await (await (await owner()).go("/auth/account/passkeys/options", {})).json() as { authenticatorSelection: object; rp: { id: string } };
		assert.partialDeepStrictEqual(options.authenticatorSelection, { residentKey: "required", userVerification: "required" });
		assert.equal(options.rp.id, "learn.example.org");
	});

	it("refuses a key that doesn't check a PIN, another site's key, an unknown key and a removed one", async () => {
		const signed = await owner();
		assert.equal((await add(signed, new SecurityKey({ checksPin: false }))).status, 400);
		assert.equal((await add(signed, new SecurityKey({ origin: "https://evil.example" }))).status, 400);
		assert.equal((await use(visitor(), new SecurityKey())).status, 401);
		const key = new SecurityKey();
		await add(signed, key);
		await signed.go("/auth/account/passkeys/remove", { id: key.id.toString("base64url") });
		assert.equal((await use(visitor(), key)).status, 401);
	});

	it("accepts each answer once, and only from the browser that asked", async () => {
		const key = new SecurityKey();
		await add(await owner(), key);
		const browser = visitor();
		const options = await (await browser.go("/auth/passkey/options", {})).json() as { challenge: string };
		const answer = key.get(options);
		assert.equal((await visitor().go("/auth/passkey", answer)).status, 401);
		const again = browser.request("/auth/passkey", answer);
		assert.equal((await browser.go("/auth/passkey", answer)).status, 200);
		assert.equal((await handleLogin(again)).status, 401);
	});
});

describe("OIDC", async () => {
	const provider = await startProvider();
	Object.assign(process.env, provider.env);
	after(() => provider.stop());
	beforeEach(() => { provider.spoil = {}; provider.subject = "user-1"; });

	const local = (address: string) => address.replace(ORIGIN, "");
	const connect = async (browser: Browser) => {
		const { go } = await (await browser.go("/auth/account/oidc/connect", {})).json() as { go: string };
		return browser.go(local(provider.approve(go)));
	};
	const signIn = async (browser: Browser, change = (callback: string) => callback) => {
		const start = await browser.go("/auth/oidc/start?next=/chat/new");
		return browser.go(change(local(provider.approve(start.headers.get("location")!))));
	};

	it("refuses a provider account nobody has connected", async () => {
		const browser = visitor();
		assert.equal((await signIn(browser)).status, 403);
		assert.equal(browser.cookies.has(SESSION_COOKIE), false);
	});

	it("once connected, signs in and goes to the page asked for", async () => {
		assert.equal((await connect(await owner())).headers.get("location"), "/auth/account");
		assert.deepEqual(readLogin()!.accounts[0]!.oidc, { issuer: provider.issuer, subject: "user-1", name: "mail@example.org" });
		const browser = visitor();
		const answer = await signIn(browser);
		assert.deepEqual([answer.status, answer.headers.get("location")], [303, "/chat/new"]);
		assert.ok(letThrough(through(browser, "/api/chats")));
	});

	it("goes by issuer and subject, not by name or e-mail address", async () => {
		await connect(await owner());
		provider.subject = "user-2"; // With the same name.
		assert.equal((await signIn(visitor())).status, 403);
	});

	it("refuses wrong state, nonce, issuer, audience, age and signature", async () => {
		await connect(await owner());
		assert.equal((await signIn(visitor(), (callback) => callback.replace(/state=[^&]+/, "state=other"))).status, 401);
		for (const spoil of [{ nonce: "other" }, { iss: "https://evil.example" }, { aud: "other" }, { exp: 1 }]) {
			provider.spoil = spoil;
			assert.equal((await signIn(visitor())).status, 401, JSON.stringify(spoil));
		}
		provider.spoil = {};
		const { signWith } = provider;
		provider.signWith = (await generateKeyPair("RS256")).privateKey;
		assert.equal((await signIn(visitor())).status, 401);
		provider.signWith = signWith;
		assert.equal((await signIn(visitor())).status, 303);
	});

	it("takes an answer only once, and only in the browser that started", async () => {
		await connect(await owner());
		const browser = visitor();
		const start = await browser.go("/auth/oidc/start");
		const callback = local(provider.approve(start.headers.get("location")!));
		assert.equal((await visitor().go(callback)).status, 401);
		assert.equal((await browser.go(callback)).status, 303);
		assert.equal((await browser.go(callback)).status, 401);
	});

	it("doesn't take the other ways down with it", async () => {
		process.env.LH_OIDC_ISSUER = "http://localhost:1";
		try {
			assert.equal((await visitor().go("/auth/oidc/start")).status, 502);
			await owner();
		} finally { process.env.LH_OIDC_ISSUER = provider.issuer; }
	});
});

describe("small parts", () => {
	it("follows only paths on this server", () => {
		for (const good of ["/", "/chat/new", "/chat/a?prompt=%0Ahi", "/auth/account"]) assert.equal(safeNext(good), good);
		for (const bad of ["//evil.example", "/\\evil.example", "/\t/evil.example", "https://evil.example", "", null, "/auth/oidc/start", "/auth/sign-in"]) assert.equal(safeNext(bad), "/", String(bad));
	});

	it("counts an IPv6 /64 as one address and all clients without one as one", () => {
		const key = (address?: string) => clientKey(new Headers(address ? { "x-real-ip": address } : {}));
		assert.equal(key("2001:db8::1"), key("2001:0db8:0:0:ffff::2"));
		assert.notEqual(key("2001:db8:0:1::1"), key("2001:db8:0:2::1"));
		assert.equal(key("::ffff:192.0.2.1"), "192.0.2.1");
		assert.equal(key(), key("nonsense"));
	});

	it("refills with time", () => {
		const limit = new Limit(10, 2);
		assert.deepEqual([limit.take("a", 0), limit.take("a", 0), limit.take("a", 0), limit.take("b", 0), limit.take("a", 6000), limit.take("a", 6000)], [true, true, false, true, true, false]);
	});
});
