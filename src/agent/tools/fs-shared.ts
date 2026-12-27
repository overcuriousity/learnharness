import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { AUTH_FILE, PATHS } from "../../../config.ts";

/**
 * Shared plumbing for the learner-filesystem tools (read / ls / find /
 * grep / the pdf reader) — sources v1 (2026-09-19): the agent locates and
 * reads the learner's files itself.
 *
 * Safety posture: READ-ONLY by construction — no shell-out, no
 * user-controlled process args, no mutation APIs anywhere here.
 *
 * THE LIBRARY SANDBOX (server fork): every path resolves inside
 * LH_LIBRARY_DIR and nowhere else. Relative paths and the default root
 * resolve against the library; absolute paths are accepted only when they
 * land inside it. Symlinks are followed with realpath and the RESULT must
 * stay inside the library; the data folder (LH_DATA_DIR) and the whole
 * folder holding LH_AUTH_FILE (API keys + subscription credentials) are
 * always refused. Unset or misconfigured (not an absolute directory, or
 * overlapping the data/auth folders) → the tools are not registered at
 * all (libraryRoot() === null) and resolution refuses as a second line.
 * Tree walks never follow symlinks (walkFiles), so they cannot leave the
 * library either. Inside the library, dotenv files (.env, .env.*) are
 * refused by name, as upstream does: resolution refuses them whether named
 * directly or reached through a symlink, and walks skip them.
 *
 * Ported behaviors (mirroring pi's dist/core/tools/{ls,find,grep}.js): the
 * schemas, descriptions, output formats, and truncation notices are copied
 * verbatim except where semantics differ (home default, no .gitignore —
 * replaced by hard noise exclusions).
 */

/** 50KB — pi's DEFAULT_MAX_BYTES, the output ceiling for every fs tool. */
export const MAX_OUTPUT_BYTES = 50 * 1024;
/** pi's grep line-truncation length (GREP_MAX_LINE_LENGTH). */
export const GREP_MAX_LINE_LENGTH = 500;
/** Wall-clock budget for tree walks (find/grep over a whole home dir). */
export const WALK_TIMEOUT_MS = 10_000;

/**
 * Directory names never entered during walks. node_modules/.git mirror pi's
 * fd/rg defaults; Library/.Trash are the home-root noise the user approved
 * (2026-09-19) — caches, app support, and the trash live under them.
 * Explicit paths (ls/read of ~/Library/…) are NOT filtered — only walks.
 */
const EXCLUDED_DIR_NAMES = new Set(["node_modules", ".git", "Library", ".Trash"]);

/** Upstream's dotenv denial (templates included: their names do not
 *  guarantee safe contents). Matched case-insensitively on the basename. */
const ENV_FILE = /^\.env(\..*)?$/i;

export function isEnvFile(p: string): boolean {
	return ENV_FILE.test(path.basename(p));
}

/** The shared prompt segment that describes the learner's files — composed
 *  only when the library (and so the file tools) is available. */
export const LEARNER_FILES_SEGMENT = "shared/30-learner-files.md";

/** The teacher's learner-images segment (show_image, visual's `image`):
 *  both read a library file, so it is composed only with a library too. */
export const LEARNER_IMAGES_SEGMENT = "teacher/55-images.md";

export interface LibraryRoot {
	/** LH_LIBRARY_DIR as configured (absolute, normalized) — for messages. */
	configured: string;
	/** Its realpath — the containment boundary. */
	real: string;
}

/** `child` equals `parent` or lies below it (both absolute, normalized). */
export function isInside(child: string, parent: string): boolean {
	return child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
}

/** realpath of the nearest existing ancestor + the not-yet-existing rest:
 *  a missing file still resolves to where it WOULD be, symlinks included. */
function realpathNearestSync(target: string): string {
	let current = path.resolve(target);
	const rest: string[] = [];
	for (;;) {
		try {
			return path.join(fsSync.realpathSync(/* turbopackIgnore: true */ current), ...rest);
		} catch {
			const parent = path.dirname(current);
			if (parent === current) return path.join(current, ...rest);
			rest.unshift(path.basename(current));
			current = parent;
		}
	}
}

