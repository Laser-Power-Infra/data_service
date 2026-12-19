import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// npm run dev: the runner (cargo run / docker) listens on 8080; only /api needs proxying.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": "http://localhost:8080" } },
});
