import { build } from "esbuild";
await build({
  entryPoints: ["src/main.js"],
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  outfile: "dist/action.cjs",
  legalComments: "none",
  minify: false,
  logLevel: "info",
});
