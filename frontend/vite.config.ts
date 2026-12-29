import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  // The backend the dev server proxies to. Override it with BRIDGE_API_URL, either in the
  // environment or in frontend/.env.local, to use another port or the mock API
  // (scripts/mock-api.mjs).
  const env = loadEnv(mode, __dirname, 'BRIDGE_')
  const apiTarget = process.env.BRIDGE_API_URL || env.BRIDGE_API_URL || 'http://127.0.0.1:8080'

  return {
    plugins: [react()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    build: {
      rollupOptions: {
        output: {
          // Libraries every page needs go into their own files. They change far less often than
          // the application, so they stay cached across releases. The editor, the terminal and
          // the graph library are left alone: they are only loaded by the screens that use them.
          manualChunks(id: string) {
            if (!id.includes('/node_modules/')) return undefined
            if (/\/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom|@remix-run\/router)\//.test(id)) return 'react'
            if (/\/node_modules\/(@radix-ui|@floating-ui|cmdk|sonner|react-remove-scroll|react-remove-scroll-bar|react-style-singleton|use-callback-ref|use-sidecar|aria-hidden)\//.test(id)) return 'ui'
            if (id.includes('/node_modules/@tanstack/')) return 'query'
            return undefined
          },
        },
      },
    },
    server: {
      port: 3000,
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
          ws: true, // log, exec and aggregated-log streams are WebSockets
        },
      },
    },
  }
})
