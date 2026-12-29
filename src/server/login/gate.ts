/** The login in front of everything. What is open is named here; all the rest is closed. */
import { apiRequestRefusal } from "../desktop-access.ts";
import { loginMode, safeNext, type Env } from "./config.ts";
import { signedIn } from "./sessions.ts";

/** Everything needed to sign in. The account page and its actions check the login again themselves. */
const OPEN = new Set([
	"/auth/sign-in", "/auth/style.css", "/auth/login.js",
	"/auth/passkey/options", "/auth/passkey", "/auth/oidc/start", "/auth/oidc/callback",
]);

/** Tells the page that the login is missing, not one of the many other things a 401 can mean. */
export const LOGIN_HEADER = "x-learnharness-login";

const plain = (text: string, status: number) =>
	new Response(`${text}\n`, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
const refused = (error: string, status: number, headers?: Record<string, string>) =>
	Response.json({ error }, { status, headers: { "Cache-Control": "no-store", ...headers } });

const under = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/** Undefined lets the request through. */
export function gate(request: Request, env: Env = process.env): Response | undefined {
	const { pathname, search } = new URL(request.url);
	const mode = loginMode(env);
	if (mode.state === "broken") return plain(mode.reason, 503);
	if (mode.state === "on" && pathname === "/healthz") return plain("ok", 200);
	// With a login, pages answer writes only from this site as well.
	if (mode.state === "on" ? under(pathname, "/api") || under(pathname, "/auth") || !["GET", "HEAD"].includes(request.method) : under(pathname, "/api")) {
		const refusal = apiRequestRefusal(request, env);
		if (refusal) return refused(refusal, 403);
	}
	if (mode.state === "off" || OPEN.has(pathname)) return;
	const missing = loginRefusal(request, env);
	if (!missing) return;
	const page = ["GET", "HEAD"].includes(request.method) && !under(pathname, "/api") && !under(pathname, "/_next") && missing.status === 401;
	if (!page) return missing;
	const next = safeNext(pathname + search);
	return new Response(null, {
		status: 307,
		headers: { Location: `${mode.origin}/auth/sign-in${next === "/" ? "" : `?next=${encodeURIComponent(next)}`}`, "Cache-Control": "no-store" },
	});
}

/** The login alone, for the one route that proxy.ts never sees. */
export function loginRefusal(request: Request, env: Env = process.env): Response | undefined {
	const mode = loginMode(env);
	if (mode.state === "off") return;
	if (mode.state === "broken") return plain(mode.reason, 503);
	try {
		if (signedIn(request.headers)) return;
	} catch (error) {
		console.error("[login] login.json can't be used, so nobody gets in:", error);
		return refused("The login can't be checked. The server's log says why.", 500);
	}
	return refused("Sign in first.", 401, { [LOGIN_HEADER]: "required" });
}
