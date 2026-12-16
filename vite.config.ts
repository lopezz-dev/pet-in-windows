import { defineConfig } from "vite";
import { resolve } from "node:path";

// Tauri expects a fixed port and doesn't want the terminal cleared.
export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        settings: resolve(import.meta.dirname, "settings.html"),
        dock: resolve(import.meta.dirname, "dock.html"),
        desk: resolve(import.meta.dirname, "desk.html"),
      },
    },
  },
});
