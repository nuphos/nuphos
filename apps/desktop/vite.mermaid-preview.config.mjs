import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  root: 'test-fixtures/mermaid-preview',
  plugins: [react()],
  server: { host: '127.0.0.1', port: 52389, strictPort: true, fs: { allow: ['../..'] } },
})
