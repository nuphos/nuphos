import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'test-fixtures/docx-preview',
  plugins: [react()],
  server: { host: '127.0.0.1', port: 52388, strictPort: true, fs: { allow: ['../..'] } },
})
