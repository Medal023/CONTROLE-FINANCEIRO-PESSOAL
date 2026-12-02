import { build } from 'esbuild';

await build({
  entryPoints: ['dist/app.js'],
  outfile: 'dist/app.bundle.js',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  sourcemap: false,
});
