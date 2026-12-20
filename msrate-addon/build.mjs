// Builds dist/_worker.js (one file, the HTML page inside) for the ms-rate Pages project.
import { build } from 'esbuild';
await build({ entryPoints: ['worker.js'], bundle: true, format: 'esm', outfile: 'dist/_worker.js', loader: { '.html': 'text', '.userscript': 'text' }, minify: false, target: 'es2022', platform: 'neutral' });
console.log('dist/_worker.js built');
