import * as path from 'path';
import * as vscode from 'vscode';
import { FlowEdge, FlowGraph, lineOf, NavigationAdapter, ScreenNode } from '../core/types';

interface ScannedFile {
  fsPath: string;
  text: string;
}

interface ImportEntry {
  /** Local identifier bound by the import. */
  name: string;
  /** Module specifier as written, e.g. "./screens/Home" or "@/screens/Home". */
  spec: string;
}

const RESOLVE_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js'];

/** Receivers that look like a navigation object: navigation, nav, rootNavigator, router… */
const NAV_RECEIVER_RE = /nav|router/i;

function config() {
  return vscode.workspace.getConfiguration('flowLens');
}

/**
 * React Navigation adapter.
 *
 * Detection is regex/heuristic based (no dependency on the target project's
 * node_modules), driven by user-extensible lists:
 *  - `flowLens.navigationFunctions` — calls with a target screen as first arg
 *  - `flowLens.backFunctions`       — targetless back calls (edges synthesized)
 *  - `flowLens.screenPatterns`      — extra screen-registration regexes
 */
export class ReactNavigationAdapter implements NavigationAdapter {
  readonly id = 'react-navigation';
  readonly displayName = 'React Navigation';

  async scan(token?: vscode.CancellationToken): Promise<FlowGraph> {
    const exclude = config().get<string>('exclude')!;
    const uris = await vscode.workspace.findFiles('**/*.{ts,tsx,js,jsx}', exclude);
    const files: ScannedFile[] = [];
    for (const uri of uris) {
      if (token?.isCancellationRequested) break;
      try {
        const bytes = await vscode.workspace.fs.readFile(uri);
        files.push({ fsPath: uri.fsPath, text: Buffer.from(bytes).toString('utf8') });
      } catch {
        // unreadable file — skip
      }
    }

    const allPaths = new Set(files.map((f) => f.fsPath));
    const screens = this.collectScreens(files, allPaths);
    const screensByFile = new Map<string, ScreenNode[]>();
    for (const s of screens.values()) {
      if (!s.file) continue;
      const list = screensByFile.get(s.file) ?? [];
      list.push(s);
      screensByFile.set(s.file, list);
    }

    // One level of import attribution: helper file -> screen files importing it.
    const importedBy = this.buildImportAttribution(files, screensByFile, allPaths);

    const edges = this.collectEdges(files, screens, screensByFile, importedBy);
    this.synthesizeBackEdges(files, screens, screensByFile, importedBy, edges);

    const fileScreens: Record<string, string[]> = {};
    for (const [file, list] of screensByFile) {
      fileScreens[file] = [...new Set(list.map((s) => s.id))];
    }
    for (const [file, list] of importedBy) {
      fileScreens[file] ??= [...new Set(list.map((s) => s.id))];
    }

    return { nodes: [...screens.values()], edges: dedupeEdges(edges), fileScreens };
  }

  screenForDocument(
    graph: FlowGraph,
    doc: vscode.TextDocument,
    pos?: vscode.Position
  ): string | undefined {
    const byFile = graph.nodes.filter((n) => n.file === doc.uri.fsPath);
    if (byFile.length === 1) return byFile[0].id;
    if (byFile.length > 1 && pos) {
      // Multiple screens defined in one file: prefer the one whose component
      // name appears nearest above the cursor.
      const textUpToCursor = doc.getText(new vscode.Range(new vscode.Position(0, 0), pos));
      let best: { id: string; at: number } | undefined;
      for (const n of byFile) {
        if (!n.componentName) continue;
        const at = textUpToCursor.lastIndexOf(n.componentName);
        if (at >= 0 && (!best || at > best.at)) best = { id: n.id, at };
      }
      return best?.id ?? byFile[0].id;
    }
    if (byFile.length > 1) return byFile[0].id;

    // Fallback: word under cursor matches a screen id or component name.
    if (pos) {
      const range = doc.getWordRangeAtPosition(pos);
      if (range) {
        const word = doc.getText(range);
        const hit = graph.nodes.find(
          (n) => n.id === word || n.componentName === word
        );
        if (hit) return hit.id;
      }
    }
    return undefined;
  }

  // ── screen discovery ────────────────────────────────────────────────────

