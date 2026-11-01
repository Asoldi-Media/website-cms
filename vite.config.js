import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { existsSync, renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildClientCmsCss } from './scripts/client-cms-css.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));

/** True when the entry reaches the module through static imports only (it is part of the first paint). */
function inEntryGraph(id, getModuleInfo, seen) {
  if (seen.has(id)) return seen.get(id);
  seen.set(id, false);
  const info = getModuleInfo(id);
  const result = Boolean(info && (info.isEntry || info.importers.some((importer) => inEntryGraph(importer, getModuleInfo, seen))));
  seen.set(id, result);
  return result;
}

/**
 * Chunks: 'shell' holds everything the entry imports statically (React, the router, i18n, the
 * shell and the primitives it uses); each panel group under client/panels/<group>/ is its own
 * 'panel-<group>' chunk, loaded when one of its routes opens; GrapesJS and the email template
 * editor are 'email-editor', loaded only on #/marketing/email/templates. Every other module stays
 * with the chunk that needs it. Naming the entry graph keeps Rollup from moving modules the entry
 * shares with a panel into that panel's chunk, which would make the first paint load the panel.
 */
export function manualChunks(id, { getModuleInfo }) {
  const file = id.replace(/\\/g, '/');
  if (/\/node_modules\/grapesjs/.test(file) || file.includes('/client/panels/marketing/email-editor/')) return 'email-editor';
  const group = file.match(/\/client\/panels\/([^/]+)\//)?.[1];
  if (group) return `panel-${group}`;
  if (getModuleInfo(id)?.isEntry) return undefined;
  return inEntryGraph(id, getModuleInfo, new Map()) ? 'shell' : undefined;
}

export default defineConfig({
  root,
  base: '/admin/',
  plugins: [
    react(),
    {
      // The stylesheet of the package export './ClientCMS' (React hosts): scripts/client-cms-css.mjs.
      name: 'client-cms-css',
      apply: 'build',
      async generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'client-cms.css', source: await buildClientCmsCss({ root }) });
      },
    },
    {
      name: 'rename-admin-index',
      closeBundle() {
        const from = path.join(root, 'admin-dist', 'admin-index.html');
        const to = path.join(root, 'admin-dist', 'index.html');
        if (existsSync(from)) renameSync(from, to);
      },
    },
  ],
  build: {
    outDir: path.join(root, 'admin-dist'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      input: path.join(root, 'admin-index.html'),
      output: { manualChunks },
    },
  },
  optimizeDeps: {
    include: ['grapesjs', 'grapesjs-preset-newsletter'],
  },
});
