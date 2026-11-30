# Touchpad zoom

A no-build Community plugin that makes pinch and two-finger scroll zoom speed
adjustable in the knowledge graph, the learning-plan popup and the in-session
plan/diagram focus views.

## Install

1. Open **Settings → Community plugins** and copy the plugins directory path.
2. Copy this whole folder there, so the files end up at
   `<plugins-directory>/touchpad-zoom/dist/manifest.json`:

   ```sh
   cp -R plugins/touchpad-zoom "<plugins-directory>/"
   ```

3. Click **Refresh** and enable **Touchpad zoom**.
4. Adjust **Pinch zoom speed** (default 3×) and **Two-finger scroll zoom speed**
   (default 1×) in the plugin's settings page. Changes apply immediately and are
   saved in the plugin's `data/settings.json`.

After replacing `dist/` with a newer copy, restart LearnHarness.

## How it works

On macOS a touchpad pinch reaches the page as `wheel` events with `ctrlKey`
set. The plugin listens for wheel events in the capture phase. When a real
event lands on a zoom surface, it stops that event and re-dispatches a copy on
the same target with `deltaX/Y/Z` multiplied by the matching setting. At 1×
the event passes through untouched. Ctrl + mouse wheel counts as a pinch;
a plain mouse wheel counts as scroll.

## Limitations

The plugin finds zoom surfaces by the app's markup (the graph's
`canvas.touch-none` and pan/zoom viewports
`div.touch-none.overflow-hidden.select-none`). An app update that changes this
markup makes the plugin silently stop applying, and zoom falls back to the
app's normal speed.