  private collectScreens(
    files: ScannedFile[],
    allPaths: Set<string>
  ): Map<string, ScreenNode> {
    const screens = new Map<string, ScreenNode>();
    const pending: { screen: ScreenNode; componentName: string; declaredIn: ScannedFile }[] = [];

    const addScreen = (name: string, componentName: string | undefined, declaredIn: ScannedFile) => {
      const existing = screens.get(name);
      const screen: ScreenNode = existing ?? { id: name };
      if (componentName && !screen.componentName) screen.componentName = componentName;
      screens.set(name, screen);
      if (componentName && !screen.file) {
        pending.push({ screen, componentName, declaredIn });
      }
    };

    // JSX registration: <Stack.Screen name="Home" component={HomeScreen} ... />
    const tagRe = /<[A-Za-z_$][\w$]*\.(?:Screen|Group)\b/g;
    for (const file of files) {
      let m: RegExpExecArray | null;
      tagRe.lastIndex = 0;
      while ((m = tagRe.exec(file.text))) {
        // Attributes can span lines and contain arrow functions; inspect a
        // bounded window after the tag start instead of a full-tag regex —
        // truncated at the next sibling Screen/Group tag so one screen's
        // window never bleeds into the next registration.
        let window = file.text.slice(m.index, m.index + 1200);
        const sibling = /<[A-Za-z_$][\w$]*\.(?:Screen|Group)\b/.exec(window.slice(1));
        if (sibling) window = window.slice(0, sibling.index + 1);
        const name = /\bname\s*=\s*\{?\s*["'`]([\w./:-]+)["'`]/.exec(window)?.[1];
        if (!name) continue;
        const component =
          /\bcomponent\s*=\s*\{\s*([A-Za-z_$][\w$]*)/.exec(window)?.[1] ??
          // component={() => <MyFlowStack ... />}
          /\bcomponent\s*=\s*\{\s*\([^)]*\)\s*=>\s*<\s*([A-Za-z_$][\w$]*)/.exec(window)?.[1] ??
          /\bgetComponent\s*=\s*\{[^}]*?([A-Za-z_$][\w$]*)\s*\)?\s*\}/.exec(window)?.[1] ??
          // children render prop: <X.Screen name="MyFlow">{() => <MyFlowStack ... />}
          />\s*\{\s*\(?[\w$,\s{}:]*\)?\s*=>\s*<\s*([A-Za-z_$][\w$]*)/.exec(window)?.[1];
        addScreen(name, component, file);
      }

      // Static config: screens: { Home: HomeScreen } or Home: { screen: HomeScreen }
      const screensBlockRe = /\bscreens\s*:\s*\{/g;
      while ((m = screensBlockRe.exec(file.text))) {
        const block = sliceBalanced(file.text, m.index + m[0].length - 1);
        if (!block) continue;
        const entryRe =
          /([A-Za-z_$][\w$]*)\s*:\s*(?:\{\s*screen\s*:\s*)?([A-Za-z_$][\w$]*)/g;
        let e: RegExpExecArray | null;
        while ((e = entryRe.exec(block))) {
          const [, routeName, comp] = e;
          if (['screen', 'options', 'initialParams', 'listeners', 'linking'].includes(routeName)) continue;
          addScreen(routeName, comp, file);
        }
      }

      // User-provided extra patterns with named groups (?<name>) / (?<component>).
      for (const pattern of config().get<string[]>('screenPatterns') ?? []) {
        let re: RegExp;
        try {
          re = new RegExp(pattern, 'g');
        } catch {
          continue; // invalid user regex — ignore
        }
        let u: RegExpExecArray | null;
        while ((u = re.exec(file.text))) {
          const name = u.groups?.name;
          if (name) addScreen(name, u.groups?.component, file);
          if (u.index === re.lastIndex) re.lastIndex++; // avoid zero-width loops
        }
      }
    }

    // Resolve component identifiers to their defining files.
    for (const { screen, componentName, declaredIn } of pending) {
      if (screen.file) continue;
      screen.file =
        this.resolveViaImports(componentName, declaredIn, allPaths) ??
        this.resolveViaDefinitionSearch(componentName, files) ??
        // Component defined inline in the navigator file itself.
        (new RegExp(`\\b(?:function|const|class)\\s+${escapeRe(componentName)}\\b`).test(declaredIn.text)
          ? declaredIn.fsPath
          : undefined);
    }
    return screens;
  }

  private resolveViaImports(
    componentName: string,
    file: ScannedFile,
    allPaths: Set<string>
  ): string | undefined {
    for (const imp of parseImports(file.text)) {
      if (imp.name !== componentName) continue;
      return resolveModule(imp, file.fsPath, allPaths);
    }
    return undefined;
  }

  private resolveViaDefinitionSearch(
    componentName: string,
    files: ScannedFile[]
  ): string | undefined {
    const defRe = new RegExp(
      `\\bexport\\s+(?:default\\s+)?(?:function|const|class)\\s+${escapeRe(componentName)}\\b`
    );
    const hit = files.find((f) => defRe.test(f.text));
    return hit?.fsPath;
  }

  // ── attribution: call-site file → owning screen(s) ─────────────────────

  private buildImportAttribution(
    files: ScannedFile[],
    screensByFile: Map<string, ScreenNode[]>,
    allPaths: Set<string>
  ): Map<string, ScreenNode[]> {
    const importedBy = new Map<string, ScreenNode[]>();
    for (const [screenFile, screens] of screensByFile) {
      const file = files.find((f) => f.fsPath === screenFile);
      if (!file) continue;
      for (const imp of parseImports(file.text)) {
        const resolved = resolveModule(imp, file.fsPath, allPaths);
        if (!resolved) continue;
        const list = importedBy.get(resolved) ?? [];
        for (const s of screens) if (!list.includes(s)) list.push(s);
        importedBy.set(resolved, list);
      }
    }
    return importedBy;
  }

  private attributeFile(
    file: ScannedFile,
    screens: Map<string, ScreenNode>,
    screensByFile: Map<string, ScreenNode[]>,
    importedBy: Map<string, ScreenNode[]>
  ): ScreenNode[] {
    const own = screensByFile.get(file.fsPath);
    if (own?.length) return own;
    const importers = importedBy.get(file.fsPath);
    if (importers?.length) return importers;
    // Unattributable call site: surface it as a pseudo-node rather than
    // silently dropping the edge.
    const id = `(${path.basename(file.fsPath)})`;
    const existing = screens.get(id);
    if (existing) return [existing];
    const pseudo: ScreenNode = { id, file: file.fsPath, pseudo: true };
    screens.set(id, pseudo);
    return [pseudo];
  }

  // ── edge collection ─────────────────────────────────────────────────────

  private collectEdges(
    files: ScannedFile[],
    screens: Map<string, ScreenNode>,
    screensByFile: Map<string, ScreenNode[]>,
    importedBy: Map<string, ScreenNode[]>
  ): FlowEdge[] {
    const navFns = config().get<string[]>('navigationFunctions') ?? [];
    if (!navFns.length) return [];
    const strict = new Set(config().get<string[]>('strictNavigationFunctions') ?? []);
    const fnAlt = navFns.map(escapeRe).join('|');
    // navigation.navigate('Home' | navigate(Routes.Home | push('Home'
    const callRe = new RegExp(
      `(?:([A-Za-z_$][\\w$]*)\\s*\\.\\s*)?\\b(${fnAlt})\\s*\\(\\s*(?:["'\`]([\\w./:-]+)["'\`]|([A-Za-z_$][\\w$]*(?:\\.[A-Za-z_$][\\w$]*)*))`,
      'g'
    );

    const edges: FlowEdge[] = [];
    for (const file of files) {
      let m: RegExpExecArray | null;
      callRe.lastIndex = 0;
      let sources: ScreenNode[] | undefined;
      while ((m = callRe.exec(file.text))) {
        const [, receiver, fn, stringTarget, identTarget] = m;
        let target: string | undefined = stringTarget;
        if (!target && identTarget) {
          target = this.resolveIdentifierTarget(identTarget, screens);
          if (!target) continue; // e.g. navigate(someVariable) — can't resolve
        }
        if (!target) continue;

        // Nested navigator: navigate('RootStack', { screen: 'Profile' })
        const tail = file.text.slice(m.index, m.index + 300);
        const nested = /\bscreen\s*:\s*["'`]([\w./:-]+)["'`]/.exec(tail)?.[1];

        // Generic JS names (array.push, string.replace, array.pop) only count
        // as navigation with a nav-like receiver or a known screen target.
        if (strict.has(fn)) {
          const navReceiver = receiver !== undefined && NAV_RECEIVER_RE.test(receiver);
          if (!navReceiver && !screens.has(target) && !nested) continue;
        }
        if (nested) target = nested;

        sources ??= this.attributeFile(file, screens, screensByFile, importedBy);
        if (!screens.has(target)) screens.set(target, { id: target });
        const line = lineOf(file.text, m.index);
        for (const src of sources) {
          if (src.id === target) continue;
          edges.push({ from: src.id, to: target, label: fn, file: file.fsPath, line });
        }
      }
    }
    return edges;
  }

  /** Routes.Home / SCREENS.HOME → match last segment to a known screen name. */
  private resolveIdentifierTarget(
    ident: string,
    screens: Map<string, ScreenNode>
  ): string | undefined {
    const seg = ident.split('.').pop()!;
    if (screens.has(seg)) return seg;
    const lower = seg.toLowerCase().replace(/_/g, '');
    for (const id of screens.keys()) {
      if (id.toLowerCase().replace(/_/g, '') === lower) return id;
    }
    return undefined;
  }

  /**
   * goBack()/pop() have no static target. If screen S calls goBack and some
   * screen P navigates to S, draw S → P labelled with the back function.
   */
  private synthesizeBackEdges(
    files: ScannedFile[],
    screens: Map<string, ScreenNode>,
    screensByFile: Map<string, ScreenNode[]>,
    importedBy: Map<string, ScreenNode[]>,
    edges: FlowEdge[]
  ): void {
    const backFns = config().get<string[]>('backFunctions') ?? [];
    if (!backFns.length) return;
    const strict = new Set(config().get<string[]>('strictNavigationFunctions') ?? []);
    const backRe = new RegExp(
      `(?:([A-Za-z_$][\\w$]*)\\s*\\.\\s*)?\\b(${backFns.map(escapeRe).join('|')})\\s*\\(`,
      'g'
    );

    const incoming = new Map<string, Set<string>>();
    for (const e of edges) {
      const set = incoming.get(e.to) ?? new Set();
      set.add(e.from);
      incoming.set(e.to, set);
    }

    for (const file of files) {
      let m: RegExpExecArray | null;
      backRe.lastIndex = 0;
      let sources: ScreenNode[] | undefined;
      while ((m = backRe.exec(file.text))) {
        const [, receiver, fn] = m;
        // array.pop() is everywhere — require a nav-like receiver for generic names.
        if (strict.has(fn) && !(receiver !== undefined && NAV_RECEIVER_RE.test(receiver))) continue;
        sources ??= this.attributeFile(file, screens, screensByFile, importedBy);
        const line = lineOf(file.text, m.index);
        for (const src of sources) {
          for (const parent of incoming.get(src.id) ?? []) {
            if (parent === src.id) continue;
            edges.push({
              from: src.id,
              to: parent,
              label: fn,
              file: file.fsPath,
              line,
              synthetic: true,
            });
          }
        }
      }
    }
  }
}

// ── shared helpers ──────────────────────────────────────────────────────────

function parseImports(text: string): ImportEntry[] {
  const out: ImportEntry[] = [];
  const importRe =
    /import\s+(?:type\s+)?([\w$]+)?\s*,?\s*(?:\{([^}]*)\})?\s*from\s*["']([^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = importRe.exec(text))) {
    const [, defaultName, named, spec] = m;
    if (defaultName && defaultName !== 'type') out.push({ name: defaultName, spec });
    if (named) {
      for (const part of named.split(',')) {
        const asMatch = /([\w$]+)\s+as\s+([\w$]+)/.exec(part);
        const name = asMatch ? asMatch[2] : part.trim().replace(/^type\s+/, '');
        if (name) out.push({ name, spec });
      }
    }
  }
  return out;
}

function resolveModule(
  imp: ImportEntry,
  fromFile: string,
  allPaths: Set<string>
): string | undefined {
  const { spec } = imp;
  const tryPaths = (base: string): string | undefined => {
    for (const ext of RESOLVE_EXTENSIONS) {
      if (allPaths.has(base + ext)) return base + ext;
      if (allPaths.has(path.join(base, 'index' + ext))) return path.join(base, 'index' + ext);
    }
    return allPaths.has(base) ? base : undefined;
  };
  if (spec.startsWith('.')) {
    return tryPaths(path.resolve(path.dirname(fromFile), spec));
  }
  // Alias import (e.g. @/screens/Home, ~/screens/Home, src/screens/Home):
  // suffix-match the tail against scanned paths.
  const tail = spec.replace(/^@[\w-]*\//, '').replace(/^~\//, '');
  if (!tail || tail === spec.replace(/\//g, '')) {
    // bare package import ('react') — not a workspace file
    if (!spec.includes('/')) return undefined;
  }
  const needle = '/' + tail;
  for (const p of allPaths) {
    for (const ext of RESOLVE_EXTENSIONS) {
      if (p.endsWith(needle + ext) || p.endsWith(needle + '/index' + ext)) return p;
    }
  }
  return undefined;
}

/** Given text and the index of an opening '{', return the balanced block content. */
function sliceBalanced(text: string, openIndex: number): string | undefined {
  if (text[openIndex] !== '{') return undefined;
  let depth = 0;
  for (let i = openIndex; i < text.length && i < openIndex + 20000; i++) {
    const ch = text[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(openIndex + 1, i);
    }
  }
  return undefined;
}

function dedupeEdges(edges: FlowEdge[]): FlowEdge[] {
  const seen = new Set<string>();
  const out: FlowEdge[] = [];
  for (const e of edges) {
    const key = `${e.from}→${e.to}:${e.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
