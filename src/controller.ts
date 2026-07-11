import * as vscode from 'vscode';
import { createAdapter } from './adapters';
import { FlowGraph, NavigationAdapter } from './core/types';

type WebviewMessage =
  | { type: 'ready' }
  | { type: 'open'; file: string; line?: number }
  | { type: 'setSetting'; key: string; value: unknown }
  | { type: 'refresh' }
  | { type: 'setRoot'; id: string }
  | { type: 'findFlowsFromActiveEditor' };

/** Settings the webview may persist back through setSetting. */
const WEBVIEW_SETTINGS = new Set([
  'arrowStyle',
  'crossingArcs',
  'autoArrange',
  'orientation',
  'focusMode',
  'focusedEdges',
  'showBackEdges',
]);

/**
 * Owns the scanned graph and broadcasts it to every attached webview surface
 * (the editor panel and the sidebar view render the same state).
 */
export class FlowController {
  private adapter: NavigationAdapter;
  private graph?: FlowGraph;
  private root?: string;
  private scanning?: Promise<FlowGraph>;
  private readonly surfaces = new Set<vscode.Webview>();
  /** Column of the last real text editor, so ⌘+click never replaces the graph tab. */
  private lastEditorColumn: vscode.ViewColumn = vscode.ViewColumn.One;
  private saveTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    this.adapter = createAdapter();
    if (vscode.window.activeTextEditor?.viewColumn) {
      this.lastEditorColumn = vscode.window.activeTextEditor.viewColumn;
    }

    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('flowLens.adapter')) {
        this.adapter = createAdapter();
        this.graph = undefined;
      }
      if (e.affectsConfiguration('flowLens')) {
        this.broadcast({ type: 'settings', settings: this.settings() });
      }
    });

    // Track the active editor: remember its column and highlight its screen.
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor?.viewColumn) this.lastEditorColumn = editor.viewColumn;
      this.broadcastActive(editor);
    });

    // Keep the graph fresh: watch the file system so new files, deletions,
    // and branch switches are picked up — not just in-editor saves. The
    // watcher respects files.watcherExclude (node_modules etc.). A branch
    // checkout fires hundreds of events; the debounce + single-flight below
    // coalesces them into one background rescan.
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.{ts,tsx,js,jsx}');
    const onFsEvent = () => this.scheduleBackgroundRescan();
    watcher.onDidCreate(onFsEvent);
    watcher.onDidChange(onFsEvent);
    watcher.onDidDelete(onFsEvent);
  }

  private scheduleBackgroundRescan(): void {
    if (!this.graph) return; // nothing indexed yet — prewarm/first use handles it
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.backgroundRescan(), 5000);
  }

  attach(webview: vscode.Webview, disposables: vscode.Disposable[]): void {
    this.surfaces.add(webview);
    disposables.push(
      webview.onDidReceiveMessage((msg: WebviewMessage) => this.onMessage(webview, msg)),
      new vscode.Disposable(() => this.surfaces.delete(webview))
    );
  }

  /** Index in the background on startup, like a language server warming up. */
  async prewarm(): Promise<void> {
    if (this.graph || this.scanning) return;
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: 'Flow Lens: indexing navigation flows' },
      async () => {
        await this.ensureGraph();
      }
    );
  }

  async findFlows(editor?: vscode.TextEditor): Promise<string | undefined> {
    const graph = await this.ensureGraph();
    if (!graph) return undefined;
    if (!graph.nodes.length) {
      vscode.window.showInformationMessage(
        'Flow Lens: no screens detected in this workspace. Check flowLens.screenPatterns / flowLens.exclude settings.'
      );
      return undefined;
    }

    let root: string | undefined;
    if (editor) {
      root = this.adapter.screenForDocument(graph, editor.document, editor.selection.active);
    }
    if (!root) {
      root = await vscode.window.showQuickPick(
        graph.nodes.filter((n) => !n.pseudo).map((n) => n.id).sort(),
        { placeHolder: 'Flow Lens: pick the screen to centre the flow graph on' }
      );
    }
    if (!root) return undefined;

    this.root = root;
    this.broadcast({ type: 'init', graph: this.graph, root, settings: this.settings() });
    this.broadcastActive();
    return root;
  }

  async rescan(): Promise<void> {
    this.graph = undefined;
    await this.ensureGraph();
    if (this.root) {
      this.broadcast({ type: 'init', graph: this.graph, root: this.root, settings: this.settings() });
      this.broadcastActive();
    } else {
      this.broadcastEmpty();
    }
  }

  private rescanRunning = false;
  private rescanQueued = false;

  /** Quiet rescan that preserves the webview's expansion state. */
  private async backgroundRescan(): Promise<void> {
    if (this.rescanRunning) {
      this.rescanQueued = true;
      return;
    }
    this.rescanRunning = true;
    try {
      this.graph = await this.adapter.scan();
    } catch {
      // keep the stale graph rather than erroring on a background pass
    } finally {
      this.rescanRunning = false;
    }
    if (this.rescanQueued) {
      this.rescanQueued = false;
      this.scheduleBackgroundRescan();
      return;
    }
    if (this.root) {
      this.broadcast({ type: 'graph', graph: this.graph, root: this.root, settings: this.settings() });
      this.broadcastActive();
    }
  }

  private async ensureGraph(): Promise<FlowGraph | undefined> {
    if (this.graph) return this.graph;
    if (!this.scanning) {
      this.broadcast({ type: 'scanning' });
      this.scanning = this.adapter.scan().finally(() => (this.scanning = undefined));
      void this.scanning.then((graph) => {
        this.graph = graph;
        // A sidebar opened during startup indexing would otherwise stay on
        // the spinner forever — hand it the ready-to-pick empty state.
        if (!this.root) this.broadcastEmpty();
      });
    }
    this.graph = await this.scanning;
    return this.graph;
  }

  private screenList(): string[] {
    return (this.graph?.nodes ?? [])
      .filter((n) => !n.pseudo)
      .map((n) => n.id)
      .sort();
  }

  private broadcastEmpty(): void {
    this.broadcast({ type: 'empty', settings: this.settings(), screens: this.screenList() });
  }

  private settings() {
    const cfg = vscode.workspace.getConfiguration('flowLens');
    return {
      arrowStyle: cfg.get<string>('arrowStyle') ?? 'curved',
      crossingArcs: cfg.get<boolean>('crossingArcs') ?? true,
      autoArrange: cfg.get<boolean>('autoArrange') ?? true,
      orientation: cfg.get<string>('orientation') ?? 'horizontal',
      focusMode: cfg.get<boolean>('focusMode') ?? false,
      focusedEdges: cfg.get<boolean>('focusedEdges') ?? true,
      showBackEdges: cfg.get<boolean>('showBackEdges') ?? true,
      backFunctions: cfg.get<string[]>('backFunctions') ?? ['goBack', 'pop', 'popToTop'],
    };
  }

  private screensForFile(fsPath: string): string[] {
    return this.graph?.fileScreens?.[fsPath] ?? [];
  }

  private broadcastActive(editor: vscode.TextEditor | undefined = vscode.window.activeTextEditor): void {
    if (!this.graph) return;
    const ids = editor ? this.screensForFile(editor.document.uri.fsPath) : [];
    this.broadcast({ type: 'active', ids });
  }

  private broadcast(message: unknown): void {
    for (const webview of this.surfaces) {
      void webview.postMessage(message);
    }
  }

  private async onMessage(webview: vscode.Webview, msg: WebviewMessage): Promise<void> {
    switch (msg.type) {
      case 'ready': {
        if (this.scanning) {
          void webview.postMessage({ type: 'scanning' });
        } else if (this.graph && this.root) {
          void webview.postMessage({
            type: 'init',
            graph: this.graph,
            root: this.root,
            settings: this.settings(),
          });
          this.broadcastActive();
        } else {
          void webview.postMessage({
            type: 'empty',
            settings: this.settings(),
            screens: this.screenList(),
          });
        }
        break;
      }
      case 'setRoot': {
        const graph = await this.ensureGraph();
        if (!graph || !graph.nodes.some((n) => n.id === msg.id)) break;
        this.root = msg.id;
        this.broadcast({ type: 'init', graph, root: msg.id, settings: this.settings() });
        this.broadcastActive();
        break;
      }
      case 'open': {
        try {
          const doc = await vscode.workspace.openTextDocument(msg.file);
          // Open in the last real editor group, never on top of the graph.
          const editor = await vscode.window.showTextDocument(doc, {
            viewColumn: this.lastEditorColumn,
            preview: true,
          });
          if (msg.line !== undefined) {
            const pos = new vscode.Position(msg.line, 0);
            editor.selection = new vscode.Selection(pos, pos);
            editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
          }
        } catch {
          vscode.window.showWarningMessage(`Flow Lens: could not open ${msg.file}`);
        }
        break;
      }
      case 'setSetting': {
        if (!WEBVIEW_SETTINGS.has(msg.key)) break;
        await vscode.workspace
          .getConfiguration('flowLens')
          .update(msg.key, msg.value, vscode.ConfigurationTarget.Global);
        break;
      }
      case 'refresh': {
        await this.rescan();
        break;
      }
      case 'findFlowsFromActiveEditor': {
        await vscode.commands.executeCommand('flowLens.findAllFlows');
        break;
      }
    }
  }
}
