import { rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { build } from "esbuild";

const out = "test/.built.mjs";
await build({ entryPoints: ["test/audit.test.ts"], outfile: out, bundle: true, platform: "node", format: "esm", packages: "external", logLevel: "error" });
const { status } = spawnSync(process.execPath, ["--test", out], { stdio: "inherit" });
rmSync(out);
process.exit(status ?? 1);
