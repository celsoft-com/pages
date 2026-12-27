import { platform } from "@celsoft/platform/vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";

// The admin is a browser app bundled into dist/, which platform.jsonc serves before the Worker,
// with public/'s files copied in beside it. `platform dev` runs Vite with the Worker's paths
// forwarded to the local Worker. The bundle goes under /admin/assets, because /assets is the site's
// own route for uploaded files and would shadow it.
//
// The drop page's script and stylesheet go beside it under names that never change, since the Worker writes
// the page that loads them (src/drop-page.ts) and cannot know a hash.
const FIXED = ["drop.js", "drop.css"];
const named = (name: string) => `admin/assets/${FIXED.includes(name) ? "[name]" : "[name]-[hash]"}[extname]`;

// Service Dark is used as it ships, so its warnings are not this repo's to fix.
const onwarn = (warning: { filename?: string }, warn: (warning: never) => void) => {
  if (!warning.filename?.includes("service-dark")) warn(warning as never);
};

export default defineConfig({
  plugins: [platform(), svelte({ onwarn })],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    assetsDir: "admin/assets",
    rollupOptions: {
      input: { admin: "admin/index.html", drop: "drop-page/main.js" },
      output: {
        entryFileNames: (chunk) => `admin/assets/${chunk.name === "drop" ? "drop" : "[name]-[hash]"}.js`,
        assetFileNames: (asset) => named(asset.names[0] ?? ""),
      },
    },
  },
});
