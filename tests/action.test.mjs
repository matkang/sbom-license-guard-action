import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(here, "..");
const bundle = path.join(rootDir, "dist", "action.cjs");

const licenses = require("../src/licenses.js");
const scanner = require("../src/scanner.js");
const policy = require("../src/policy.js");
const cdx = require("../src/cyclonedx.js");
const sarif = require("../src/sarif.js");

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), "slg-")); }
function write(dir, name, content) {
  const p = path.join(dir, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  return p;
}
const tier = (e) => licenses.classify(e).tier;
const find = (pkgs, name) => pkgs.find((p) => p.name === name);

function fixtureRepo() {
  const d = tmpdir();
  write(d, "web/package.json", { name: "web", version: "1.0.0", license: "MIT", dependencies: { "left-pad": "1.3.0" } });
  write(d, "web/package-lock.json", {
    name: "web", version: "1.0.0", lockfileVersion: 3,
    packages: {
      "": { name: "web", version: "1.0.0", license: "MIT" },
      "node_modules/@scope/pkg": { version: "2.0.0", license: "Apache-2.0" },
      "node_modules/permissive-lib": { version: "1.2.3", license: "MIT" },
      "node_modules/weak-lib": { version: "0.4.0", license: "MPL-2.0" },
      "node_modules/nol": { version: "0.1.0" },
      "node_modules/dual": { version: "1.0.0", licenses: [{ type: "MIT" }, { type: "GPL-2.0" }] },
    },
  });
  write(d, "py/requirements.txt", "# c\nrequests==2.31.0\nFlask>=2.0,<3\nDjango[argon2]==4.2.1 ; python_version >= \"3.8\"\n-r extra.txt\ngit+https://github.com/x/y.git#egg=y\n");
  write(d, "py/extra.txt", "urllib3==2.0.0 \\\n    --hash=sha256:ff\n");
  write(d, "py/pyproject.toml", "[project]\nname = \"pyapp\"\nversion = \"0.2.0\"\nlicense = { text = \"Apache-2.0\" }\ndependencies = [\n  \"httpx>=0.27\",\n  \"pydantic==2.5.0\",\n]\n\n[tool.poetry.dependencies]\npython = \"^3.11\"\nrich = \"^13.0\"\n");
  write(d, "gomod/go.mod", "module github.com/acme/app\n\ngo 1.22\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.9.1\n\tgolang.org/x/sync v0.6.0 // indirect\n)\n\nrequire github.com/stretchr/testify v1.8.4\n");
  write(d, "rust/Cargo.toml", "[package]\nname = \"rustapp\"\nversion = \"0.1.0\"\nlicense = \"MIT OR Apache-2.0\"\n\n[dependencies]\nserde = { version = \"1.0\", features = [\"derive\"] }\n");
  write(d, "rust/Cargo.lock", "version = 3\n\n[[package]]\nname = \"rustapp\"\nversion = \"0.1.0\"\n\n[[package]]\nname = \"serde\"\nversion = \"1.0.197\"\nsource = \"registry+https://github.com/rust-lang/crates.io-index\"\n\n[[package]]\nname = \"tokio\"\nversion = \"1.36.0\"\nsource = \"registry+https://github.com/rust-lang/crates.io-index\"\n");
  return d;
}

function runBundle(inputs, extraEnv = {}) {
  const dir = tmpdir();
  const output = path.join(dir, "out.txt");
  const summary = path.join(dir, "summary.md");
  fs.writeFileSync(output, "");
  fs.writeFileSync(summary, "");
  const env = { ...process.env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, ...extraEnv };
  delete env.GITHUB_WORKSPACE;
  if (extraEnv.GITHUB_WORKSPACE) env.GITHUB_WORKSPACE = extraEnv.GITHUB_WORKSPACE;
  for (const k of Object.keys(env)) if (k.startsWith("INPUT_")) delete env[k];
  for (const [k, v] of Object.entries(inputs)) env["INPUT_" + k.toUpperCase()] = String(v);
  const r = spawnSync(process.execPath, [bundle], { encoding: "utf8", env, cwd: extraEnv.cwd || rootDir });
  const outputs = {};
  for (const line of fs.readFileSync(output, "utf8").split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) outputs[line.slice(0, i)] = line.slice(i + 1);
  }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, outputs, summary: fs.readFileSync(summary, "utf8") };
}

