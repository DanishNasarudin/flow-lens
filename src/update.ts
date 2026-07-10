import * as https from 'https';
import * as vscode from 'vscode';

const REPO = 'DanishNasarudin/flow-lens';
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6h between checks
const LAST_CHECK_KEY = 'flowLens.lastUpdateCheck';
const SKIPPED_KEY = 'flowLens.skippedVersion';

interface Release {
  tag_name: string;
  html_url: string;
  assets: { name: string; browser_download_url: string }[];
}

/**
 * Flow Lens is distributed via GitHub Releases rather than the marketplace,
 * so VS Code won't auto-update it. This checker fills that gap:
 *  - flowLens.autoUpdate = "prompt" (default): notify with install button
 *  - "auto": download + install silently, then offer a reload
 *  - "off": never check
 */
export async function checkForUpdates(
  context: vscode.ExtensionContext,
  force = false
): Promise<void> {
  const mode = vscode.workspace.getConfiguration('flowLens').get<string>('autoUpdate') ?? 'prompt';
  if (mode === 'off' && !force) return;

  const last = context.globalState.get<number>(LAST_CHECK_KEY, 0);
  if (!force && Date.now() - last < CHECK_INTERVAL_MS) return;
  await context.globalState.update(LAST_CHECK_KEY, Date.now());

  let release: Release;
  try {
    release = await getJson(`https://api.github.com/repos/${REPO}/releases/latest`);
  } catch {
    return; // offline / rate limited — try again next interval
  }

  const latest = release.tag_name?.replace(/^v/, '');
  const current = context.extension.packageJSON.version as string;
  if (!latest || !isNewer(latest, current)) return;
  if (!force && context.globalState.get<string>(SKIPPED_KEY) === latest) return;

  const asset = release.assets?.find((a) => a.name.endsWith('.vsix'));
  if (!asset) return;

  if (mode === 'auto') {
    try {
      await installVsix(context, asset.browser_download_url, latest);
      void vscode.window
        .showInformationMessage(`Flow Lens updated to v${latest}. Reload to apply.`, 'Reload')
        .then((pick) => {
          if (pick === 'Reload') void vscode.commands.executeCommand('workbench.action.reloadWindow');
        });
    } catch {
      // fall through to a prompt so the user can install manually
      void promptInstall(context, release, asset.browser_download_url, latest);
    }
    return;
  }

  void promptInstall(context, release, asset.browser_download_url, latest);
}

async function promptInstall(
  context: vscode.ExtensionContext,
  release: Release,
  url: string,
  latest: string
): Promise<void> {
  const pick = await vscode.window.showInformationMessage(
    `Flow Lens v${latest} is available (you have v${context.extension.packageJSON.version}).`,
    'Install & Reload',
    'Release Notes',
    'Skip This Version'
  );
  if (pick === 'Install & Reload') {
    try {
      await installVsix(context, url, latest);
      await vscode.commands.executeCommand('workbench.action.reloadWindow');
    } catch (err) {
      void vscode.window.showErrorMessage(
        `Flow Lens: update failed (${String(err)}). Download the .vsix manually from GitHub Releases.`
      );
    }
  } else if (pick === 'Release Notes') {
    void vscode.env.openExternal(vscode.Uri.parse(release.html_url));
  } else if (pick === 'Skip This Version') {
    await context.globalState.update(SKIPPED_KEY, latest);
  }
}

async function installVsix(
  context: vscode.ExtensionContext,
  url: string,
  version: string
): Promise<void> {
  const bytes = await download(url);
  await vscode.workspace.fs.createDirectory(context.globalStorageUri);
  const target = vscode.Uri.joinPath(context.globalStorageUri, `flow-lens-${version}.vsix`);
  await vscode.workspace.fs.writeFile(target, bytes);
  await vscode.commands.executeCommand('workbench.extensions.installExtension', target);
}

/** a > b for dotted numeric versions. */
function isNewer(a: string, b: string): boolean {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

function getJson<T = any>(url: string): Promise<T> {
  return request(url).then((buf) => JSON.parse(buf.toString('utf8')));
}

function download(url: string): Promise<Uint8Array> {
  return request(url).then((buf) => new Uint8Array(buf));
}

function request(url: string, redirects = 0): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('too many redirects'));
    https
      .get(url, { headers: { 'User-Agent': 'flow-lens-vscode' } }, (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          resolve(request(res.headers.location, redirects + 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      })
      .on('error', reject);
  });
}
