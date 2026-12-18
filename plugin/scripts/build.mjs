import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
const { name } = JSON.parse(readFileSync('package.json', 'utf8'))
await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  outfile: 'dist/index.mjs',
  external: ['@deepseek-ai/*'],
})
await build({
  entryPoints: ['src/client.tsx'],
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  target: 'es2022',
  external: ['react', 'react/jsx-runtime', 'react-dom'],
  loader: { '.css': 'text' },
  outfile: 'dist/client.js',
  define: { 'process.env.NODE_ENV': '"production"' },
  banner: {
    js: `window.__ModuleLoader__.load({id:${JSON.stringify(name)},factory: (require) => {const module = {exports: {}}; const exports = module.exports;`,
  },
  footer: { js: 'return module.exports; }});' },
})
await build({
  entryPoints: ['src/cli.ts'],
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  outfile: 'dist/grove.mjs',
  banner: { js: '#!/usr/bin/env node' },
})
const { chmodSync } = await import('node:fs')
chmodSync('dist/grove.mjs', 0o755)
