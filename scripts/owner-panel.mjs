import { build } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

// The private HTML is served by a Pages Function independently of the SPA.
// Keep all its JS (including React, auth and icons) in a single response.
// A cached entry from a previous release must never require deleted chunks.
export function ownerPanel() {
  let config
  return {
    name: 'owner-panel',
    apply: 'build',
    configResolved(resolved) { config = resolved },
    async generateBundle() {
      const { output } = await build({
        configFile: false,
        root: config.root,
        envDir: config.envDir,
        mode: config.mode,
        logLevel: 'error',
        publicDir: false,
        plugins: [react()],
        build: {
          write: false,
          rollupOptions: {
            input: resolve(config.root, 'src/desk/main.jsx'),
            output: { format: 'iife', inlineDynamicImports: true },
          },
        },
      })
      const entry = output.find(file => file.type === 'chunk' && file.isEntry)
      if (!entry || entry.imports.length || entry.dynamicImports.length || output.length !== 1) {
        this.error('The owner panel must build as a standalone script')
      }
      this.emitFile({ type: 'asset', fileName: 'assets/owner-panel.js', source: entry.code })
    },
  }
}
