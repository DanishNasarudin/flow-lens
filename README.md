# Flow Lens

<img src="assets/icon.png" width="96" align="right" alt="Flow Lens logo" />

**"Find All References", but for screen navigation.**

Run **Find All Flows** on a screen component and get an interactive, expandable graph of your app's navigation: screens as nodes, navigation calls (`navigate`, `push`, `replace`, `popTo`, `goBack`, …) as labelled arrows. Built for React Navigation, designed to support other routers through an adapter interface.

## Install

Flow Lens is distributed via **GitHub Releases** (not the marketplace):

1. Download the latest `flow-lens-x.y.z.vsix` from [Releases](https://github.com/DanishNasarudin/flow-lens/releases).
2. In VS Code: **Extensions sidebar → `⋯` menu → Install from VSIX…** — or run:

   ```bash
   code --install-extension flow-lens-x.y.z.vsix
   ```

**Updates are handled for you**: the extension checks Releases (max once per 6 h) and prompts when a new version ships — *Install & Reload* does everything in one click. Prefer silent updates? Set `flowLens.autoUpdate` to `auto`. Or run **Flow Lens: Check for Updates** any time.

## Usage

1. Open a screen component file in a React Navigation project.
2. Right-click → **Find All Flows** (also in the Command Palette).
3. The graph opens in the **Flow Lens sidebar** (pop it into a tab with the ↗ title-bar button) with that screen centred: screens it navigates to branch **right**, screens that navigate into it branch **left**. `goBack`/`pop` targets are synthesized (dashed arrows) from incoming flows.

| Interaction | Effect |
| --- | --- |
| **Click** a node with a numbered badge | Expand its hidden connections (the node stays put; the graph re-arranges around it and it keeps a blue highlight until you switch files) |
| **⇧+click** nodes | Multi-select: connections **between** selected nodes light up orange, everything else dims. Click empty canvas or press Esc to clear. |
| **Drag** a node | Reposition it — pinned through later expansions |
| **⌘/Ctrl+click** a node | Open the screen file in your original editor group |
| **Click** an arrow label | Jump to the exact navigation call site |
| **Two-finger scroll / drag canvas** | Pan |
| **Pinch or ⌘/Ctrl+scroll** | Zoom (also 🔍 −/+ buttons) |

By default only arrows touching the focused node are drawn (**Focused arrows only** in the View ▾ menu — turn it off for the big picture; arrows touching the focus are highlighted blue either way). The graph also tracks your editor: the screen whose file (or any transitively imported component file) is active gets a blue outline.

### Floating panels

Two pills float over the canvas — drag the `⠿` handle to dock either one on any side (position is remembered):

- **View ▾** — arrow style (curved / sharp / rounded elbow), crossing arcs (hops where arrows cross), auto-arrange, horizontal / vertical layout, and a quiet *Rescan workspace* item.
- **◎ Focus mode** — the graph follows your active file at your current zoom; switching to a screen not on the canvas re-roots the graph onto it.
- **Arrange pill** — `◀ ▶` undo/redo (⌘Z / ⇧⌘Z), `↔ −/+` node spacing, `⇄` re-arrange, and a `🔍 −/+ ⛶` zoom/fit group. Right-click any node (or ⌥+click / hover+F) to focus the canvas on just its connections.

### Nodes with a fine dashed border

These are **unresolved**: a navigation target with no discovered screen registration (hover for details). If it's a real screen registered in a pattern Flow Lens doesn't detect yet, add a `flowLens.screenPatterns` entry — or open an issue.

## Settings

| Setting | Purpose |
| --- | --- |
| `flowLens.navigationFunctions` | Call names with a target screen as first arg (default: `navigate`, `push`, `replace`, `popTo`, `jumpTo`). Add your own wrappers, e.g. `goToScreen`. |
| `flowLens.backFunctions` | Targetless back calls (default: `goBack`, `pop`, `popToTop`). |
| `flowLens.strictNavigationFunctions` | Names that are also everyday JS (`array.push`, `string.replace`). Only counted on a nav-like receiver or with a known screen target. |
| `flowLens.screenPatterns` | Extra screen-registration regexes with `(?<name>…)` / `(?<component>…)` named groups. |
| `flowLens.arrowStyle` / `crossingArcs` / `autoArrange` / `orientation` / `focusMode` | Graph rendering & behaviour (all editable from the View ▾ menu too). |
| `flowLens.autoUpdate` | `prompt` (default) / `auto` (silent) / `off`. |
| `flowLens.exclude` | Glob excluded from scanning. |

## How it works

The workspace is indexed **in the background on startup** (status-bar spinner) and kept fresh by a file-system watcher — new files, deletions, and branch switches trigger one debounced rescan that preserves your canvas. Detection is regex/heuristic based with no dependency on your project's `node_modules`. Full details: [docs/indexing.md](docs/indexing.md).

Other routers (Next.js, expo-router) are a `NavigationAdapter` implementation away: [docs/architecture.md](docs/architecture.md).

## Development

```bash
npm install
npm run compile     # or: npm run watch
npm test            # adapter regression tests (no VS Code needed)
npm run package     # build the .vsix
```

Press **F5** to launch the Extension Development Host. CI runs typecheck + build + tests on every push; pushing a `v*` tag packages the `.vsix` and publishes a GitHub Release.

## License

[MIT](LICENSE)
