// Copies browser libraries from node_modules into src/vendor, which is all Tauri ships.
import { copyFileSync, cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = (...p) => join(root, 'node_modules', ...p);
const out = join(root, 'src', 'vendor');
mkdirSync(out, { recursive: true });

const libs = [
  // [package, candidate files, target name]
  ['astronomy-engine', ['astronomy.browser.min.js', 'astronomy.browser.js'], 'astronomy.js'],
  ['leaflet', ['dist/leaflet.js'], 'leaflet.js'],
  ['leaflet', ['dist/leaflet.css'], 'leaflet.css'],
  ['satellite.js', ['dist/satellite.min.js', 'dist/satellite.js'], 'satellite.js'],
  ['hls.js', ['dist/hls.min.js', 'dist/hls.js'], 'hls.js'],
  // Pdev: PDF editing, PDF pages as pictures, Word → HTML, Excel / CSV.
  ['pdf-lib', ['dist/pdf-lib.min.js', 'dist/pdf-lib.js'], 'pdf-lib.js'],
  ['pdfjs-dist', ['build/pdf.min.js', 'build/pdf.js'], 'pdf.js'],
  ['pdfjs-dist', ['build/pdf.worker.min.js', 'build/pdf.worker.js'], 'pdf.worker.js'],
  ['mammoth', ['mammoth.browser.min.js', 'mammoth.browser.js'], 'mammoth.js'],
  ['xlsx', ['dist/xlsx.full.min.js'], 'xlsx.js'],
  // DB Map: MapLibre (the CSP build: its worker is a file, not a blob), PMTiles, Protomaps style.
  ['maplibre-gl', ['dist/maplibre-gl-csp.js'], 'maplibre-gl.js'],
  ['maplibre-gl', ['dist/maplibre-gl-csp-worker.js'], 'maplibre-gl-worker.js'],
  ['maplibre-gl', ['dist/maplibre-gl.css'], 'maplibre-gl.css'],
  ['pmtiles', ['dist/pmtiles.js'], 'pmtiles.js'],
  ['@protomaps/basemaps', ['dist/basemaps.js'], 'basemaps.js'],
];
let missing = false;
for (const [pkg, files, target] of libs) {
  const source = files.map((f) => nm(pkg, f)).find(existsSync);
  if (!source) { console.error(`${pkg} bulunamadı. Önce "npm install" çalıştır.`); missing = true; continue; }
  copyFileSync(source, join(out, target));
}
if (existsSync(nm('leaflet', 'dist', 'images'))) cpSync(nm('leaflet', 'dist', 'images'), join(out, 'images'), { recursive: true });
if (missing) process.exit(1);
