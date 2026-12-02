import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      // react-native's entry point is Flow and cannot run in Node; tests use a small stand-in.
      "react-native": path.resolve(import.meta.dirname, "test/mocks/react-native.ts"),
    },
  },
  test: {
    environment: "node",
    testTimeout: 30000,
    hookTimeout: 120000,
  },
});
