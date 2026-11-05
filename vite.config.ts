import { defineConfig } from "vitest/config";

export default defineConfig({
  // Library build of src/index.ts into dist/logfile.cjs and dist/logfile.mjs.
  // Declarations are not emitted here: `tsc --emitDeclarationOnly` writes
  // them afterwards and scripts/prune-types.mjs removes the unreachable ones.
  build: {
    lib: {
      entry: "src/index.ts",
      formats: ["es", "cjs"],
      fileName: (format) => (format === "es" ? "logfile.mjs" : "logfile.cjs"),
    },
    outDir: "dist",
    // dist also holds the committed declarations, which this build does not
    // produce. Emptying it would delete them until tsc runs.
    emptyOutDir: false,
    copyPublicDir: false,
    // The package supports Node 18, so nothing newer than it may be emitted.
    target: "node18",
    // Minification is a separate step (npm run build:minify), so `npm test`
    // can run the suite against a readable bundle first.
    minify: false,
    rolldownOptions: {
      // Node built-ins stay imports. Without this, library mode targets the
      // browser and swaps `fs` for an empty stub.
      external: ["fs", /^node:/],
      output: {
        // require("@mdaemon/logfile") returns the class itself, as it always
        // has, rather than a { default } namespace object.
        exports: "default",
        // The sources are ES modules, so always strict. The CommonJS bundle
        // must say so explicitly; rolldown's default only copies directives
        // that appear in the source, and an ES module never has one.
        strict: true,
      },
    },
  },
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.ts"],
    setupFiles: ["./vitest.setup.ts"],
  },
});
