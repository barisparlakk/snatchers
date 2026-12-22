import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "apps/*/{src,app,game,lib,components,faucet,metadata,watcher,hosted}/**/*.{test,spec}.{ts,tsx}",
      "packages/*/{src,codegen,map}/**/*.{test,spec}.{ts,tsx}",
    ],
    exclude: ["**/node_modules/**", "**/dist/**", "**/.next/**", "reference/**"],
  },
});
