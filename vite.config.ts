import { defineConfig } from "vitest/config";
import solid from "vite-plugin-solid";

export default defineConfig({
  plugins: [
    solid(),
    // KaTeX offers each font three times. Both of our browsers take the smallest.
    { name: "small-katex", enforce: "pre", transform: (code, id) => (id.includes("katex.min.css") ? code.replace(/,url\([^)]*\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g, "") : undefined) },
  ],
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  // WebView2 on Windows, and Safari 16.4 or newer on the Mac
  build: { target: ["es2022", "chrome111", "safari16.4"], chunkSizeWarningLimit: 700 },
  test: { environment: "jsdom", include: ["tests/**/*.test.{ts,tsx}"], restoreMocks: true },
});