// ---------------------------------------------------------------- licenses
test("permissive SPDX identifiers", () => {
  for (const id of ["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Unlicense", "CC0-1.0", "0BSD", "Zlib", "BSL-1.0"]) assert.equal(tier(id), "permissive", id);
});
test("weak copyleft identifiers", () => {
  for (const id of ["MPL-2.0", "LGPL-2.1", "LGPL-2.1-only", "LGPL-3.0", "LGPL-3.0-or-later", "EPL-2.0", "CDDL-1.0"]) assert.equal(tier(id), "weak-copyleft", id);
});
test("strong copyleft identifiers", () => {
  for (const id of ["GPL-2.0", "GPL-2.0-only", "GPL-3.0", "GPL-3.0-only", "GPL-3.0-or-later", "AGPL-3.0", "AGPL-3.0-or-later"]) assert.equal(tier(id), "strong-copyleft", id);
});
test("source-available identifiers", () => {
  for (const id of ["SSPL-1.0", "BUSL-1.1", "Elastic-2.0", "UNLICENSED"]) assert.equal(tier(id), "source-available", id);
});
test("BSL-1.1 alias maps to Business Source License, BSL-1.0 stays Boost", () => {
  assert.equal(tier("BSL-1.1"), "source-available");
  assert.equal(licenses.classify("BSL-1.1").expression, "BUSL-1.1");
  assert.equal(tier("BSL-1.0"), "permissive");
});
test("unknown and missing licenses", () => {
  for (const id of ["UNKNOWN", "", undefined, null, "NOASSERTION", "SEE LICENSE IN LICENSE"]) assert.equal(tier(id), "unknown", String(id));
});
test("OR chooses the least restrictive operand", () => {
  assert.equal(tier("MIT OR Apache-2.0"), "permissive");
  assert.equal(tier("MIT OR GPL-3.0-only"), "permissive");
  assert.equal(tier("GPL-3.0 OR LGPL-3.0"), "weak-copyleft");
  assert.equal(tier("SSPL-1.0 OR GPL-3.0"), "source-available");
});
test("AND takes the most restrictive operand", () => {
  assert.equal(tier("MIT AND GPL-3.0"), "strong-copyleft");
  assert.equal(tier("MIT AND BSD-3-Clause"), "permissive");
  assert.equal(tier("Apache-2.0 AND SSPL-1.0"), "source-available");
});
test("parentheses and precedence (AND binds tighter than OR)", () => {
  assert.equal(tier("(MIT OR GPL-3.0) AND Apache-2.0"), "permissive");
  assert.equal(tier("GPL-3.0 AND MIT OR Apache-2.0"), "permissive");
  assert.equal(tier("(GPL-2.0-only OR LGPL-2.1) AND GPL-3.0-only"), "strong-copyleft");
});
test("WITH linking exception relaxes GPL to weak copyleft", () => {
  assert.equal(tier("GPL-2.0-only WITH Classpath-exception-2.0"), "weak-copyleft");
  assert.equal(tier("GPL-3.0-or-later WITH GCC-exception-3.1"), "weak-copyleft");
  assert.equal(tier("GPL-2.0-only WITH Font-exception-2.0"), "strong-copyleft");
});
test("legacy + suffix and slash dual licenses", () => {
  assert.equal(licenses.classify("GPL-2.0+").expression, "GPL-2.0-or-later");
  assert.equal(tier("GPL-2.0+"), "strong-copyleft");
  assert.equal(licenses.classify("MIT/Apache-2.0").expression, "MIT OR Apache-2.0");
});
test("case-insensitive identifiers and common aliases", () => {
  assert.equal(licenses.classify("mit").expression, "MIT");
  assert.equal(tier("apache 2.0"), "permissive");
  assert.equal(tier("Apache License 2.0"), "permissive");
  assert.equal(tier("GPLv3"), "strong-copyleft");
  assert.equal(tier("BSD"), "permissive");
});
test("LicenseRef handling", () => {
  assert.equal(tier("LicenseRef-Proprietary"), "source-available");
  assert.equal(tier("LicenseRef-Custom"), "unknown");
});
test("malformed expressions are invalid and unknown", () => {
  const c = licenses.classify("MIT OR (Apache-2.0");
  assert.equal(c.valid, false);
  assert.equal(c.tier, "unknown");
  assert.equal(licenses.classify("MIT WITH").valid, false);
});
test("license list parsing normalises -only/-or-later", () => {
  const set = licenses.parseLicenseList("MIT, gpl-3.0\nApache-2.0");
  assert.ok(set.has("mit"));
  assert.ok(set.has("gpl-3.0"));
  assert.equal(licenses.normKey("GPL-3.0-only"), "gpl-3.0");
});

