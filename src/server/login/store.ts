/**
 * login.json beside auth.json: accounts and sessions. The file is the only
 * truth, because Next may run proxy.ts and the routes as separate copies of
 * this module; it is read again whenever it has changed.
 */
import fs from "node:fs";
import path from "node:path";
import { AUTH_FILE } from "../../../config.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";

export interface Passkey {
	id: string;
	name: string;
	/** base64url */
	publicKey: string;
	counter: number;
	transports?: string[];
	createdAt: number;
	usedAt?: number;
}

export interface Account {
	id: string;
	username: string;
	passwordHash: string;
	passkeys: Passkey[];
	oidc?: { issuer: string; subject: string; name: string };
}

export interface Session {
	/** SHA-256 of the cookie's value; the value itself is never stored. */
	hash: string;
	accountId: string;
	signedInAt: number;
	usedAt: number;
}

export interface LoginRecord { version: 1; accounts: Account[]; sessions: Session[] }

export const loginFile = () => path.join(/* turbopackIgnore: true */ path.dirname(AUTH_FILE), "login.json");

let cached: { stamp: string; record: LoginRecord } | undefined;

/** Undefined when there is no file yet. Throws when it can't be used, which refuses every login. */
export function readLogin(): LoginRecord | undefined {
	const file = loginFile();
	const stat = fs.statSync(/* turbopackIgnore: true */ file, { throwIfNoEntry: false, bigint: true });
	if (!stat) return;
	const stamp = `${stat.ino}:${stat.mtimeNs}:${stat.size}`;
	if (cached?.stamp !== stamp) {
		const record = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")) as LoginRecord;
		if (record?.version !== 1 || !Array.isArray(record.accounts) || !Array.isArray(record.sessions)) throw new Error("login.json is damaged");
		cached = { stamp, record };
	}
	return structuredClone(cached.record);
}

export function writeLogin(record: LoginRecord): void {
	fs.mkdirSync(path.dirname(loginFile()), { recursive: true });
	writeFileAtomicSync(loginFile(), `${JSON.stringify(record, null, "\t")}\n`, { mode: 0o600 });
}

/** Changes the record in one go, without anything in between. */
export function changeLogin<T>(change: (record: LoginRecord) => T): T {
	const record = readLogin();
	if (!record) throw new Error("login.json is missing");
	const result = change(record);
	writeLogin(record);
	return result;
}

export function changeAccount<T>(id: string, change: (account: Account, record: LoginRecord) => T): T {
	return changeLogin((record) => {
		const account = record.accounts.find((each) => each.id === id);
		if (!account) throw new Error("This account is gone");
		return change(account, record);
	});
}
