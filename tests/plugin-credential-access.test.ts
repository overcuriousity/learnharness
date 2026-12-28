/**
 * Agent file tools must not open plugin secrets: credentials.json (and its
 * atomic-write temp) inside core-plugin-data/<id> or plugins/<id>/data.
 * Server fork: plugin data lives in the data folder, which the file tools
 * refuse as a whole, also through a symlink placed in the library.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { TEST_LIBRARY } from "./helpers/library.ts";

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-credentials-")));
process.env.LH_DATA_DIR = DATA;

// Import AFTER the env redirect.
const { libraryRoot, resolveLibraryPath, walkFiles } = await import("../src/agent/tools/fs-shared.ts");

after(() => {
	fs.rmSync(DATA, { recursive: true, force: true });
});

const TEMP = ".credentials.json-0b5c1e8a-3f2d-4c6b-9a1e-7d4f2b8c6e10.tmp";
const core = path.join(DATA, "core-plugin-data", "listening");
const community = path.join(DATA, "plugins", "some-plugin", "data");

describe("plugin credential files", () => {
	it("refuses every plugin data file, directly and through a library symlink", async () => {
		for (const [index, directory] of [core, community].entries()) {
			fs.mkdirSync(directory, { recursive: true });
			const link = path.join(TEST_LIBRARY, `alias-${index}`);
			fs.symlinkSync(directory, link);
			for (const name of ["credentials.json", TEMP, "settings.json"]) {
				fs.writeFileSync(path.join(directory, name), "{}"); // inert placeholder, not a credential
				await assert.rejects(async () => resolveLibraryPath(path.join(directory, name)), /outside the library folder/);
				await assert.rejects(async () => resolveLibraryPath(path.join(link, name)), /outside the library folder/);
			}
		}
	});

	it("never walks into plugin data through a library symlink", async () => {
		fs.writeFileSync(path.join(TEST_LIBRARY, "notes.txt"), "ordinary");
		const visited: string[] = [];
		await walkFiles(TEST_LIBRARY, (file) => { visited.push(file); return false; });
		assert.deepEqual(visited, [path.join(TEST_LIBRARY, "notes.txt")]);
	});

	it("refuses the data folder itself as a library", () => {
		assert.equal(libraryRoot({ LH_LIBRARY_DIR: DATA }), null);
		assert.equal(libraryRoot({ LH_LIBRARY_DIR: community }), null);
	});
});