async function realpathNearest(target: string): Promise<string> {
	let current = path.resolve(target);
	const rest: string[] = [];
	for (;;) {
		try {
			return path.join(await fs.realpath(/* turbopackIgnore: true */ current), ...rest);
		} catch {
			const parent = path.dirname(current);
			if (parent === current) return path.join(current, ...rest);
			rest.unshift(path.basename(current));
			current = parent;
		}
	}
}

/** The folders no file tool may ever read: the data folder and the folder
 *  holding the auth file (keys + subscription credential files). */
export function protectedRoots(): string[] {
	return [PATHS.data, path.dirname(AUTH_FILE)].map(realpathNearestSync);
}

const reportedProblems = new Set<string>();

/** The configured library, or null when unset/misconfigured (the file tools
 *  are then not registered). A misconfiguration is logged once. */
export function libraryRoot(env: Record<string, string | undefined> = process.env): LibraryRoot | null {
	const configured = env.LH_LIBRARY_DIR;
	if (!configured) return null;
	let problem: string | null = null;
	let real = "";
	if (!path.isAbsolute(configured)) {
		problem = "must be an absolute path";
	} else {
		try {
			real = fsSync.realpathSync(/* turbopackIgnore: true */ configured);
			if (!fsSync.statSync(/* turbopackIgnore: true */ real).isDirectory()) problem = "is not a directory";
		} catch {
			problem = "does not exist";
		}
	}
	if (!problem) {
		for (const root of protectedRoots()) {
			if (isInside(real, root) || isInside(root, real)) {
				problem = `overlaps a protected folder (${root})`;
				break;
			}
		}
	}
	if (problem) {
		if (!reportedProblems.has(problem)) {
			reportedProblems.add(problem);
			console.error(`[library] LH_LIBRARY_DIR ${problem} — the file tools are disabled.`);
		}
		return null;
	}
	return { configured: path.resolve(configured), real };
}

/** Resolve a tool path argument INSIDE the library (see the sandbox note
 *  above). Throws a model-readable error for anything outside it. */
export async function resolveLibraryPath(p?: string): Promise<string> {
	const root = libraryRoot();
	if (!root) throw new Error("No library folder is configured (LH_LIBRARY_DIR) — file tools are unavailable.");
	const requested = !p ? root.real : path.isAbsolute(p) ? path.resolve(p) : path.resolve(root.real, p);
	const real = await realpathNearest(requested);
	if (!isInside(real, root.real)) {
		throw new Error(`Path is outside the library folder (${root.configured}): ${p}`);
	}
	for (const blocked of protectedRoots()) {
		if (isInside(real, blocked)) throw new Error(`Path is not readable: ${p}`);
	}
	if (isEnvFile(requested) || isEnvFile(real)) {
		throw new Error(`Path is not readable: ${p} (environment files may hold secrets).`);
	}
	return real;
}