// ---------------------------------------------------------------- scanner
test("package-lock v3 parses names, versions, scopes, licenses and purls", () => {
  const d = fixtureRepo();
  const r = scanner.scan(d);
  const scoped = find(r.packages, "@scope/pkg");
  assert.equal(scoped.version, "2.0.0");
  assert.equal(scoped.license, "Apache-2.0");
  assert.equal(scoped.ecosystem, "npm");
  assert.equal(scoped.purl, "pkg:npm/%40scope/pkg@2.0.0");
  assert.equal(find(r.packages, "dual").license, "MIT OR GPL-2.0");
  assert.equal(find(r.packages, "web"), undefined, "root project is not a dependency");
});
test("package-lock v2 and v1 formats", () => {
  const d = tmpdir();
  write(d, "v2/package-lock.json", { lockfileVersion: 2, packages: { "": { name: "v2" }, "node_modules/a": { version: "1.0.0", license: "ISC" }, "node_modules/a/node_modules/b": { version: "2.0.0", license: "MIT" } } });
  write(d, "v1/package-lock.json", { lockfileVersion: 1, dependencies: { c: { version: "3.0.0", dependencies: { d: { version: "4.0.0" } } } } });
  const r = scanner.scan(d);
  assert.equal(find(r.packages, "a").license, "ISC");
  assert.equal(find(r.packages, "b").version, "2.0.0");
  assert.equal(find(r.packages, "c").version, "3.0.0");
  assert.equal(find(r.packages, "d").purl, "pkg:pypi/d@4.0.0".replace("pypi", "npm"));
});
test("npm license falls back to installed node_modules package.json", () => {
  const d = tmpdir();
  write(d, "package-lock.json", { lockfileVersion: 3, packages: { "": { name: "x" }, "node_modules/chalk": { version: "5.0.0" } } });
  write(d, "node_modules/chalk/package.json", { name: "chalk", license: "MIT" });
  const r = scanner.scan(d);
  assert.equal(find(r.packages, "chalk").license, "MIT");
});
test("package.json used when no lockfile, with project license as root", () => {
  const d = tmpdir();
  write(d, "package.json", { name: "solo", version: "9.9.9", license: { type: "ISC" }, dependencies: { lodash: "^4.17.21" }, devDependencies: { mocha: "~10.0.0" } });
  const r = scanner.scan(d);
  assert.equal(find(r.packages, "lodash").version, "4.17.21");
  assert.equal(find(r.packages, "mocha").dev, true);
  assert.equal(r.roots[0].license, "ISC");
});
test("package.json ignored when sibling lockfile exists", () => {
  const d = fixtureRepo();
  const r = scanner.scan(d);
  assert.equal(find(r.packages, "left-pad"), undefined);
});
test("requirements.txt parsing with extras, markers, includes and VCS lines", () => {
  const d = fixtureRepo();
  const r = scanner.scan(d);
  assert.equal(find(r.packages, "requests").version, "2.31.0");
  assert.equal(find(r.packages, "Flask").version, "2.0");
  assert.equal(find(r.packages, "Django").version, "4.2.1");
  assert.equal(find(r.packages, "urllib3").version, "2.0.0");
  assert.equal(find(r.packages, "git"), undefined);
  assert.equal(find(r.packages, "requests").purl, "pkg:pypi/requests@2.31.0");
});
test("pyproject.toml PEP 621 and Poetry dependencies", () => {
  const d = fixtureRepo();
  const r = scanner.scan(d);
  assert.equal(find(r.packages, "httpx").ecosystem, "pypi");
  assert.equal(find(r.packages, "pydantic").version, "2.5.0");
  assert.equal(find(r.packages, "rich").version, "13.0");
  assert.equal(find(r.packages, "python"), undefined);
  const root = r.roots.find((x) => x.name === "pyapp");
  assert.equal(root.license, "Apache-2.0");
});
test("PyPI name normalisation in purl", () => {
  assert.equal(scanner.purl("pypi", "Zope.Interface", "6.0"), "pkg:pypi/zope-interface@6.0");
  assert.equal(scanner.purl("pypi", "ruamel_yaml", ""), "pkg:pypi/ruamel-yaml");
});
test("go.mod require blocks, single requires and indirect markers", () => {
  const d = fixtureRepo();
  const r = scanner.scan(d);
  assert.equal(find(r.packages, "github.com/gin-gonic/gin").version, "v1.9.1");
  assert.equal(find(r.packages, "github.com/stretchr/testify").version, "v1.8.4");
  const sync = find(r.packages, "golang.org/x/sync");
  assert.equal(sync.dev, true);
  assert.equal(sync.purl, "pkg:golang/golang.org/x/sync@v0.6.0");
});
test("go.mod replace directives", () => {
  const d = tmpdir();
  write(d, "go.mod", "module m\nrequire github.com/a/b v1.0.0\nreplace github.com/a/b v1.0.0 => github.com/fork/b v1.0.1\n");
  const r = scanner.scan(d);
  assert.equal(find(r.packages, "github.com/fork/b").version, "v1.0.1");
});
test("Cargo.lock lists registry crates and skips local workspace members", () => {
  const d = fixtureRepo();
  const r = scanner.scan(d);
  assert.equal(find(r.packages, "serde").version, "1.0.197");
  assert.equal(find(r.packages, "tokio").purl, "pkg:cargo/tokio@1.36.0");
  assert.equal(find(r.packages, "rustapp"), undefined);
  assert.equal(r.roots.find((x) => x.name === "rustapp").license, "MIT OR Apache-2.0");
});
test("Cargo.toml without lockfile", () => {
  const d = tmpdir();
  write(d, "Cargo.toml", "[package]\nname = \"c\"\nlicense = \"GPL-3.0-only\"\n[dependencies]\nregex = \"1.10\"\nlocal = { path = \"../local\" }\n[dev-dependencies]\ncriterion = { version = \"0.5\", features = [] }\n");
  const r = scanner.scan(d);
  assert.equal(find(r.packages, "regex").version, "1.10");
  assert.equal(find(r.packages, "criterion").dev, true);
  assert.equal(find(r.packages, "local"), undefined);
});
test("minimal TOML reader handles arrays of tables, inline tables and comments", () => {
  const doc = scanner.parseToml("version = 3 # x\n[[package]]\nname = \"a\"\ndeps = [\n \"b 1.0\",\n \"c\",\n]\n[package.metadata]\nk = { x = \"y\" }\n");
  assert.equal(doc.version, 3);
  assert.deepEqual(doc.package[0].deps, ["b 1.0", "c"]);
  assert.equal(doc.package[0].metadata.k.x, "y");
});
test("scanner skips node_modules, vendor and target directories and dedupes", () => {
  const d = tmpdir();
  write(d, "node_modules/dep/package.json", { name: "dep", dependencies: { hidden: "1.0.0" } });
  write(d, "vendor/x/go.mod", "module v\nrequire hidden.example/x v1.0.0\n");
  write(d, "a/requirements.txt", "requests==2.0.0\n");
  write(d, "b/requirements.txt", "Requests==2.0.0\n");
  const r = scanner.scan(d);
  assert.equal(r.packages.length, 1);
  assert.equal(r.packages[0].sources.length, 2);
});
test("malformed manifest is reported as a note, not a crash", () => {
  const d = tmpdir();
  write(d, "package-lock.json", "{ not json");
  const r = scanner.scan(d);
  assert.equal(r.packages.length, 0);
  assert.equal(r.notes.length, 1);
});
test("scanning a single manifest file", () => {
  const d = fixtureRepo();
  const r = scanner.scan(path.join(d, "gomod", "go.mod"));
  assert.equal(r.packages.length, 3);
  assert.ok(r.packages.every((p) => p.ecosystem === "golang"));
});

