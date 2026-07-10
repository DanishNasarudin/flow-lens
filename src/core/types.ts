import * as vscode from 'vscode';

/** A screen (route) in the navigation graph. */
export interface ScreenNode {
  /** Route name as registered with the navigator, e.g. "Home". */
  id: string;
  /** Component identifier the route renders, if detected, e.g. "HomeScreen". */
  componentName?: string;
  /** Absolute path of the file defining the screen component. */
  file?: string;
  /** Whether this is a pseudo-node for unattributed call sites, e.g. "(useCheckout.ts)". */
  pseudo?: boolean;
}

/** A navigation call connecting two screens. */
export interface FlowEdge {
  from: string;
  to: string;
  /** Navigation function used, e.g. "navigate", "replace", "goBack". */
  label: string;
  /** Call site, for jump-to-source. */
  file?: string;
  line?: number;
  /** True for edges inferred rather than read from a call target (e.g. goBack). */
  synthetic?: boolean;
}

export interface FlowGraph {
  nodes: ScreenNode[];
  edges: FlowEdge[];
  /**
   * Absolute file path -> screen ids that file belongs to (screen component
   * files and files they import). Used to highlight the active editor's
   * screen in the graph.
   */
  fileScreens?: Record<string, string[]>;
}

/**
 * A navigation-library adapter. Implement this to support another router
 * (e.g. Next.js router, expo-router) without touching the rest of the extension.
 */
export interface NavigationAdapter {
  readonly id: string;
  readonly displayName: string;
  /** Scan the workspace and build the full flow graph. */
  scan(token?: vscode.CancellationToken): Promise<FlowGraph>;
  /** Best-effort mapping of an open document (and cursor) to a screen id in the graph. */
  screenForDocument(
    graph: FlowGraph,
    doc: vscode.TextDocument,
    pos?: vscode.Position
  ): string | undefined;
}

export function lineOf(text: string, index: number): number {
  let line = 0;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}
