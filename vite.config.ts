import path from "node:path";
import { startupManifestPlugin } from "./scripts/startup-manifest";
import { defineConfig } from "vite";
import { cdnImagePlugin } from "./scripts/cdn-image";

export default defineConfig({
  base: "./",
  plugins: [cdnImagePlugin(), startupManifestPlugin()],
  build: {
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, "index.html"),
        vrTest: path.resolve(__dirname, "vr-test.html"),
      },
    },
  },
});
