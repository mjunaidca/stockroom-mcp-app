// One build for the whole Worker: the Cloudflare plugin builds src/index.ts
// (the Worker: /mcp, /api/auth, /.well-known) and Vite builds the React pages
// in web/ into static assets the same Worker serves.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./web", import.meta.url)) },
  },
  // Same port as `wrangler dev`, so BETTER_AUTH_URL in .dev.vars stays right.
  server: { port: 8787, strictPort: true },
});
