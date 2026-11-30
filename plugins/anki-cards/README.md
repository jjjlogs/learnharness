# Anki Cards

A Community LearnHarness plugin: generate flashcards from your knowledge graph or a PDF/text
file, review and edit them, then send the ones you keep to **Anki** through the
[AnkiConnect](https://ankiweb.net/shared/info/2055492159) add-on. Anki does all scheduling;
nothing is reviewed inside LearnHarness.

## Requirements

- Anki desktop running, with AnkiConnect installed (Tools → Add-ons → Get Add-ons → code `2055492159`).
- A cheap model slot in LearnHarness (Settings → Agent → Models), or a model chosen in this
  plugin's settings. Generation calls that model and may incur cost.

## Use

1. Open **Anki Cards** from its sidebar icon. The top line shows whether Anki is reachable.
2. Pick facts with the knowledge picker and press **Generate**, or choose **Generate from file…**
   for a PDF/text file. A confirmation shows the approximate input size before anything runs.
3. Generated cards appear grouped by fact. Uncheck, **Edit** or **Discard** cards as needed.
4. Choose an Anki deck (existing decks are suggested; type `Parent::Child` for a new one)
   and press **Send to Anki**. Only checked cards are sent; sent cards leave the list.

Cards use the same card-writing rules as the Core Flashcards plugin: each picked graph
proposition is one fact, and the model writes question/answer cues for it. For files, the
model first extracts the facts itself.

## In Anki

- Note type **LearnHarness** (created on first send) with fields Question, Answer, Fact and
  Source. The back shows the answer, then the full fact statement and where it came from.
  If you already have a note type with that name but other fields, the plugin refuses to
  touch it; rename yours first.
- Every note is tagged `learnharness`.
- Markdown becomes HTML; `$…$` / `$$…$$` math becomes MathJax `\(…\)` / `\[…\]`. Raw HTML in
  generated text is shown as text, and images and Mermaid diagrams are not sent.
- Anki's duplicate check applies per deck: a card whose question already exists in that deck
  stays in the list with a message instead of being added twice.

## Already-sent cards

The plugin remembers which notes it created for each graph fact (in its `data/` folder).
Generating again for the same fact shows the model those cards so it only adds missing angles.
If you delete a note in Anki, it is forgotten the next time you generate for that fact while
Anki is open. File-based cards are not tracked this way.

## Settings

AnkiConnect address (default `http://127.0.0.1:8765`), AnkiConnect API key (only if you set
one in the add-on's config), generation chunk budget, and the model (follows the cheap slot
unless overridden).

## Develop

```sh
npm install
npm test                 # converter, AnkiConnect client (fake server), backend and UI flow
npm run build            # writes dist/
npm run install:local -- "<plugins directory from Settings → Community plugins>"
```

The source imports the card-writing prompts, graph packing and file chunking from
`../flashcards/src/`, so it must be built inside this repository; `dist/` is self-contained.
After reinstalling, restart LearnHarness to load the new code.

License: AGPL-3.0-only.
