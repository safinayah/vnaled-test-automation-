// Copies third-party browser libraries into the renderer/lib folder so the
// renderer can load them via a simple <script> tag (works offline & after packaging).
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const libDir = path.join(root, 'src', 'renderer', 'lib');
fs.mkdirSync(libDir, { recursive: true });

function copy(from, to) {
  try {
    fs.copyFileSync(from, to);
    console.log('[copy-vendor] copied ->', path.basename(to));
  } catch (e) {
    console.warn('[copy-vendor] could not copy', from, '-', e.message);
  }
}

// Chart.js (UMD build for <script> usage)
const chartCandidates = [
  path.join(root, 'node_modules', 'chart.js', 'dist', 'chart.umd.js'),
  path.join(root, 'node_modules', 'chart.js', 'dist', 'chart.umd.min.js'),
];
const chartSrc = chartCandidates.find((p) => fs.existsSync(p));
if (chartSrc) copy(chartSrc, path.join(libDir, 'chart.umd.min.js'));
else console.warn('[copy-vendor] chart.js not found in node_modules');
