import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Cross-origin isolation gives performance.now() microsecond precision. Without it, the
// sub-millisecond query timings are rounded to 0.1 ms and the ratios mean little.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

export default defineConfig({
  server: { headers: isolation },
  preview: { headers: isolation },
  plugins: [react()],
  // PGlite loads its own wasm and data files; pre-bundling breaks those paths.
  optimizeDeps: { exclude: ['@electric-sql/pglite'] },
  worker: { format: 'es' },
})
