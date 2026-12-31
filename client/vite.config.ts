import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  build: {
    // The MailPulse server serves ../public, so a build is live after a refresh.
    outDir: "../public",
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
  },
  server: {
    // Keep the browser's Host header: the server rejects requests whose Origin doesn't match it.
    proxy: { "/api": { target: "http://127.0.0.1:3000", changeOrigin: false } },
  },
})
