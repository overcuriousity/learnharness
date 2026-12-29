/** Sign-in at the user's own provider: code flow with PKCE, state and nonce. */
import fs from "node:fs";
import * as client from "openid-client";
import type { OidcSettings } from "./config.ts";

export const CALLBACK_PATH = "/auth/oidc/callback";

let discovered: { key: string; config: client.Configuration } | undefined;

/** The provider is asked for its addresses at the first sign-in, so the server starts without it. */
async function provider(settings: OidcSettings): Promise<client.Configuration> {
	const secret = fs.readFileSync(/* turbopackIgnore: true */ settings.secretFile, "utf8").trim();
	const key = JSON.stringify([settings, secret]);
	if (discovered?.key === key) return discovered.config;
	const issuer = new URL(settings.issuer);
	const insecure = issuer.protocol === "http:"; // Only localhost gets here with http.
	const metadata = (await client.discovery(issuer, settings.clientId, secret, undefined, {
		timeout: 10, execute: insecure ? [client.allowInsecureRequests] : [],
	})).serverMetadata();
	// Without a list the standard says "basic".
	const methods = metadata.token_endpoint_auth_methods_supported ?? ["client_secret_basic"];
	const how = methods.includes("client_secret_basic") || !methods.includes("client_secret_post") ? client.ClientSecretBasic(secret) : client.ClientSecretPost(secret);
	const config = new client.Configuration(metadata, settings.clientId, secret, how);
	config.timeout = 10;
	if (insecure) client.allowInsecureRequests(config);
	client.enableNonRepudiationChecks(config); // Check the ID token's signature too.
	discovered = { key, config };
	return config;
}

export interface OidcStep { state: string; nonce: string; verifier: string }

export async function startOidc(settings: OidcSettings, origin: string, again: boolean): Promise<{ url: string; step: OidcStep }> {
	const config = await provider(settings);
	const step = { state: client.randomState(), nonce: client.randomNonce(), verifier: client.randomPKCECodeVerifier() };
	const url = client.buildAuthorizationUrl(config, {
		redirect_uri: origin + CALLBACK_PATH,
		scope: "openid profile",
		state: step.state,
		nonce: step.nonce,
		code_challenge: await client.calculatePKCECodeChallenge(step.verifier),
		code_challenge_method: "S256",
		// To confirm a change, being signed in at the provider is not enough.
		...(again ? { prompt: "login" } : {}),
	});
	return { url: url.href, step };
}

export interface Identity { issuer: string; subject: string; name: string }

/** Throws when anything about the provider's answer is wrong. */
export async function finishOidc(settings: OidcSettings, origin: string, search: string, step: OidcStep): Promise<Identity> {
	const tokens = await client.authorizationCodeGrant(await provider(settings), new URL(origin + CALLBACK_PATH + search), {
		pkceCodeVerifier: step.verifier, expectedState: step.state, expectedNonce: step.nonce, idTokenExpected: true,
	});
	const claims = tokens.claims()!;
	const name = [claims.preferred_username, claims.name].find((each) => typeof each === "string" && each) as string | undefined;
	return { issuer: claims.iss, subject: claims.sub, name: name ?? claims.sub };
}