// ---------------------------------------------------------------- policy
const cfgOf = (inputs) => {
  const env = {};
  for (const [k, v] of Object.entries(inputs)) env["INPUT_" + k.toUpperCase()] = v;
  return policy.readConfig(env);
};
const pkgs = [
  { name: "mit", version: "1", ecosystem: "npm", license: "MIT", purl: "pkg:npm/mit@1", source: "package-lock.json" },
  { name: "gpl", version: "1", ecosystem: "npm", license: "GPL-3.0-only", purl: "pkg:npm/gpl@1", source: "package-lock.json" },
  { name: "sspl", version: "1", ecosystem: "npm", license: "SSPL-1.0", purl: "pkg:npm/sspl@1", source: "package-lock.json" },
  { name: "unk", version: "1", ecosystem: "golang", license: "", purl: "pkg:golang/unk@1", source: "go.mod" },
  { name: "mpl", version: "1", ecosystem: "cargo", license: "MPL-2.0", purl: "pkg:cargo/mpl@1", source: "Cargo.lock" },
  { name: "dual", version: "1", ecosystem: "npm", license: "MIT OR GPL-3.0", purl: "pkg:npm/dual@1", source: "package-lock.json" },
];
test("default policy fails only on strong copyleft", () => {
  const r = policy.evaluate(pkgs, cfgOf({}));
  assert.equal(r.passed, false);
  assert.deepEqual(r.violations.map((v) => v.name), ["gpl"]);
  assert.equal(r.counts.permissive, 2);
});
test("fail-on-strong-copyleft=false passes", () => {
  assert.equal(policy.evaluate(pkgs, cfgOf({ "fail-on-strong-copyleft": "false" })).passed, true);
});
test("fail-on-source-available and fail-on-unknown gates", () => {
  const a = policy.evaluate(pkgs, cfgOf({ "fail-on-source-available": "true" }));
  assert.deepEqual(a.violations.map((v) => v.name).sort(), ["gpl", "sspl"]);
  const b = policy.evaluate(pkgs, cfgOf({ "fail-on-unknown": "true" }));
  assert.deepEqual(b.violations.map((v) => v.name).sort(), ["gpl", "unk"]);
});
test("deny-licenses fails listed licenses, respecting OR choice", () => {
  const r = policy.evaluate(pkgs, cfgOf({ "fail-on-strong-copyleft": "false", "deny-licenses": "MPL-2.0, GPL-3.0" }));
  assert.deepEqual(r.violations.map((v) => v.name).sort(), ["gpl", "mpl"]);
  assert.ok(find(r.packages, "gpl").reasons.includes("denied"));
});
test("allow-licenses acts as a strict allowlist and exempts listed copyleft", () => {
  const r = policy.evaluate(pkgs, cfgOf({ "allow-licenses": "MIT, GPL-3.0-only, MPL-2.0" }));
  assert.deepEqual(r.violations.map((v) => v.name).sort(), ["sspl", "unk"]);
  const strict = policy.evaluate(pkgs, cfgOf({ "allow-licenses": "MIT" }));
  assert.ok(strict.violations.some((v) => v.name === "mpl" && v.reasons.includes("not-allowed")));
});
test("deny wins over allow", () => {
  const r = policy.evaluate(pkgs, cfgOf({ "allow-licenses": "GPL-3.0", "deny-licenses": "GPL-3.0" }));
  assert.ok(r.violations.some((v) => v.name === "gpl"));
});
test("invalid boolean input is rejected; underscore input names accepted", () => {
  assert.throws(() => policy.readConfig({ "INPUT_FAIL-ON-UNKNOWN": "maybe" }));
  assert.equal(policy.readConfig({ INPUT_FAIL_ON_UNKNOWN: "true" }).failOnUnknown, true);
  const c = policy.readConfig({});
  assert.equal(c.sbomOutput, "sbom.cdx.json");
  assert.equal(c.sarifOutput, "license-guard.sarif");
  assert.equal(c.path, ".");
});

