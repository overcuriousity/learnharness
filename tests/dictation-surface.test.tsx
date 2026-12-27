/** The dictation surface renders only while the selected engine is usable, and
 * nothing contacts the token route (→ Deepgram) until the user starts dictating. */
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { DictationBar, useDictation } from "../components/dictation.tsx";
import { refreshDictationModel } from "../components/dictation-configured.ts";
import { selectedDictationEngine } from "../src/core/dictation.ts";
import type { DictationSettings } from "../src/core/settings.ts";
import { notifySettingsSaved } from "../components/settings-signal.ts";

const globals = globalThis as Record<string, unknown>;
let restore: (() => void) | undefined;
let dispose: (() => Promise<void>) | undefined;

async function fixture(deepgramPresent: boolean, dictation: DictationSettings = {}, keys: string[] = []) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const state = { present: deepgramPresent, dictation, keys, model: "missing", calls: [] as string[] };
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React, window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent,
		navigator: { userAgent: "", platform: "" },
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string) => {
			state.calls.push(url);
			if (url === "/api/keys") return Response.json({ keys: [{ id: "DEEPGRAM_API_KEY", present: state.present }, ...["OPENAI_API_KEY", "GROQ_API_KEY"].map(id => ({ id, present: state.keys.includes(id) }))] });
			if (url === "/api/settings") return Response.json({ settings: { version: 1, dictation: state.dictation }, dictationEngine: selectedDictationEngine(state.dictation.engine, state.present) });
			if (url === "/api/stt/local") return Response.json({ model: { state: state.model } });
			return Response.json({}, { status: 404 });
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	restore = () => {
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	};
	const { createRoot } = await import("react-dom/client");
	function Harness() {
		const dictation = useDictation({ append: () => {} });
		return <DictationBar dictation={dictation} />;
	}
	const root = createRoot(document.getElementById("root")!);
	await act(async () => { root.render(<Harness />); });
	// The caches are module-level: re-read for this fixture's server.
	await act(async () => { notifySettingsSaved("keys"); await new Promise(resolve => setTimeout(resolve, 5)); });
	dispose = async () => { await act(async () => { root.unmount(); }); };
	return { state, host: document.getElementById("root")! };
}

afterEach(async () => { await dispose?.(); restore?.(); dispose = undefined; restore = undefined; });

test("no Deepgram key: no Dictate button, and the shortcut does nothing", async () => {
	const f = await fixture(false);
	assert.equal(f.host.querySelector("[data-testid='dictation-toggle']"), null);
	await act(async () => { window.dispatchEvent(new CustomEvent("lh:kbd-toggle-dictation")); });
	assert.ok(!f.state.calls.includes("/api/stt/token"));
});

test("with a Deepgram key the button renders, and mounting never pre-mints a token", async () => {
	const f = await fixture(true);
	assert.ok(f.host.querySelector("[data-testid='dictation-toggle']"));
	assert.ok(f.state.calls.includes("/api/keys"));
	assert.ok(!f.state.calls.includes("/api/stt/token"), "no Deepgram token until the user dictates");
});

test("adding the key in Settings shows the button without a reload", async () => {
	const f = await fixture(false);
	assert.equal(f.host.querySelector("[data-testid='dictation-toggle']"), null);
	f.state.present = true;
	await act(async () => { notifySettingsSaved("keys"); await new Promise(resolve => setTimeout(resolve, 5)); });
	assert.ok(f.host.querySelector("[data-testid='dictation-toggle']"));
});

const URL_AND_MODEL = { customBaseUrl: "http://localhost:8000/v1", customModel: "whisper" };
for (const [name, dictation, keys, shown] of [
	["OpenAI without its key", { engine: "openai" }, ["GROQ_API_KEY"], false],
	["OpenAI with its key", { engine: "openai" }, ["OPENAI_API_KEY"], true],
	["Groq without its key", { engine: "groq" }, ["OPENAI_API_KEY"], false],
	["Groq with its key", { engine: "groq" }, ["GROQ_API_KEY"], true],
	["a custom server without a model", { engine: "custom", customBaseUrl: URL_AND_MODEL.customBaseUrl }, [], false],
	["a custom server with address and model", { engine: "custom", ...URL_AND_MODEL }, [], true],
	["other keys but no engine choice", {}, ["OPENAI_API_KEY", "GROQ_API_KEY"], false],
] as const satisfies readonly (readonly [string, DictationSettings, readonly string[], boolean])[]) {
	test(`${name}: the button is ${shown ? "shown" : "hidden"}`, async () => {
		const f = await fixture(false, dictation, [...keys]);
		assert.equal(Boolean(f.host.querySelector("[data-testid='dictation-toggle']")), shown);
		assert.ok(f.state.calls.every(url => ["/api/keys", "/api/settings"].includes(url)), "readiness reads same-origin state only");
	});
}

test("Parakeet: the button appears once the speech model is downloaded", async () => {
	const f = await fixture(false, { engine: "parakeet" });
	const shown = () => Boolean(f.host.querySelector("[data-testid='dictation-toggle']"));
	assert.equal(shown(), false);
	f.state.model = "ready";
	await act(async () => { await refreshDictationModel(); });
	assert.equal(shown(), true);
	f.state.model = "missing";
	await act(async () => { await refreshDictationModel(); });
	assert.equal(shown(), false, "removing the model hides it again");
});
