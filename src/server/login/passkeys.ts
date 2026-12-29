/** Security keys. They sign in without a username, and only after checking a PIN or fingerprint. */
import {
	generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
	type AuthenticationResponseJSON, type AuthenticatorTransport, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { changeAccount, readLogin, type Account } from "./store.ts";

const rpID = (origin: string) => new URL(origin).hostname;

export const addOptions = (origin: string, account: Account) => generateRegistrationOptions({
	rpName: "LearnHarness",
	rpID: rpID(origin),
	userName: account.username,
	userID: new TextEncoder().encode(account.id),
	attestationType: "none",
	excludeCredentials: account.passkeys.map(({ id }) => ({ id })),
	authenticatorSelection: { residentKey: "required", userVerification: "required" },
});

export async function addPasskey(origin: string, accountId: string, challenge: string, response: RegistrationResponseJSON, name: string): Promise<boolean> {
	const { verified, registrationInfo } = await verifyRegistrationResponse({
		response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID(origin), requireUserVerification: true,
	});
	if (!verified) return false;
	const { id, publicKey, counter, transports } = registrationInfo.credential;
	return changeAccount(accountId, (account, record) => {
		if (record.accounts.some((each) => each.passkeys.some((key) => key.id === id))) return false;
		account.passkeys.push({ id, name, publicKey: Buffer.from(publicKey).toString("base64url"), counter, transports, createdAt: Date.now() });
		return true;
	});
}

export const signInOptions = (origin: string) => generateAuthenticationOptions({ rpID: rpID(origin), userVerification: "required" });

/** The account the key belongs to, or undefined. */
export async function checkPasskey(origin: string, challenge: string, response: AuthenticationResponseJSON): Promise<string | undefined> {
	const account = readLogin()?.accounts.find((each) => each.passkeys.some((key) => key.id === response.id));
	const key = account?.passkeys.find((each) => each.id === response.id);
	if (!account || !key) return;
	const { verified, authenticationInfo } = await verifyAuthenticationResponse({
		response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID(origin), requireUserVerification: true,
		credential: {
			id: key.id, publicKey: new Uint8Array(Buffer.from(key.publicKey, "base64url")), counter: key.counter,
			transports: key.transports as AuthenticatorTransport[] | undefined,
		},
	});
	if (!verified) return;
	return changeAccount(account.id, (current) => {
		const used = current.passkeys.find((each) => each.id === key.id);
		if (!used) return; // Removed in the meantime.
		used.counter = authenticationInfo.newCounter;
		used.usedAt = Date.now();
		return current.id;
	});
}
