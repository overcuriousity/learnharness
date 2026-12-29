/** A login set up in a throwaway folder, a security key and an OIDC provider, all made of software. Import before anything else. */
import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";

export const ORIGIN = "https://learn.example.org";
export const folder = mkdtempSync(path.join(tmpdir(), "lh-login-"));
for (const name of Object.keys(process.env)) if (name.startsWith("LH_")) delete process.env[name];
Object.assign(process.env, {
	NODE_ENV: "production", LH_PUBLIC_ORIGIN: ORIGIN, LH_AUTH_FILE: path.join(folder, "auth.json"), LH_DATA_DIR: path.join(folder, "data"),
});
after(() => rmSync(folder, { recursive: true, force: true }));

/** Keeps cookies like a browser and speaks to the login the way nginx passes it on. */
export class Browser {
	readonly cookies = new Map<string, string>();
	constructor(private readonly handle: (request: Request) => Promise<Response>, private readonly address = "192.0.2.1") {}

	request(target: string, body?: unknown, headers: Record<string, string> = {}): Request {
		return new Request(`http://127.0.0.1:3000${target}`, {
			method: body === undefined ? "GET" : "POST",
			body: body === undefined ? undefined : JSON.stringify(body),
			headers: {
				host: "learn.example.org", "x-real-ip": this.address,
				cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
				...(body === undefined ? {} : { "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin" }),
				...headers,
			},
		});
	}

	async go(target: string, body?: unknown): Promise<Response> {
		const answer = await this.handle(this.request(target, body));
		for (const line of answer.headers.getSetCookie()) {
			const [name, value] = line.split(";")[0]!.split("=") as [string, string];
			if (/Max-Age=0;/.test(line)) this.cookies.delete(name); else this.cookies.set(name, value);
		}
		return answer;
	}
}

// ---- A security key

const head = (major: number, length: number) =>
	length < 24 ? Buffer.from([major | length]) : length < 256 ? Buffer.from([major | 24, length]) : Buffer.from([major | 25, length >> 8, length & 255]);
const cbor = (value: unknown): Buffer => {
	if (typeof value === "number") return value >= 0 ? head(0, value) : head(0x20, -1 - value);
	if (typeof value === "string") return Buffer.concat([head(0x60, Buffer.byteLength(value)), Buffer.from(value)]);
	if (Buffer.isBuffer(value)) return Buffer.concat([head(0x40, value.length), value]);
	const entries = [...(value as Map<unknown, unknown>)];
	return Buffer.concat([head(0xa0, entries.length), ...entries.flatMap(([key, each]) => [cbor(key), cbor(each)])]);
};
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest();

export class SecurityKey {
	private readonly keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
	readonly id = randomBytes(32);
	private counter = 0;
	/** checksPin: false is a key that only needs a touch. */
	constructor(private readonly options: { checksPin?: boolean; origin?: string } = {}) {}

	private data(attested?: Buffer): Buffer {
		const count = Buffer.alloc(4);
		count.writeUInt32BE(++this.counter);
		const flags = 1 | (this.options.checksPin === false ? 0 : 4) | (attested ? 0x40 : 0);
		return Buffer.concat([sha256(new URL(this.options.origin ?? ORIGIN).hostname), Buffer.from([flags]), count, attested ?? Buffer.alloc(0)]);
	}

	private client(type: string, challenge: string): Buffer {
		return Buffer.from(JSON.stringify({ type, challenge, origin: this.options.origin ?? ORIGIN, crossOrigin: false }));
	}

	private answer(response: Record<string, Buffer>) {
		const id = this.id.toString("base64url");
		return { id, rawId: id, type: "public-key", clientExtensionResults: {}, response: Object.fromEntries(Object.entries(response).map(([name, bytes]) => [name, bytes.toString("base64url")])) };
	}

	create({ challenge }: { challenge: string }) {
		const { x, y } = this.keys.publicKey.export({ format: "jwk" });
		const publicKey = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(x!, "base64url")], [-3, Buffer.from(y!, "base64url")]]));
		const attested = Buffer.concat([Buffer.alloc(16), Buffer.from([0, this.id.length]), this.id, publicKey]);
		return this.answer({
			clientDataJSON: this.client("webauthn.create", challenge),
			attestationObject: cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", this.data(attested)]])),
		});
	}

	get({ challenge }: { challenge: string }) {
		const clientDataJSON = this.client("webauthn.get", challenge), authenticatorData = this.data();
		const signature = createSign("sha256").update(Buffer.concat([authenticatorData, sha256(clientDataJSON)])).sign(this.keys.privateKey);
		return this.answer({ clientDataJSON, authenticatorData, signature });
	}
}

// ---- An OIDC provider. `spoil` changes the claims of the next ID token, `signWith` its key.

export async function startProvider() {
	const { publicKey, privateKey } = await generateKeyPair("RS256");
	const jwk: JWK = { ...(await exportJWK(publicKey)), kid: "one", alg: "RS256", use: "sig" };
	const codes = new Map<string, { nonce: string; challenge: string }>();
	const provider = { approve: (_: string): string => "", issuer: "", subject: "user-1", spoil: {} as Record<string, unknown>, signWith: privateKey, tokenRequests: 0, stop: () => server.close() };
	const server = createServer(async (request, response) => {
		const url = new URL(request.url!, provider.issuer);
		const send = (body: object, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
		if (url.pathname === "/.well-known/openid-configuration") {
			return void send({
				issuer: provider.issuer, authorization_endpoint: `${provider.issuer}/authorize`, token_endpoint: `${provider.issuer}/token`, jwks_uri: `${provider.issuer}/jwks`,
				response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"],
			});
		}
		if (url.pathname === "/jwks") return void send({ keys: [jwk] });
		if (url.pathname === "/authorize") return void response.writeHead(302, { location: provider.approve(url.href) }).end();
		let body = "";
		for await (const chunk of request) body += chunk;
		const form = new URLSearchParams(body);
		const code = codes.get(form.get("code") ?? "");
		provider.tokenRequests++;
		codes.delete(form.get("code") ?? "");
		// Both halves are form-encoded first (RFC 6749, 2.3.1).
		const known = decodeURIComponent(Buffer.from(request.headers.authorization?.replace("Basic ", "") ?? "", "base64").toString()) === "learnharness:oidc-secret";
		if (!code || !known || createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") !== code.challenge) return void send({ error: "invalid_grant" }, 400);
		const claims = { iss: provider.issuer, aud: "learnharness", sub: provider.subject, nonce: code.nonce, preferred_username: "mail@example.org", iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, ...provider.spoil };
		const token = await new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "one" }).sign(provider.signWith);
		send({ access_token: "unused", token_type: "Bearer", expires_in: 300, id_token: token });
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	provider.issuer = `http://localhost:${(server.address() as AddressInfo).port}`;
	const secretFile = path.join(folder, "oidc-secret");
	writeFileSync(secretFile, "oidc-secret\n");
	const env = { LH_OIDC_ISSUER: provider.issuer, LH_OIDC_CLIENT_ID: "learnharness", LH_OIDC_CLIENT_SECRET_FILE: secretFile };
	return Object.assign(provider, {
		env,
		/** What the provider's own sign-in page does at the end: the address it sends the browser to. */
		approve(authorization: string): string {
			const { searchParams: asked } = new URL(authorization);
			const code = randomBytes(8).toString("hex");
			codes.set(code, { nonce: asked.get("nonce")!, challenge: asked.get("code_challenge")! });
			const back = new URL(asked.get("redirect_uri")!);
			back.search = new URLSearchParams({ code, state: asked.get("state")! }).toString();
			return back.href;
		},
	});
}
