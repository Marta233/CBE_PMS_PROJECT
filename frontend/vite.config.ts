import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// /api is proxied to the FastAPI backend so the browser stays same-origin.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': process.env.PMS_API_PROXY ?? 'http://127.0.0.1:8000',
    },
  },
})
