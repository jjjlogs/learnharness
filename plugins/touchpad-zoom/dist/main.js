/**
 * Touchpad zoom: scales wheel deltas over the app's pan/zoom surfaces.
 *
 * The host's zoom handlers turn wheel deltaY into a zoom step with fixed
 * factors tuned for mouse wheels. A trusted wheel event over a zoom surface
 * is stopped in the capture phase and re-dispatched (untrusted) on the same
 * target with multiplied deltas; the host handlers do not check isTrusted.
 *
 * Surfaces are found by the host's markup, so an app update may change them:
 *   - knowledge graph: <canvas class="... touch-none">
 *   - plan popup / session plan + diagram focus: <div class="... touch-none overflow-hidden select-none">
 * On macOS a touchpad pinch arrives as a wheel event with ctrlKey set.
 */

const DEFAULTS = { pinch: 3, scroll: 1 };
const SURFACE_SELECTOR = "canvas.touch-none, div.touch-none.overflow-hidden.select-none";

export function activate(ctx) {
	let current = { ...DEFAULTS };

	const onWheel = (e) => {
		if (!e.isTrusted || !(e.target instanceof Element)) return;
		if (!e.target.closest(SURFACE_SELECTOR)) return;
		const factor = e.ctrlKey ? current.pinch : current.scroll;
		if (factor === 1) return;
		e.preventDefault();
		e.stopImmediatePropagation();
		e.target.dispatchEvent(new WheelEvent("wheel", {
			bubbles: true,
			cancelable: true,
			composed: true,
			view: e.view,
			detail: e.detail,
			screenX: e.screenX,
			screenY: e.screenY,
			clientX: e.clientX,
			clientY: e.clientY,
			ctrlKey: e.ctrlKey,
			shiftKey: e.shiftKey,
			altKey: e.altKey,
			metaKey: e.metaKey,
			button: e.button,
			buttons: e.buttons,
			relatedTarget: e.relatedTarget,
			deltaX: e.deltaX * factor,
			deltaY: e.deltaY * factor,
			deltaZ: e.deltaZ * factor,
			deltaMode: e.deltaMode,
		}));
	};
	window.addEventListener("wheel", onWheel, { capture: true, passive: false });
	ctx.cleanup(() => window.removeEventListener("wheel", onWheel, { capture: true }));

	const rows = () => [
		{
			key: "pinch",
			type: "slider",
			label: "Pinch zoom speed",
			description: "Multiplier for touchpad pinch (and Ctrl + mouse wheel). 1 = the app's normal speed.",
			value: current.pinch,
			min: 0.25,
			max: 10,
			step: 0.25,
			onChange: (value) => change({ pinch: value }),
		},
		{
			key: "scroll",
			type: "slider",
			label: "Two-finger scroll zoom speed",
			description: "Multiplier for two-finger scroll (and plain mouse wheel) zoom. 1 = the app's normal speed.",
			value: current.scroll,
			min: 0.25,
			max: 10,
			step: 0.25,
			onChange: (value) => change({ scroll: value }),
		},
	];
	const settings = ctx.registerSettings({ rows: rows() });

	// Synchronous on purpose: if onChange returns a promise, the host disables
	// the slider until it settles, and disabling a range mid-gesture cancels
	// the drag. Apply locally now; persist in the background, one save at a
	// time, each sending the latest values so the last write always wins.
	let touched = false;
	let saving = Promise.resolve();
	function change(patch) {
		touched = true;
		current = { ...current, ...patch };
		settings.update({ rows: rows() });
		saving = saving
			.then(() => ctx.signal.aborted ? undefined : ctx.call("set-settings", { ...current }))
			.catch((error) => console.error("[touchpad-zoom] could not save settings:", error));
	}

	ctx.call("get-settings").then((saved) => {
		if (ctx.signal.aborted || touched) return; // a slider change already won
		current = { ...DEFAULTS, ...saved };
		settings.update({ rows: rows() });
	}, (error) => console.error("[touchpad-zoom] could not load settings:", error));
}
