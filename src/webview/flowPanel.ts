import * as vscode from 'vscode';
import { FlowController } from '../controller';
import { graphHtml } from './html';

let current: vscode.WebviewPanel | undefined;

export function openFlowPanel(
  extensionUri: vscode.Uri,
  controller: FlowController
): vscode.WebviewPanel {
  if (current) {
    current.reveal(vscode.ViewColumn.Beside, true);
    return current;
  }
  const panel = vscode.window.createWebviewPanel(
    'flowLens.panel',
    'Flow Lens',
    { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')],
    }
  );
  panel.webview.html = graphHtml(panel.webview, extensionUri);

  const disposables: vscode.Disposable[] = [];
  controller.attach(panel.webview, disposables);
  panel.onDidDispose(() => {
    current = undefined;
    for (const d of disposables) d.dispose();
  });

  current = panel;
  return panel;
}
