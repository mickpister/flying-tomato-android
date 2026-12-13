import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");

export default defineConfig({
  root: path.join(here, "web"),
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.join(repo, "src") } },
  build: {
    outDir: path.join(here, "app/src/main/assets/www"),
    emptyOutDir: true,
    assetsDir: "assets",
  },
});
