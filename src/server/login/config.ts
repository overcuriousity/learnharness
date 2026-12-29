/** Whether this server asks for a login, and on which address. */
import { configuredPublicOrigin } from "../desktop-access.ts";

export type Env = Record<string, string | undefined>;

export type LoginMode =
	| { state: "off" }
	| { state: "on"; origin: string }
	/** Nothing is served until this is fixed: an exposed server must never stay open by accident. */
	| { state: "broken"; reason: string };

export function loginMode(env: Env = process.env): LoginMode {
	if (env.NODE_ENV !== "production") return { state: "off" };
	if (env.LH_LOGIN === "off") return { state: "off" };
	if (env.LH_LOGIN) return { state: "broken", reason: 'LH_LOGIN can only be "off". Remove it to keep the login.' };
	const origin = configuredPublicOrigin(env.LH_PUBLIC_ORIGIN ?? "");
	const url = origin ? new URL(origin) : undefined;
	if (!origin || !url || (url.protocol !== "https:" && url.hostname !== "localhost")) {
		return {
			state: "broken",
			reason: "The login needs LH_PUBLIC_ORIGIN, the https:// address you open in the browser, e.g. https://learn.example.org. If something else already protects this server, set LH_LOGIN=off.",
		};
	}
	return { state: "on", origin };
}

export interface OidcSettings { issuer: string; clientId: string; secretFile: string; name: string }

/** Undefined when OIDC isn't set up at all; a string says what is wrong with it. */
export function oidcSettings(env: Env = process.env): OidcSettings | string | undefined {
	const { LH_OIDC_ISSUER: issuer, LH_OIDC_CLIENT_ID: clientId, LH_OIDC_CLIENT_SECRET_FILE: secretFile } = env;
	if (!issuer && !clientId && !secretFile) return;
	if (!issuer || !clientId || !secretFile) return "Set all of LH_OIDC_ISSUER, LH_OIDC_CLIENT_ID and LH_OIDC_CLIENT_SECRET_FILE.";
	if (!URL.canParse(issuer)) return "LH_OIDC_ISSUER is not an address.";
	const { protocol, hostname } = new URL(issuer);
	if (protocol !== "https:" && hostname !== "localhost") return "LH_OIDC_ISSUER must start with https://.";
	return { issuer, clientId, secretFile, name: env.LH_OIDC_NAME || "Sign in with SSO" };
}

/** Only paths on this server are followed after a sign-in. Browsers drop tabs and newlines and read
 * "\" as "/", so any of those could turn a path into the address of another host. */
export function safeNext(next: unknown): string {
	const local = typeof next === "string" && /^\/(?!\/)[^\\\u0000-\u0020\u007f]*$/.test(next);
	return local && !/^\/auth(\/(?!account$)|$)/.test(next) ? next : "/";
}
