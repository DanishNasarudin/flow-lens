import * as vscode from 'vscode';
import { NavigationAdapter } from '../core/types';
import { ReactNavigationAdapter } from './reactNavigation';

const registry = new Map<string, () => NavigationAdapter>([
  ['react-navigation', () => new ReactNavigationAdapter()],
  // Future adapters register here, e.g.:
  // ['nextjs-router', () => new NextJsRouterAdapter()],
]);

export function createAdapter(): NavigationAdapter {
  const id = vscode.workspace.getConfiguration('flowLens').get<string>('adapter') ?? 'react-navigation';
  const factory = registry.get(id) ?? registry.get('react-navigation')!;
  return factory();
}
