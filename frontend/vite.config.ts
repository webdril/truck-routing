import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In dev, the API runs on Django at :8000; in production Django serves this build.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": "http://127.0.0.1:8000" } },
  // The map chunk is MapLibre GL itself (about 275 KB gzipped), already loaded lazily.
  build: { chunkSizeWarningLimit: 1100 },
});
