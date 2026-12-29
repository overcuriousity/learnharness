/** What a sign-in needs to remember between its two steps. Usable once, for ten minutes. */
import { randomBytes } from "node:crypto";
import { cookie, readCookie } from "./sessions.ts";

export type Pending =
	| { kind: "passkey-sign-in"; challenge: string }
	| { kind: "passkey-add"; challenge: string; accountId: string }
	| { kind: "oidc"; state: string; nonce: string; verifier: string; next: string; connectTo?: string };

const COOKIE = "__Host-learnharness-step";
const SECONDS = 600, MAX = 1000;
const steps = new Map<string, { pending: Pending; until: number }>();

/** Returns the cookie that belongs to this step. */
export function remember(pending: Pending, now = Date.now()): string {
	for (const [id, step] of steps) if (step.until < now || steps.size >= MAX) steps.delete(id); else break;
	const id = randomBytes(32).toString("base64url");
	steps.set(id, { pending, until: now + SECONDS * 1000 });
	return cookie(COOKIE, id, SECONDS);
}

export function recall<K extends Pending["kind"]>(headers: Headers, kind: K, now = Date.now()): Extract<Pending, { kind: K }> | undefined {
	const id = readCookie(headers, COOKIE);
	const step = id ? steps.get(id) : undefined;
	if (!id || !step) return;
	steps.delete(id);
	if (step.until < now || step.pending.kind !== kind) return;
	return step.pending as Extract<Pending, { kind: K }>;
}