// ---------------------------------------------------------------- CycloneDX
test("CycloneDX 1.5 top-level fields and component shape", () => {
  const d = fixtureRepo();
  const s = scanner.scan(d);
  const ev = policy.evaluate(s.packages, cfgOf({}));
  const bom = cdx.buildCycloneDx({ packages: ev.packages, roots: s.roots });
  assert.equal(bom.bomFormat, "CycloneDX");
  assert.equal(bom.specVersion, "1.5");
  assert.match(bom.serialNumber, /^urn:uuid:/);
  assert.equal(bom.version, 1);
  assert.equal(bom.components.length, s.packages.length);
  for (const c of bom.components) {
    assert.equal(c.type, "library");
    assert.ok(c.purl.startsWith("pkg:"));
    assert.equal(c["bom-ref"], c.purl);
  }
  assert.deepEqual(cdx.validateCycloneDx(bom), []);
});
test("CycloneDX licenses: id for single SPDX, expression for compounds, name otherwise", () => {
  assert.deepEqual(cdx.licensesFor({ license: "MIT" }), [{ license: { id: "MIT" } }]);
  assert.deepEqual(cdx.licensesFor({ license: "mit" }), [{ license: { id: "MIT" } }]);
  assert.deepEqual(cdx.licensesFor({ license: "MIT OR Apache-2.0" }), [{ expression: "MIT OR Apache-2.0" }]);
  assert.deepEqual(cdx.licensesFor({ license: "GPL-2.0-only WITH Classpath-exception-2.0" }), [{ expression: "GPL-2.0-only WITH Classpath-exception-2.0" }]);
  assert.deepEqual(cdx.licensesFor({ license: "Weird Custom License" }), [{ license: { name: "Weird Custom License" } }]);
  assert.equal(cdx.licensesFor({ license: "" }), undefined);
});
test("CycloneDX metadata records root component and tool", () => {
  const d = fixtureRepo();
  const s = scanner.scan(path.join(d, "rust"));
  const bom = cdx.buildCycloneDx({ packages: s.packages, roots: s.roots });
  assert.equal(bom.metadata.component.name, "rustapp");
  assert.deepEqual(bom.metadata.component.licenses, [{ expression: "MIT OR Apache-2.0" }]);
  assert.equal(bom.metadata.tools.components[0].name, "SBOM & SPDX License Compliance Guard");
  assert.equal(bom.dependencies[0].dependsOn.length, 2);
});
test("CycloneDX validator rejects bad documents", () => {
  assert.ok(cdx.validateCycloneDx({ bomFormat: "SPDX", specVersion: "1.4", components: [] }).length >= 2);
  assert.ok(cdx.validateCycloneDx({ bomFormat: "CycloneDX", specVersion: "1.5", version: 1, metadata: {}, components: [{ type: "library", name: "x", purl: "nope" }] }).length >= 1);
});

