# How Flow Lens indexes your workspace

Flow Lens never imports your project's code or `node_modules` — everything is
static text analysis over your source files. This document explains each stage
of the pipeline in [src/adapters/reactNavigation.ts](../src/adapters/reactNavigation.ts).

## When indexing happens

| Trigger | Behaviour |
| --- | --- |
| VS Code startup (`onStartupFinished`) | Background scan with a status-bar spinner, so the first *Find All Flows* is instant. |
| File created / changed / deleted | A `FileSystemWatcher` on `**/*.{ts,tsx,js,jsx}` schedules a rescan, **debounced 5 s** and **single-flight** — a branch checkout firing hundreds of events coalesces into one rescan. The refreshed graph is pushed to open webviews while preserving expansion state, pinned nodes, and the viewport. |
| Manual | *Rescan workspace* in the View ▾ menu, or the `Flow Lens: Rescan Workspace` command. |

The watcher respects VS Code's `files.watcherExclude` (so `node_modules` is
already ignored), and the scan itself skips everything matching
`flowLens.exclude`.

## Stage 1 — screen discovery

A screen is a `(route name → component → file)` triple. Detected registrations:

```tsx
// JSX — any <X.Screen> or <X.Group> tag, attributes may span lines
<Stack.Screen name="Home" component={HomeScreen} />
<Stack.Screen name="Camera" component={() => <CameraScreen />} />
<Stack.Screen name="MyFlow">{(props) => <MyFlowStack {...props} />}</Stack.Screen>

// static config objects
screens: { Home: HomeScreen }
Home: { screen: HomeScreen }
```

Each tag is inspected through a bounded text window that is truncated at the
next sibling `Screen`/`Group` tag, so one registration can never steal the next
one's component. Additional project-specific patterns can be supplied via
`flowLens.screenPatterns` (regexes with `(?<name>…)` and optional
`(?<component>…)` named groups).

The component identifier is resolved to a file in order of preference:

1. **Imports of the navigator file** — relative paths tried with
   `.tsx/.ts/.jsx/.js` and `/index.*`; alias imports (`@/screens/Home`) are
   suffix-matched against the scanned file list.
2. **Definition search** — `export (default) function|const|class <Name>`.
3. **Inline** — defined in the navigator file itself.

A navigation *target* that never matches a registration still becomes a node —
drawn with a fine dashed border ("unresolved") so missing detection is visible
rather than silent.

## Stage 2 — edge collection

Navigation calls are matched from the user-extensible
`flowLens.navigationFunctions` list:

```ts
navigation.navigate('Payment')            // string target
navigation.replace(ROUTES.PROFILE)        // identifier target → matched against
                                          // known screen names (case-insensitive)
navigate('RootStack', { screen: 'X' })    // nested navigator → edge goes to X
```

**Strict names** (`flowLens.strictNavigationFunctions`, default `push`,
`replace`, `pop`) are also everyday JavaScript — `array.push('name')`,
`title.replace('name', …)` — so they only count when the receiver looks like a
navigation object (identifier containing `nav`/`router`) **or** the target is a
known screen. This is what keeps thousands of string/array operations out of
your graph.

### Attribution — whose edge is it?

Attribution works the way a language server resolves project structure: the
**full reverse import graph** over all scanned files is built once per scan
(one regex pass per file), and "which screens own this file" is a **memoized,
cycle-safe upward traversal** — components nested arbitrarily deep resolve to
their screens at O(files + imports) total cost, with no depth limit.

1. The file **is** a screen's component file → that screen.
2. Otherwise, walk the reverse import graph upward until screen files are
   reached (hooks, sub-components, sub-sub-components, …).
3. Nothing reachable → a dashed *pseudo-node* named `(filename)` — visible,
   not dropped.

**Shared-hook precision.** A hook can export several navigation functions
while a screen uses only one. Each call is tagged with its nearest enclosing
function name (`const goPayment = () => navigation.push('Payment')` →
`goPayment`). A direct importer that references *other* nav-function names
from that file but **not this one** is selectively importing — it does not
receive this call's edge. An importer that references none of them (typical
for deep component chains, where inner handler names never cross file
boundaries) attributes normally. Functions nobody uses fall to the
pseudo-node rather than producing false edges.

The same reverse graph powers the **active-file highlight**: `fileScreens`
maps every file to its owning screens, so opening a deeply nested component
still highlights the right screen node.

## Stage 3 — synthesized back edges

`goBack()` / `pop()` have no static target. If screen S calls one and any
screen P navigates **into** S, Flow Lens draws `S → P` labelled with the back
function, as a dashed edge. These edges also never drive the layout layering
(they'd fight the forward flow); the renderer places back-edge targets to the
left of the current focus node instead.

## Performance notes

- The webview builds an **adjacency index** (`Map` per node) once per graph, so
  expanding a node is O(degree), not O(edges) — measured ~10 ms worst case on a
  600-node / 2,400-edge stress graph.
- Rescans re-read all matched files; on a large monorepo this is a few seconds
  of background work. If it ever becomes noticeable, the adapter's scan is
  structured so a content-hash cache (only re-parse changed files) can be added
  without changing the pipeline.
