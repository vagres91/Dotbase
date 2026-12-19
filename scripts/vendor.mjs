// Copies browser libraries from node_modules into src/, which is all Tauri ships.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'node_modules', 'astronomy-engine');
const source = ['astronomy.browser.min.js', 'astronomy.browser.js'].map((f) => join(dir, f)).find(existsSync);
if (!source) {
  console.error('astronomy-engine bulunamadı. Önce "npm install" çalıştır.');
  process.exit(1);
}
mkdirSync(join(root, 'src', 'vendor'), { recursive: true });
copyFileSync(source, join(root, 'src', 'vendor', 'astronomy.js'));
