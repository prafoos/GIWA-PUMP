import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const projectRoot = dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: projectRoot,
  envDir: projectRoot,
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
  server: { fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**'] } },
})
