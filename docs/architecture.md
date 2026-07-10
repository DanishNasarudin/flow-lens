# Architecture

```
src/
├── extension.ts              activation, commands, background prewarm, update check
├── controller.ts             owns the scanned graph; broadcasts to all webview surfaces;
│                             tracks the active editor (column + screen highlight);
│                             file-system watcher → debounced background rescans
├── update.ts                 GitHub Releases update checker (sideload distribution)
├── core/types.ts             FlowGraph / ScreenNode / FlowEdge / NavigationAdapter
├── adapters/
│   ├── index.ts              adapter registry (flowLens.adapter setting)
│   └── reactNavigation.ts    the React Navigation adapter (see docs/indexing.md)
└── webview/
    ├── html.ts               shared webview HTML (panel + sidebar render the same UI)
    ├── flowPanel.ts          editor-tab surface
    └── flowViewProvider.ts   activity-bar sidebar surface
media/
├── main.js                   the whole renderer: adjacency index, arrange/layout,
│                             SVG edges (curved / sharp / rounded elbow, crossing hops),
│                             pan/zoom/drag, floating dockable panels, focus mode
└── style.css                 theme-aware styling via --vscode-* variables
test/
├── adapter.test.ts           regression test for the adapter
├── vscode-stub.cjs           minimal `vscode` module stub (no VS Code needed)
└── fixture/                  a small React Navigation app incl. tricky patterns
```

## Adding a new router adapter

1. Create `src/adapters/<router>.ts` implementing `NavigationAdapter`
   ([src/core/types.ts](../src/core/types.ts)): `scan()` returns the full
   `FlowGraph`; `screenForDocument()` maps an open editor to a screen id.
2. Register it in [src/adapters/index.ts](../src/adapters/index.ts).
3. Add the id to the `flowLens.adapter` enum in `package.json`.

Everything else — rendering, arrangement, focus mode, highlighting — is
adapter-agnostic and works off the `FlowGraph` shape, including the optional
`fileScreens` map used for active-file highlighting.

## Release / CI

- **CI** (`.github/workflows/ci.yml`): typecheck + build + adapter tests on
  every push and PR.
- **Release** (`.github/workflows/release.yml`): pushing a `v*` tag builds,
  tests, packages the `.vsix` with `vsce`, and publishes a GitHub Release with
  auto-generated notes.
- **Updates**: the extension checks the latest Release (≤ once per 6 h,
  `flowLens.autoUpdate`) and installs the new `.vsix` via
  `workbench.extensions.installExtension`, then offers a window reload.

Cutting a release:

```bash
npm version minor          # bumps package.json + creates the git tag
git push --follow-tags     # CI does the rest
```
