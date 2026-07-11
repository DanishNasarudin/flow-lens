import * as fs from 'fs/promises';
import * as https from 'https';
import * as os from 'os';
import * as path from 'path';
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

let channel: vscode.OutputChannel | undefined;
function log(msg: string): void {
  channel ??= vscode.window.createOutputChannel('Flow Lens');
  channel.appendLine(`[update] ${new Date().toISOString()} ${msg}`);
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
  } catch (err) {
    log(`release check failed: ${String(err)}`);
    return; // offline / rate limited — try again next interval
  }

  const latest = release.tag_name?.replace(/^v/, '');
  const current = context.extension.packageJSON.version as string;
  if (!latest || !isNewer(latest, current)) {
    if (force) {
      void vscode.window.showInformationMessage(`Flow Lens is up to date (v${current}).`);
    }
    return;
  }
  if (!force && context.globalState.get<string>(SKIPPED_KEY) === latest) return;

  const asset = release.assets?.find((a) => a.name.endsWith('.vsix'));
  if (!asset) {
    log(`v${latest} has no .vsix asset — skipping`);
    return;
  }

  if (mode === 'auto') {
    try {
      await installVsix(asset.browser_download_url, latest);
      void vscode.window
        .showInformationMessage(`Flow Lens updated to v${latest}. Reload to apply.`, 'Reload')
        .then((pick) => {
          if (pick === 'Reload') void vscode.commands.executeCommand('workbench.action.reloadWindow');
        });
    } catch (err) {
      log(`auto update failed: ${String(err)}`);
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
      await installVsix(url, latest);
      await vscode.commands.executeCommand('workbench.action.reloadWindow');
    } catch (err) {
      log(`update failed: ${String(err)}`);
      const vsixPath = lastDownloadedVsix;
      const choice = await vscode.window.showErrorMessage(
        `Flow Lens: update failed (${shortMessage(err)}).`,
        ...(vsixPath ? ['Show Downloaded .vsix'] : []),
        'Open Releases Page',
        'Show Log'
      );
      if (choice === 'Show Downloaded .vsix' && vsixPath) {
        // Right-click the file → "Install Extension VSIX", or drag it onto the
        // Extensions view.
        void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(vsixPath));
      } else if (choice === 'Open Releases Page') {
        void vscode.env.openExternal(vscode.Uri.parse(release.html_url));
      } else if (choice === 'Show Log') {
        channel?.show();
      }
    }
  } else if (pick === 'Release Notes') {
    void vscode.env.openExternal(vscode.Uri.parse(release.html_url));
  } else if (pick === 'Skip This Version') {
    await context.globalState.update(SKIPPED_KEY, latest);
  }
}

let lastDownloadedVsix: string | undefined;

async function installVsix(url: string, version: string): Promise<void> {
  log(`downloading ${url}`);
  const bytes = await download(url);
  log(`downloaded ${bytes.length} bytes`);

  // A corporate proxy can return an HTML block page with HTTP 200 — make sure
  // this is actually a zip (vsix) before handing it to VS Code.
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error(
      `downloaded file is not a valid .vsix (${bytes.length} bytes, magic ${Buffer.from(
        bytes.slice(0, 4)
      ).toString('hex')}) — a proxy may be intercepting the download`
    );
  }

  // VS Code's extension-management service only reads plain local file: URIs
  // ("No Servers" otherwise) — write to the OS temp dir with Node fs, never
  // to extension storage, whose URI scheme varies by environment.
  const dir = path.join(os.tmpdir(), 'flow-lens-updates');
  await fs.mkdir(dir, { recursive: true });
  const target = path.join(dir, `flow-lens-${version}.vsix`);
  await fs.writeFile(target, bytes);
  lastDownloadedVsix = target;
  log(`wrote ${target}`);

  const uri = vscode.Uri.file(target);
  try {
    await vscode.commands.executeCommand('workbench.extensions.installExtension', uri);
    log(`installed v${version} via workbench.extensions.installExtension`);
  } catch (err) {
    log(`installExtension failed: ${String(err)} — trying installFromVSIX`);
    // Same service underneath, but different argument handling; costs nothing.
    await vscode.commands.executeCommand('workbench.extensions.command.installFromVSIX', [uri]);
    log(`installed v${version} via installFromVSIX`);
  }
}

function shortMessage(err: unknown): string {
  const s = err instanceof Error ? err.message : String(err);
  return s.length > 140 ? s.slice(0, 140) + '…' : s;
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

function download(url: string): Promise<Buffer> {
  return request(url);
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
          return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        }
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      })
      .on('error', reject);
  });
}
