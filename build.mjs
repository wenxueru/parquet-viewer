import { build } from 'esbuild';

await Promise.all([
  build({
    entryPoints: {
      extension: 'src/extension.ts',
      'parquet-worker': 'src/readerWorker.ts',
    },
    bundle: true,
    platform: 'node',
    target: 'node18',
    format: 'cjs',
    external: ['vscode'],
    outExtension: { '.js': '.cjs' },
    outdir: 'dist',
  }),
  build({
    entryPoints: ['src/webview.ts'],
    bundle: true,
    target: 'chrome114',
    platform: 'browser',
    outfile: 'dist/webview.js',
  }),
]);
