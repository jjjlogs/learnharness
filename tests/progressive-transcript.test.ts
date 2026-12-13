/**
 * Progressive transcript — the render-cost cut that mounts the newest content
 * of a long session first (components/progressive-transcript.ts).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { extendCut, messageMounted, partMounted, partWeight, type TranscriptCut } from "../components/progressive-transcript.ts";
import type { LhViewMessage } from "../src/core/view.ts";

const text = (n: number) => ({ type: "text", text: "x ".repeat(Math.ceil(n / 2)).slice(0, n) });
const user = (id: string, n = 10): LhViewMessage => ({ id, role: "user", parts: [text(n)] });
const assistant = (id: string, ...sizes: number[]): LhViewMessage => ({ id, role: "assistant", parts: sizes.map(text) });

test("part weight follows the text a part carries; data strings are capped", () => {
	assert.equal(partWeight({ type: "step-start" }), 200);
	assert.equal(partWeight(text(1_000)), 1_200);
	assert.equal(partWeight({ type: "tool-quiz", input: { question: "q".repeat(300), options: ["a", "bb"] } }), 503);
	assert.equal(partWeight({ type: "tool-show_image", output: { data: "A".repeat(500_000) } }), 2_200);
});

test("the cut lands inside a long assistant message, not at its start", () => {
	const messages = [user("u1"), assistant("a1", 5_000, 5_000, 5_000, 5_000)];
	// From the end, 12_000 units take the last 3 parts (3 × 5_200 ≥ 12_000 after the third).
	assert.deepEqual(extendCut(messages, { message: 2, part: 0 }, 12_000), { message: 1, part: 1 });
});

test("user messages mount whole", () => {
	const messages = [user("u1", 50_000), assistant("a1", 100)];
	assert.deepEqual(extendCut(messages, { message: 1, part: 0 }, 10), { message: 0, part: 0 });
});

test("each step advances at least one unit and the fill reaches the start", () => {
	const messages = [user("u1"), assistant("a1", 9_000, 9_000), user("u2"), assistant("a2", 1, 2, 3)];
	let cut: TranscriptCut = { message: messages.length, part: 0 };
	const seen: TranscriptCut[] = [];
	for (let i = 0; i < 20 && (cut.message > 0 || cut.part > 0); i++) {
		cut = extendCut(messages, cut, 1);
		seen.push(cut);
	}
	assert.deepEqual(cut, { message: 0, part: 0 });
	// One part (or one whole non-assistant message) per step at a budget of 1.
	assert.equal(seen.length, 3 + 1 + 2 + 1);
});

test("empty assistant messages are skipped", () => {
	const messages = [user("u1"), { id: "a0", role: "assistant", parts: [] } as LhViewMessage, assistant("a1", 1)];
	// a1 is mounted; the step passes over the empty message and takes u1.
	assert.deepEqual(extendCut(messages, { message: 2, part: 0 }, 1), { message: 0, part: 0 });
});

test("a transcript that shrank under the cut mounts whole", () => {
	assert.deepEqual(extendCut([user("u1")], { message: 5, part: 0 }, 1), { message: 0, part: 0 });
	assert.deepEqual(extendCut([assistant("a1", 1)], { message: 0, part: 4 }, 1), { message: 0, part: 0 });
});

test("mounted checks", () => {
	const cut = { message: 2, part: 3 };
	assert.equal(messageMounted(cut, 1), false);
	assert.equal(messageMounted(cut, 2), true);
	assert.equal(partMounted(cut, 2, 2), false);
	assert.equal(partMounted(cut, 2, 3), true);
	assert.equal(partMounted(cut, 3, 0), true);
});