// ---------------------------------------------------------------- SARIF
test("SARIF 2.1.0 structure, declared rules and levels", () => {
  const ev = policy.evaluate(pkgs, cfgOf({}));
  const s = sarif.buildSarif({ packages: ev.packages, cwd: "/repo" });
  assert.equal(s.version, "2.1.0");
  assert.equal(s.runs.length, 1);
  assert.equal(s.runs[0].tool.driver.name, "SBOM & SPDX License Compliance Guard");
  const results = s.runs[0].results;
  const gpl = results.find((r) => r.properties.purls === undefined && r.properties.purl === "pkg:npm/gpl@1");
  assert.equal(gpl.ruleId, "SLG001");
  assert.equal(gpl.level, "error");
  assert.equal(results.find((r) => r.properties.purl === "pkg:cargo/mpl@1").level, "note");
  assert.equal(results.find((r) => r.properties.purl === "pkg:npm/mit@1"), undefined);
  assert.equal(gpl.locations[0].physicalLocation.artifactLocation.uri, "package-lock.json");
  assert.deepEqual(sarif.validateSarif(s), []);
});
test("SARIF deny and allow rules", () => {
  const ev = policy.evaluate(pkgs, cfgOf({ "deny-licenses": "MIT", "allow-licenses": "MIT" }));
  const s = sarif.buildSarif({ packages: ev.packages });
  const ids = s.runs[0].results.map((r) => r.ruleId);
  assert.ok(ids.includes("SLG005"));
  assert.ok(ids.includes("SLG006"));
  assert.deepEqual(sarif.validateSarif(s), []);
});
test("SARIF validator catches undeclared rules", () => {
  const bad = { version: "2.1.0", runs: [{ tool: { driver: { name: "x", rules: [] } }, results: [{ ruleId: "ZZ", level: "error", message: { text: "m" }, locations: [] }] }] };
  assert.ok(sarif.validateSarif(bad).length >= 2);
});

