/** Who is signed in: a random value in a cookie, its hash in login.json. */
import { createHash, randomBytes } from "node:crypto";
import { changeLogin, readLogin, type Account, type Session } from "./store.ts";

export const SESSION_COOKIE = "__Host-learnharness-session";
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const UNUSED_FOR = 14 * DAY, AT_MOST = 90 * DAY, FRESH_FOR = 10 * MINUTE;
/** Not every request has to write the file. */
const NOTE_USE_EVERY = 60 * MINUTE;

export const cookie = (name: string, value: string, seconds: number) =>
	`${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;

export function readCookie(headers: Headers, name: string): string | undefined {
	for (const part of (headers.get("cookie") ?? "").split(";")) {
		const [key, ...value] = part.trim().split("=");
		if (key === name) return value.join("=");
	}
}

const hashOf = (value: string) => createHash("sha256").update(value).digest("base64url");
const alive = (session: Session, now: number) => now - session.usedAt < UNUSED_FOR && now - session.signedInAt < AT_MOST;

export interface SignedIn { account: Account; session: Session; fresh: boolean }

export function signedIn(headers: Headers, now = Date.now()): SignedIn | undefined {
	const value = readCookie(headers, SESSION_COOKIE);
	if (!value) return;
	const hash = hashOf(value);
	const record = readLogin();
	const session = record?.sessions.find((each) => each.hash === hash);
	const account = record?.accounts.find((each) => each.id === session?.accountId);
	if (!session || !account || !alive(session, now)) return;
	if (now - session.usedAt > NOTE_USE_EVERY) {
		try {
			changeLogin((current) => {
				const used = current.sessions.find((each) => each.hash === hash);
				if (used) used.usedAt = now;
			});
		} catch (error) {
			console.error("[login] Could not note that a session is in use:", error);
		}
	}
	return { account, session, fresh: now - session.signedInAt < FRESH_FOR };
}

/** Starts a session in place of the one the browser had, and returns its cookie. */
export function startSession(accountId: string, headers: Headers, now = Date.now()): string {
	const value = randomBytes(32).toString("base64url");
	const old = readCookie(headers, SESSION_COOKIE);
	changeLogin((record) => {
		record.sessions = record.sessions.filter((each) => alive(each, now) && !(old && each.hash === hashOf(old)));
		record.sessions.push({ hash: hashOf(value), accountId, signedInAt: now, usedAt: now });
	});
	return cookie(SESSION_COOKIE, value, AT_MOST / 1000);
}

export function endSession(session: Session): void {
	changeLogin((record) => { record.sessions = record.sessions.filter((each) => each.hash !== session.hash); });
}
