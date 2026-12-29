/** argon2id hashes in the usual text form, a few at a time. */
import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

export const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 1024;

// OWASP's minimum for argon2id.
const MEMORY = 19456, PASSES = 2, PARALLELISM = 1, TAG_LENGTH = 32;

const derive = (password: string, nonce: Buffer, memory: number, passes: number, parallelism: number, tagLength: number) => {
	if (typeof argon2 !== "function") throw new Error("The login needs Node.js 24.7 or newer.");
	return promisify(argon2)("argon2id", { message: password.normalize("NFC"), nonce, memory, passes, parallelism, tagLength });
};

export class TooBusy extends Error {}

const AT_ONCE = 2, MAX_WAITING = 8;
let running = 0;
const waiting: (() => void)[] = [];

/** Every hash costs memory and time; a flood of attempts must not take the server down. */
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
	if (running >= AT_ONCE) {
		if (waiting.length >= MAX_WAITING) throw new TooBusy();
		await new Promise<void>((resolve) => waiting.push(resolve));
	} else running++;
	try {
		return await work();
	} finally {
		// The place goes straight to the next in line.
		const next = waiting.shift();
		if (next) next(); else running--;
	}
}

const text = (bytes: Buffer) => bytes.toString("base64").replace(/=+$/, "");

export async function hashPassword(password: string): Promise<string> {
	const nonce = randomBytes(16);
	const tag = await inTurn(() => derive(password, nonce, MEMORY, PASSES, PARALLELISM, TAG_LENGTH));
	return `$argon2id$v=19$m=${MEMORY},t=${PASSES},p=${PARALLELISM}$${text(nonce)}$${text(tag)}`;
}

const nobody = `$argon2id$v=19$m=${MEMORY},t=${PASSES},p=${PARALLELISM}$${text(randomBytes(16))}$${text(randomBytes(TAG_LENGTH))}`;

/** Without a hash this takes just as long and says no, so unknown usernames don't stand out. */
export async function verifyPassword(password: string, stored: string | undefined): Promise<boolean> {
	if (password.length > MAX_PASSWORD_LENGTH) return false;
	const match = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([^$]+)\$([^$]+)$/.exec(stored ?? nobody);
	if (!match) throw new Error("login.json holds a damaged password hash");
	const wanted = Buffer.from(match[5]!, "base64");
	const tag = await inTurn(() => derive(password, Buffer.from(match[4]!, "base64"), Number(match[1]), Number(match[2]), Number(match[3]), wanted.length));
	return timingSafeEqual(tag, wanted) && stored !== undefined;
}

/** What is wrong with a new password, if anything. */
export function passwordProblem(password: string): string | undefined {
	if (password.length < MIN_PASSWORD_LENGTH) return `The new password needs at least ${MIN_PASSWORD_LENGTH} characters.`;
	if (password.length > MAX_PASSWORD_LENGTH) return "The new password is too long.";
}

export const randomPassword = () => randomBytes(15).toString("base64url");
