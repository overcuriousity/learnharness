"use client";

import { useEffect, useSyncExternalStore } from "react";
import { DICTATION_ENGINES, type LocalSttStatus } from "@/src/core";
import { useDictationLanguage } from "@/components/dictation-preference";
import { onSettingsSaved } from "@/components/settings-signal";

/* Server fork: the dictation surface renders only while the selected engine
 * is usable. Readiness comes from same-origin state (key presence, saved
 * endpoint, local model status); no transcription provider is contacted. */
type Readiness = { keys: ReadonlySet<string>; parakeet: boolean };
const EMPTY: Readiness = { keys: new Set(), parakeet: false };
const MODEL_POLL_MS = 3000;

let readiness = EMPTY;
let watchingModel = false;
let modelRevision = 0;
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let stopSignals: (() => void) | undefined;
const listeners = new Set<() => void>();

function publish(patch: Partial<Readiness>) {
	readiness = { ...readiness, ...patch };
	for (const listener of listeners) listener();
}

async function loadKeys(): Promise<void> {
	try {
		const res = await fetch("/api/keys");
		const body = (await res.json()) as { keys?: Array<{ id: string; present: boolean }> };
		publish({ keys: new Set(body.keys?.filter((key) => key.present).map((key) => key.id)) });
	} catch {
		publish({ keys: EMPTY.keys });
	}
}

/** Re-read the on-device model state; follows a running download to its end. */
export async function refreshDictationModel(): Promise<void> {
	clearTimeout(pollTimer);
	if (!watchingModel) return;
	const revision = ++modelRevision;
	let state: string | undefined;
	try {
		const res = await fetch("/api/stt/local");
		if (res.ok) state = ((await res.json()) as LocalSttStatus).model.state;
	} catch { /* unreadable status = not usable */ }
	if (revision !== modelRevision) return;
	publish({ parakeet: state === "ready" });
	if (state === "downloading" && listeners.size > 0) pollTimer = setTimeout(() => void refreshDictationModel(), MODEL_POLL_MS);
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	if (listeners.size === 1) {
		stopSignals = onSettingsSaved((section) => { if (section === "keys") void loadKeys(); });
		void loadKeys();
	}
	return () => {
		listeners.delete(listener);
		if (listeners.size > 0) return;
		stopSignals?.();
		stopSignals = undefined;
		watchingModel = false;
		clearTimeout(pollTimer);
	};
}

export function useDictationConfigured(): boolean {
	const { selectedEngine, section } = useDictationLanguage();
	const { keys, parakeet } = useSyncExternalStore(subscribe, () => readiness, () => EMPTY);
	useEffect(() => {
		if (selectedEngine !== "parakeet" || watchingModel) return;
		watchingModel = true;
		void refreshDictationModel();
	}, [selectedEngine]);
	if (!selectedEngine) return false;
	if (selectedEngine === "parakeet") return parakeet;
	if (selectedEngine === "custom") return Boolean(section?.customBaseUrl && section.customModel);
	const engine = DICTATION_ENGINES.find(({ id }) => id === selectedEngine);
	return engine !== undefined && "keyId" in engine && keys.has(engine.keyId);
}
