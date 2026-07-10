import * as vscode from 'vscode';
import { FlowController } from '../controller';
import { graphHtml } from './html';

export class FlowViewProvider implements vscode.WebviewViewProvider {
  static readonly viewType = 'flowLens.flowView';

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly controller: FlowController
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media')],
    };
    view.webview.html = graphHtml(view.webview, this.extensionUri);

    const disposables: vscode.Disposable[] = [];
    this.controller.attach(view.webview, disposables);
    view.onDidDispose(() => {
      for (const d of disposables) d.dispose();
    });
  }
}
