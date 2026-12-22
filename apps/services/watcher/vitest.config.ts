import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["watcher/**/*.{test,spec}.ts"],
  },
});
