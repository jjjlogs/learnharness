"use client";

import { startTransition, useEffect, useState } from "react";
import type { LhViewMessage, LhViewPart } from "@/src/core/view";

/** Where the mounted transcript starts: messages before `message` are not
 * mounted; in an assistant message at `message`, parts before `part` are not
 * mounted either. { message: 0, part: 0 } means the whole transcript. */
export interface TranscriptCut {
	message: number;
	part: number;
}

/** Render-cost units mounted when a session opens (about a screenful or two
 * of the newest content) and added per idle moment afterwards. A unit is
 * roughly one character of markdown; see partWeight. */
export const INITIAL_BUDGET = 12_000;
export const STEP_BUDGET = 8_000;

/** Fixed cost of any part (a card, a divider, a question). */
const PART_BASE = 200;
/** A long string with no whitespace near its start is data (a base64 image),
 * not text: it counts at most this much. */
const DATA_STRING_CAP = 2_000;

function stringWeight(value: unknown, depth = 0): number {
	if (typeof value === "string") return value.length > DATA_STRING_CAP && !/\s/.test(value.slice(0, 200)) ? DATA_STRING_CAP : value.length;
	if (depth > 4 || value === null || typeof value !== "object") return 0;
	let total = 0;
	for (const item of Array.isArray(value) ? value : Object.values(value)) total += stringWeight(item, depth + 1);
	return total;
}

/** Estimated render cost of one part: markdown, math and question text
 * dominate opening a long session, so cost follows the text it carries. */
export function partWeight(part: LhViewPart): number {
	return PART_BASE + stringWeight(part.text) + stringWeight(part.input) + stringWeight(part.output) + stringWeight(part.data);
}

/** Move `cut` toward the start of the transcript by about `budget` units.
 * Assistant messages are cut between parts; any other message (user bubbles,
 * marker cards) mounts whole. Always advances by at least one unit. */
export function extendCut(messages: readonly LhViewMessage[], cut: TranscriptCut, budget: number): TranscriptCut {
	let { message, part } = cut;
	// The transcript shrank under the cut (a replaced record): mount it whole
	// rather than guess where the new content lines up.
	if (message > messages.length || (message < messages.length && part > messages[message]!.parts.length)) return { message: 0, part: 0 };
	let spent = 0;
	while (message > 0 || part > 0) {
		if (part === 0) {
			message -= 1;
			const m = messages[message]!;
			if (m.role !== "assistant") {
				spent += m.parts.reduce((sum, p) => sum + partWeight(p), PART_BASE);
				if (spent >= budget) break;
				continue;
			}
			part = m.parts.length;
			if (part === 0) continue;
		}
		part -= 1;
		spent += partWeight(messages[message]!.parts[part]!);
		if (spent >= budget) break;
	}
	return { message, part };
}

/** Opening a long session used to render (markdown, KaTeX, code, diagrams)
 * and lay out the whole transcript before the first paint, freezing the
 * window for a second or more. One view message can be a whole teacher turn
 * of hundreds of KB, so this cuts by render cost, not by message: the newest
 * content mounts first, and older content mounts above it a chunk per idle
 * callback, as transition updates, so input stays responsive. Once the cut
 * reaches the start the whole transcript is in the DOM, so session find and
 * message links work as before (both already follow the DOM as it fills in).
 * Messages appended later are past the cut, so they always mount. */
export function useProgressiveTranscript(messages: readonly LhViewMessage[]): TranscriptCut {
	const [cut, setCut] = useState<TranscriptCut>(() => extendCut(messages, { message: messages.length, part: 0 }, INITIAL_BUDGET));
	const done = cut.message === 0 && cut.part === 0;
	useEffect(() => {
		if (done) return;
		const step = () => startTransition(() => setCut((from) => extendCut(messages, from, STEP_BUDGET)));
		if (typeof window.requestIdleCallback === "function") {
			const handle = window.requestIdleCallback(step, { timeout: 500 });
			return () => window.cancelIdleCallback(handle);
		}
		const handle = window.setTimeout(step, 16);
		return () => window.clearTimeout(handle);
	}, [cut, done, messages]);
	return cut;
}

/** Whether a message is mounted at all under `cut`. */
export function messageMounted(cut: TranscriptCut, messageIndex: number): boolean {
	return messageIndex >= cut.message;
}

/** Whether part `partIndex` of message `messageIndex` is mounted under `cut`. */
export function partMounted(cut: TranscriptCut, messageIndex: number, partIndex: number): boolean {
	return messageIndex > cut.message || (messageIndex === cut.message && partIndex >= cut.part);
}
