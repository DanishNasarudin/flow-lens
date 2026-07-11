import * as vscode from 'vscode';

export function graphHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'main.js'));
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'style.css'));
  const nonce = getNonce();

  return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link href="${styleUri}" rel="stylesheet" />
  <title>Flow Lens</title>
</head>
<body>
  <div id="empty">
    <p>No flow yet.</p>
    <p>Open a screen file and run <strong>Find All Flows</strong> (right-click menu or command palette).</p>
    <button id="findFlows">Find All Flows</button>
    <div id="pickWrap" hidden>
      <p class="muted">…or pick a screen to start from:</p>
      <select id="rootPick">
        <option value="">— choose a screen —</option>
      </select>
    </div>
  </div>
  <div id="status">
    <span class="spinner"></span>
    <span>Scanning navigation flows…</span>
  </div>
  <svg id="canvas"></svg>

  <div id="panelView" class="panel">
    <span class="handle" title="Drag to dock this panel on any side">⠿</span>
    <button id="viewBtn" title="View options — arrows, arcs, arrange, layout">View ▾</button>
    <button id="focusBtn" class="icon" title="Focus mode — the graph follows the active file">◎</button>
  </div>

  <div id="panelArrange" class="panel">
    <span class="handle" title="Drag to dock this panel on any side">⠿</span>
    <span class="grp">
      <button id="histBack" class="icon" title="Undo last graph action (⌘Z)" disabled>◀</button>
      <button id="histFwd" class="icon" title="Redo (⇧⌘Z)" disabled>▶</button>
    </span>
    <span class="grp">
      <span class="grp-label" title="Node spacing">↔</span>
      <button id="gapMinus" class="icon" title="Decrease node spacing">−</button>
      <button id="gapPlus" class="icon" title="Increase node spacing">+</button>
    </span>
    <button id="rearrange" class="icon" title="Re-arrange nodes automatically (clears dragged positions, keeps expansion)">⇄</button>
  </div>

  <div id="panelZoom" class="panel">
    <span class="handle" title="Drag to dock this panel on any side">⠿</span>
    <span class="grp-label" title="Zoom">🔍</span>
    <button id="zoomOut" class="icon" title="Zoom out">−</button>
    <button id="zoomIn" class="icon" title="Zoom in">+</button>
    <button id="fit" class="icon" title="Fit graph to view">⛶</button>
  </div>

  <div id="viewMenu" class="menu" hidden>
    <div class="menu-label">Arrows</div>
    <div class="seg" id="segArrow">
      <button data-v="curved">Curved</button><button data-v="sharp">Sharp</button><button data-v="elbow">Elbow</button>
    </div>
    <label class="check"><input type="checkbox" id="optArcs" /> Crossing arcs</label>
    <label class="check"><input type="checkbox" id="optAuto" /> Auto-arrange</label>
    <label class="check" title="Only draw arrows touching the focused node (⇧+click nodes to reveal connections between them)"><input type="checkbox" id="optFocusEdges" /> Focused arrows only</label>
    <label class="check" title="Show synthesized back arrows (dashed goBack/pop). Turn off to see only explicitly targeted navigation"><input type="checkbox" id="optBackEdges" /> Back arrows (goBack/pop)</label>
    <div class="menu-label">Layout</div>
    <div class="seg" id="segOrient">
      <button data-v="horizontal">Horizontal</button><button data-v="vertical">Vertical</button>
    </div>
    <div class="menu-divider"></div>
    <button class="menu-item" id="rescanItem" title="Re-index the workspace (usually unnecessary — the index refreshes automatically on file changes)">↻ Rescan workspace</button>
  </div>

  <div id="nodeMenu" class="menu" hidden>
    <button class="menu-item" id="ctxFocus">Focus on this node <span class="menu-hint">⌥+click · F</span></button>
    <button class="menu-item" id="ctxOpen">Open file <span class="menu-hint">⌘+click</span></button>
  </div>

  <div id="snackbar"></div>

  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

function getNonce(): string {
  let text = '';
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}
