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
      const openIn = vscode.workspace.getConfiguration('flowLens').get<string>('openIn') ?? 'panel';
      // Open surfaces first so they are attached when the graph broadcasts.
      if (openIn === 'panel' || openIn === 'both') {
        openFlowPanel(context.extensionUri, controller);
      }
      if (openIn === 'sidebar' || openIn === 'both') {
        await vscode.commands.executeCommand('flowLens.flowView.focus');
      }
      await controller.findFlows(vscode.window.activeTextEditor);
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
