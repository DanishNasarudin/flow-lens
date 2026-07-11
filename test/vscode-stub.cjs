const fs = require('fs');
const path = require('path');

const FIXTURE = process.env.FIXTURE_DIR;

const DEFAULTS = {
  exclude: '{**/node_modules/**}',
  navigationFunctions: ['navigate', 'push', 'replace', 'popTo', 'jumpTo'],
  backFunctions: ['goBack', 'pop', 'popToTop'],
  strictNavigationFunctions: ['push', 'replace', 'pop'],
  attributionDepth: 2,
  screenPatterns: [],
  adapter: 'react-navigation',
  arrowStyle: 'curved',
};

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (/\.(tsx?|jsx?)$/.test(entry.name)) out.push(p);
  }
  return out;
}

module.exports = {
  workspace: {
    getConfiguration: () => ({ get: (key) => DEFAULTS[key] }),
    findFiles: async () => walk(FIXTURE).map((fsPath) => ({ fsPath })),
    fs: { readFile: async (uri) => fs.readFileSync(uri.fsPath) },
    onDidChangeConfiguration: () => ({ dispose() {} }),
  },
  Position: class {},
  Range: class {},
};
