import {defineConfig} from "vite"

export default defineConfig({
  base: "./",
  // BokehJS derives CSS class names from JavaScript class names: minification must keep them
  esbuild: {keepNames: true},
  build: {outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 4000, sourcemap: false, target: "es2022"},
  server: {port: 5173},
})