/** pi's formatSize idiom (50KB prints as "50.0KB"). */
export function formatSize(bytes: number): string {
	return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)}KB` : `${bytes}B`;
}

/** Cap output to MAX_OUTPUT_BYTES on whole lines, pi's truncateHead idiom. */
export function capOutput(lines: string[]): { content: string; truncated: boolean } {
	const out: string[] = [];
	for (const line of lines) {
		const candidate = [...out, line].join("\n");
		if (Buffer.byteLength(candidate, "utf-8") > MAX_OUTPUT_BYTES) {
			return { content: out.join("\n"), truncated: true };
		}
		out.push(line);
	}
	return { content: out.join("\n"), truncated: false };
}

/** Expand top-level brace alternatives: '*.{ts,tsx}' → ['*.ts', '*.tsx'].
 *  Nested braces are out of scope (pi's fd handles them; models rarely
 *  emit them — a non-expanding literal match is the graceful fallback). */
export function expandBraces(pattern: string): string[] {
	const open = pattern.indexOf("{");
	if (open === -1) return [pattern];
	const close = pattern.indexOf("}", open);
	if (close === -1) return [pattern];
	const before = pattern.slice(0, open);
	const after = pattern.slice(close + 1);
	const alts: string[] = [];
	for (const alt of pattern.slice(open + 1, close).split(",")) {
		alts.push(...expandBraces(before + alt + after));
	}
	return alts;
}

/** Glob → anchored RegExp. '*' stays within a segment, '**' crosses '/',
 *  '?' is one char, everything else literal. */
export function globToRegex(glob: string): RegExp {
	let re = "";
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i]!;
		if (c === "*") {
			if (glob[i + 1] === "*") {
				i++;
				if (glob[i + 1] === "/") {
					// Zero directories, or a prefix ending at a directory boundary.
					// A bare .* would also match "mynotes" for "**/notes".
					re += "(?:[\\s\\S]*/)?";
					i++;
				} else {
					re += "[\\s\\S]*";
				}
			} else {
				re += "[^/]*";
			}
		} else if (c === "?") {
			re += "[^/]";
		} else {
			re += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		}
	}
	return new RegExp(`^${re}$`);
}

/**
 * pi/fd's matching rule: a pattern with no slash matches against the
 * BASENAME at any depth; one with a slash matches the relative path, with
 * an implied leading "**-slash" prefix unless it is itself anchored (see
 * the code below — the literal sequence cannot appear in this comment
 * because it terminates block comments).
 */
export function matchGlob(relativePath: string, pattern: string): boolean {
	const posix = relativePath.split(path.sep).join("/");
	const basename = posix.split("/").pop() ?? posix;
	for (const alt of expandBraces(pattern)) {
		if (!alt.includes("/")) {
			if (globToRegex(alt).test(basename)) return true;
		} else {
			let effective = alt;
			if (!effective.startsWith("/") && !effective.startsWith("**/") && effective !== "**") {
				effective = `**/${effective}`;
			}
			if (effective.startsWith("/")) effective = effective.slice(1);
			if (globToRegex(effective).test(posix)) return true;
		}
	}
	return false;
}

/**
 * Depth-first walk under `root`, never entering EXCLUDED_DIR_NAMES and
 * skipping dotenv entries (isEnvFile).
 * `visit` receives absolute file paths; returning true STOPS the walk
 * (find's result limit). The deadline bounds a home-dir walk to
 * WALK_TIMEOUT_MS — partial results are the graceful degradation.
 */
export async function walkFiles(
	root: string,
	visit: (filePath: string) => boolean | Promise<boolean>,
	signal?: AbortSignal,
): Promise<{ timedOut: boolean; aborted: boolean }> {
	const deadline = Date.now() + WALK_TIMEOUT_MS;
	let timedOut = false;
	let aborted = false;
	if (signal?.aborted) return { timedOut: false, aborted: true };

	const walkDir = async (dir: string): Promise<boolean> => {
		if (Date.now() > deadline) {
			timedOut = true;
			return true; // stop
		}
		if (signal?.aborted) {
			aborted = true;
			return true; // stop — abort yields partial results, not a throw
		}
		let entries: import("node:fs").Dirent[];
		try {
			entries = await fs.readdir(dir, { withFileTypes: true });
		} catch {
			return false; // unreadable dir (permissions): skip, keep walking
		}
		for (const entry of entries) {
			if (Date.now() > deadline) {
				timedOut = true;
				return true;
			}
			if (signal?.aborted) {
				aborted = true;
				return true;
			}
			const full = path.join(dir, entry.name);
			if (isEnvFile(entry.name)) continue;
			if (entry.isDirectory()) {
				if (EXCLUDED_DIR_NAMES.has(entry.name)) continue;
				if (await walkDir(full)) return true;
			} else if (entry.isFile()) {
				if (await visit(full)) return true;
			}
			// symlinks/other: not followed (pi's fd doesn't follow either)
		}
		return false;
	};

	await walkDir(root);
	return { timedOut, aborted };
}

/** True if the first 8KB chunk contains a NUL byte — pi/rg's binary skip. */
export async function isBinaryFile(filePath: string): Promise<boolean> {
	const handle = await fs.open(filePath, "r");
	try {
		const buf = Buffer.alloc(8192);
		const { bytesRead } = await handle.read(buf, 0, 8192, 0);
		return buf.subarray(0, bytesRead).includes(0);
	} finally {
		await handle.close();
	}
}

/** pi's GREP_MAX_LINE_LENGTH line truncation (no mid-word care, hard cap). */
export function truncateGrepLine(line: string): { text: string; wasTruncated: boolean } {
	if (line.length <= GREP_MAX_LINE_LENGTH) return { text: line, wasTruncated: false };
	return { text: `${line.slice(0, GREP_MAX_LINE_LENGTH)}… [truncated]`, wasTruncated: true };
}
