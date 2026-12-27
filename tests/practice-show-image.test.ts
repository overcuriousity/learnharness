import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { createCanvas } from "@napi-rs/canvas";
import type { ImageSnapshot, ShowImageDetails } from "../src/core/contracts.ts";

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "lh-practice-show-image-")));
const allowedDir = path.join(root, "allowed");
const authFile = path.join(root, "private", "auth.json");
const outsideDir = path.join(root, "outside");
const priorAuth = process.env.LH_AUTH_FILE;
const priorLibrary = process.env.LH_LIBRARY_DIR;
process.env.LH_AUTH_FILE = authFile;

await fs.mkdir(allowedDir, { recursive: true });
await fs.mkdir(outsideDir, { recursive: true });
await fs.mkdir(path.dirname(authFile), { recursive: true });

const png = createCanvas(32, 24).toBuffer("image/png");
const allowedImage = path.join(allowedDir, "diagram.png");
await fs.writeFile(allowedImage, png);
const outsideImage = path.join(outsideDir, "private.png");
await fs.writeFile(outsideImage, png);
await fs.symlink(outsideImage, path.join(allowedDir, "alias.png"));
await fs.writeFile(authFile, JSON.stringify({ synthetic: "token" }));

const { practiceTools } = await import("../src/agent/tools/practice.ts");
const { createShowImageTool } = await import("../src/agent/tools/show-image.ts");

// Server fork: the library folder is the only boundary.
beforeEach(() => { process.env.LH_LIBRARY_DIR = allowedDir; });

after(async () => {
	if (priorLibrary === undefined) delete process.env.LH_LIBRARY_DIR;
	else process.env.LH_LIBRARY_DIR = priorLibrary;
	if (priorAuth === undefined) delete process.env.LH_AUTH_FILE;
	else process.env.LH_AUTH_FILE = priorAuth;
	await fs.rm(root, { recursive: true, force: true });
});

describe("practice show_image tool", () => {
	it("registers show_image when chatStore provides saveImageSnapshot and persists allowed local images", async () => {
		const saved = new Map<string, ImageSnapshot>();
		const tools = practiceTools({
			chatId: "practice_1",
			chatStore: {
				getChat: () => ({ messages: [], kind: "practice" }),
				saveImageSnapshot(chatId, snapshotId, snapshot) {
					assert.equal(chatId, "practice_1");
					saved.set(snapshotId, snapshot);
				},
			},
		});

		assert.ok(tools.show_image, "practiceTools should expose show_image when saveImageSnapshot is available");
		const result = await tools.show_image.execute!("call_1", {
			path: allowedImage,
			caption: "Reference diagram",
		});
		const details = result.details as ShowImageDetails;
		assert.ok(details.snapshotId);
		assert.equal(details.caption, "Reference diagram");
		assert.equal(details.width, 32);
		assert.equal(details.height, 24);
		assert.equal(saved.size, 1);
		assert.ok(saved.has(details.snapshotId));
	});

	it("rejects images outside the library, symlinks included, and refuses auth.json", async () => {
		const saved = new Map<string, ImageSnapshot>();
		const tools = practiceTools({
			chatId: "practice_2",
			chatStore: {
				getChat: () => ({ messages: [], kind: "practice" }),
				saveImageSnapshot(_chatId, snapshotId, snapshot) {
					saved.set(snapshotId, snapshot);
				},
			},
		});

		assert.ok(tools.show_image, "practiceTools should expose show_image when saveImageSnapshot is available");
		const showImage = tools.show_image;

		for (const denied of [outsideImage, path.join(allowedDir, "alias.png"), authFile]) {
			await assert.rejects(() => showImage.execute!("call_2", { path: denied }), /outside the library folder/i);
		}
		assert.equal(saved.size, 0);
	});

	it("is not registered without a library folder", () => {
		delete process.env.LH_LIBRARY_DIR;
		const tools = practiceTools({
			chatId: "practice_no_library",
			chatStore: { getChat: () => ({ messages: [], kind: "practice" }), saveImageSnapshot: () => {} },
		});
		assert.equal("show_image" in tools, false);
	});

	it("omits show_image for backwards compatibility when chatStore lacks saveImageSnapshot", () => {
		const tools = practiceTools({
			chatId: "practice_legacy",
			chatStore: {
				getChat: () => ({ messages: [], kind: "practice" }),
			},
		});
		assert.equal("show_image" in tools, false);
	});

	it("omits dead visual reference in Practice show_image while keeping it in Teacher show_image", () => {
		const teacherTool = createShowImageTool({
			chatId: "c1",
			chatStore: { saveImageSnapshot: () => {} },
		});
		assert.match(teacherTool.description, /To draw marks on the image, call visual with its path instead\./);
		assert.match(teacherTool.description, /Visual results display automatically/);

		const practiceToolSet = practiceTools({
			chatId: "c1",
			chatStore: {
				getChat: () => ({ messages: [], kind: "practice" }),
				saveImageSnapshot: () => {},
			},
		});
		const practiceDesc = practiceToolSet.show_image!.description;
		assert.doesNotMatch(practiceDesc, /\bvisual\b/i);
		assert.doesNotMatch(practiceDesc, /To draw marks on the image/);
		assert.match(practiceDesc, /Show one of the learner's image files/);
		assert.match(practiceDesc, /use read to look at it/);
	});
});
