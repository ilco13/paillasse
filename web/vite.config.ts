import {defineConfig} from "vite"

export default defineConfig({
  base: "./",
  build: {outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 4000, sourcemap: false, target: "es2022"},
  server: {port: 5173},
})
