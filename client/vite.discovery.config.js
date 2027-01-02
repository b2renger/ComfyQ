import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The result components as one classic script for Discovery's Gallery: a page opened from
// a file, with no server beside it to load a second file from (src/discovery/view.jsx).
export default defineConfig({
  plugins: [react()],
  // A library build leaves this for the page that uses it, and React then takes its
  // slow development half.
  define: { 'process.env.NODE_ENV': '"production"' },
  publicDir: false,
  build: {
    target: 'chrome130',     // Electron's own, never an older browser
    outDir: '../desktop/renderer/viewer',
    emptyOutDir: true,
    lib: { entry: 'src/discovery/view.jsx', formats: ['iife'], name: 'ComfyQView', fileName: () => 'view.js' },
  },
})
