import * as vscode from 'vscode';
import { FlowController } from './controller';
import { checkForUpdates } from './update';
import { openFlowPanel } from './webview/flowPanel';
import { FlowViewProvider } from './webview/flowViewProvider';

export function activate(context: vscode.ExtensionContext): void {
  const controller = new FlowController();

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      FlowViewProvider.viewType,
      new FlowViewProvider(context.extensionUri, controller),
      { webviewOptions: { retainContextWhenHidden: true } }
    ),

    vscode.commands.registerCommand('flowLens.findAllFlows', async () => {
      // Capture the editor before the sidebar steals focus.
      const editor = vscode.window.activeTextEditor;
      // Always render in the sidebar (like Find All References) — this also
      // flips the activity bar to Flow Lens if another sidebar is showing.
      // The tab view is opened explicitly via the ↗ button.
      await vscode.commands.executeCommand('flowLens.flowView.focus');
      await controller.findFlows(editor);
    }),

    vscode.commands.registerCommand('flowLens.openPanel', () => {
      openFlowPanel(context.extensionUri, controller);
    }),

    vscode.commands.registerCommand('flowLens.refresh', () => controller.rescan()),

    vscode.commands.registerCommand('flowLens.checkForUpdates', () =>
      checkForUpdates(context, true)
    )
  );

  // Index in the background on startup so the first "Find All Flows" is instant.
  void controller.prewarm();
  // Sideloaded install (GitHub Releases) — check for new versions ourselves.
  void checkForUpdates(context);
}

export function deactivate(): void {}