// ---------------------------------------------------------------- entrypoint
test("bundle exists and is CommonJS without runtime dependencies", () => {
  assert.ok(fs.existsSync(bundle));
  const src = fs.readFileSync(bundle, "utf8");
  const reqs = [...src.matchAll(/require\(["']([^"']+)["']\)/g)].map((m) => m[1]);
  assert.ok(reqs.every((r) => r.startsWith("node:") || ["fs", "path", "crypto"].includes(r)), reqs.join(","));
});
test("action.yml metadata: inputs, defaults, branding, runtime", () => {
  const y = fs.readFileSync(path.join(rootDir, "action.yml"), "utf8");
  for (const k of ["path", "fail-on-strong-copyleft", "fail-on-source-available", "fail-on-unknown", "allow-licenses", "deny-licenses", "sbom-output", "sarif-output"]) assert.match(y, new RegExp("^  " + k + ":", "m"));
  assert.match(y, /sbom-output:[\s\S]*?default: 'sbom\.cdx\.json'/);
  assert.match(y, /sarif-output:[\s\S]*?default: 'license-guard\.sarif'/);
  assert.match(y, /fail-on-strong-copyleft:[\s\S]*?default: 'true'/);
  assert.match(y, /icon: 'shield'/);
  assert.match(y, /main: 'dist\/action\.cjs'/);
  assert.ok(!fs.existsSync(path.join(rootDir, ".github", "workflows")));
});
test("entrypoint fails on strong copyleft and writes SBOM, SARIF, summary and outputs", () => {
  const d = tmpdir();
  write(d, "package-lock.json", { lockfileVersion: 3, packages: { "": { name: "app", version: "1.0.0" }, "node_modules/gpllib": { version: "1.0.0", license: "GPL-3.0-only" }, "node_modules/ok": { version: "2.0.0", license: "MIT" } } });
  const r = runBundle({ path: "." }, { cwd: d });
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.equal(r.outputs.passed, "false");
  assert.equal(r.outputs["package-count"], "2");
  assert.equal(r.outputs["violation-count"], "1");
  assert.equal(r.outputs["strong-copyleft-count"], "1");
  assert.equal(r.outputs["sbom-file"], "sbom.cdx.json");
  assert.equal(r.outputs["sarif-file"], "license-guard.sarif");
  const bom = JSON.parse(fs.readFileSync(path.join(d, "sbom.cdx.json"), "utf8"));
  assert.deepEqual(cdx.validateCycloneDx(bom), []);
  const sf = JSON.parse(fs.readFileSync(path.join(d, "license-guard.sarif"), "utf8"));
  assert.deepEqual(sarif.validateSarif(sf), []);
  assert.equal(sf.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri, "package-lock.json");
  assert.match(r.summary, /SBOM & SPDX License Compliance Guard/);
  assert.match(r.summary, /## License breakdown/);
  assert.match(r.summary, /gpllib@1\.0\.0/);
  assert.match(r.summary, /https:\/\/vortex4844\.gumroad\.com/);
  assert.match(r.summary, /Install Guard Action/);
  assert.match(r.stdout, /::error/);
});
test("entrypoint passes for permissive multi-ecosystem repo", () => {
  const d = fixtureRepo();
  const r = runBundle({ path: d, "sbom-output": "reports/bom.json", "sarif-output": "reports/lic.sarif" });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(r.outputs.passed, "true");
  assert.ok(fs.existsSync(path.join(rootDir, "reports", "bom.json")));
  assert.ok(Number(r.outputs["package-count"]) >= 15);
  fs.rmSync(path.join(rootDir, "reports"), { recursive: true, force: true });
});
test("entrypoint honours GITHUB_WORKSPACE and subdirectory path", () => {
  const d = fixtureRepo();
  const r = runBundle({ path: "rust" }, { GITHUB_WORKSPACE: d });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(r.outputs["package-count"], "2");
  assert.ok(fs.existsSync(path.join(d, "sbom.cdx.json")));
});
test("entrypoint policy inputs: unknown gate, allow and deny lists", () => {
  const d = fixtureRepo();
  const a = runBundle({ path: d, "fail-on-unknown": "true" });
  assert.equal(a.code, 1);
  assert.ok(Number(a.outputs["unknown-license-count"]) > 0);
  const b = runBundle({ path: d, "deny-licenses": "MPL-2.0" });
  assert.equal(b.code, 1);
  assert.equal(b.outputs["violation-count"], "1");
  const c = runBundle({ path: d, "allow-licenses": "MIT, Apache-2.0" });
  assert.equal(c.code, 1);
});
test("entrypoint can disable outputs with none and fails on missing path", () => {
  const d = fixtureRepo();
  const r = runBundle({ path: d, "sbom-output": "none", "sarif-output": "none" });
  assert.equal(r.code, 0);
  assert.equal(r.outputs["sbom-file"], "");
  assert.ok(!fs.existsSync(path.join(d, "sbom.cdx.json")));
  const missing = runBundle({ path: path.join(d, "does-not-exist") });
  assert.equal(missing.code, 1);
  assert.equal(missing.outputs.passed, "false");
});
test("entrypoint rejects invalid boolean and warns when no manifests exist", () => {
  const bad = runBundle({ "fail-on-unknown": "sometimes" });
  assert.equal(bad.code, 1);
  const empty = runBundle({ path: tmpdir() });
  assert.equal(empty.code, 0);
  assert.match(empty.stdout, /::warning::No supported manifests/);
});
test("CLI execution via node src/main.js", () => {
  const d = fixtureRepo();
  const out = path.join(d, "gh-out.txt");
  fs.writeFileSync(out, "");
  const r = spawnSync(process.execPath, [path.join(rootDir, "src", "main.js")], { encoding: "utf8", env: { ...process.env, GITHUB_WORKSPACE: d, GITHUB_OUTPUT: out, INPUT_PATH: ".", "INPUT_SBOM-OUTPUT": "none", "INPUT_SARIF-OUTPUT": "none" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(fs.readFileSync(out, "utf8"), /passed=true/);
});
