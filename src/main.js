"use strict";
/** GitHub Action entrypoint and CLI for SBOM & SPDX License Compliance Guard. */
const fs = require("node:fs");
const path = require("node:path");
const { scan } = require("./scanner.js");
const { readConfig, evaluate } = require("./policy.js");
const { buildCycloneDx, validateCycloneDx, TOOL_NAME } = require("./cyclonedx.js");
const { buildSarif, validateSarif } = require("./sarif.js");

const VERSION = "1.0.0";
const OUTPUTS = ["passed", "package-count", "violation-count", "strong-copyleft-count", "source-available-count", "unknown-license-count", "weak-copyleft-count", "permissive-count", "sbom-file", "sarif-file"];

const escData = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escProp = (s) => escData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");

function annotate(kind, message, props = {}) {
  const p = Object.entries(props)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => k + "=" + escProp(v))
    .join(",");
  process.stdout.write("::" + kind + (p ? " " + p : "") + "::" + escData(message) + "\n");
}

function setOutput(name, value, env = process.env) {
  const v = String(value ?? "");
  let line;
  if (v.includes("\n") || v.includes("\r")) {
    let delim = "ghadelim_" + Math.random().toString(36).slice(2);
    while (v.includes(delim)) delim += "x";
    line = name + "<<" + delim + "\n" + v + "\n" + delim + "\n";
  } else {
    line = name + "=" + v + "\n";
  }
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, line);
  else process.stdout.write("[output] " + name + "=" + v + "\n");
}

function appendSummary(md, env = process.env) {
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, md + "\n");
}

function md(s) {
  return String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
const code = (s) => "`" + String(s ?? "").replace(/`/g, "'") + "`";

const TIER_BADGE = {
  permissive: "🟢 permissive",
  "weak-copyleft": "🟡 weak-copyleft",
  "strong-copyleft": "🔴 strong-copyleft",
  "source-available": "🟠 source-available",
  unknown: "⚪ unknown",
};

function buildSummary({ cfg, scanResult, result, target }) {
  const L = [];
  const { counts, violations, packages, passed } = result;
  L.push("# " + TOOL_NAME);
  L.push("");
  L.push("**" + (passed ? "✅ Passed" : "❌ Failed") + "** · " + packages.length + " package(s) scanned · " + violations.length + " policy violation(s)");
  L.push("");
  L.push("| Metric | Value |");
  L.push("|---|---|");
  L.push("| Scanned path | " + code(target) + " |");
  L.push("| Manifests parsed | " + scanResult.files.length + " |");
  L.push("| Packages | " + packages.length + " |");
  for (const t of ["permissive", "weak-copyleft", "strong-copyleft", "source-available", "unknown"]) {
    L.push("| " + TIER_BADGE[t] + " | " + (counts[t] || 0) + " |");
  }
  L.push("| Policy violations | " + violations.length + " |");
  L.push("");

  L.push("## License breakdown");
  L.push("");
  const byLic = new Map();
  for (const p of packages) {
    const k = p.normalizedLicense || "UNKNOWN";
    const e = byLic.get(k) || { count: 0, tier: p.tier };
    e.count++;
    byLic.set(k, e);
  }
  if (byLic.size === 0) L.push("No dependencies found.");
  else {
    L.push("| License | Risk tier | Packages |");
    L.push("|---|---|---|");
    for (const [lic, e] of [...byLic.entries()].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))) {
      L.push("| " + code(lic) + " | " + TIER_BADGE[e.tier] + " | " + e.count + " |");
    }
  }
  L.push("");

  L.push("## Policy violations");
  L.push("");
  if (!violations.length) L.push("No policy violations. 🎉");
  else {
    L.push("| Package | Ecosystem | License | Risk tier | Reason | Manifest |");
    L.push("|---|---|---|---|---|---|");
    for (const p of violations.slice(0, 50)) {
      L.push("| " + code(p.name + (p.version ? "@" + p.version : "")) + " | " + md(p.ecosystem) + " | " + code(p.license || "none") + " | " + TIER_BADGE[p.tier] + " | " + md(p.reasons.join(", ")) + " | " + code(p.source) + " |");
    }
    if (violations.length > 50) L.push("\n_…and " + (violations.length - 50) + " more violation(s). See the SARIF report._");
  }
  L.push("");

  const risky = packages.filter((p) => !p.violation && ["strong-copyleft", "source-available", "unknown", "weak-copyleft"].includes(p.tier));
  if (risky.length) {
    L.push("## Other non-permissive packages (not failing under current policy)");
    L.push("");
    L.push("| Package | Ecosystem | License | Risk tier |");
    L.push("|---|---|---|---|");
    for (const p of risky.slice(0, 30)) {
      L.push("| " + code(p.name + (p.version ? "@" + p.version : "")) + " | " + md(p.ecosystem) + " | " + code(p.license || "none") + " | " + TIER_BADGE[p.tier] + " |");
    }
    if (risky.length > 30) L.push("\n_…and " + (risky.length - 30) + " more._");
    L.push("");
  }

  L.push("## Policy");
  L.push("");
  L.push("| Setting | Value |");
  L.push("|---|---|");
  L.push("| fail-on-strong-copyleft | " + cfg.failOnStrongCopyleft + " |");
  L.push("| fail-on-source-available | " + cfg.failOnSourceAvailable + " |");
  L.push("| fail-on-unknown | " + cfg.failOnUnknown + " |");
  L.push("| allow-licenses | " + (cfg.allowRaw ? code(cfg.allowRaw) : "—") + " |");
  L.push("| deny-licenses | " + (cfg.denyRaw ? code(cfg.denyRaw) : "—") + " |");
  L.push("");

  if (scanResult.notes.length) {
    L.push("## Notes");
    L.push("");
    for (const n of scanResult.notes) L.push("- " + md(n));
    L.push("");
  }

  L.push("---");
  L.push("");
  L.push("<sub>" + TOOL_NAME + " · Developer compliance kits: [Gumroad store](https://vortex4844.gumroad.com) · Supply-chain checks: [Install Guard Action](https://github.com/matkang/install-guard)</sub>");
  L.push("");
  return L.join("\n");
}

function writeFileEnsured(file, content) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, content);
}

async function run(env = process.env) {
  const cwd = env.GITHUB_WORKSPACE && fs.existsSync(env.GITHUB_WORKSPACE) ? env.GITHUB_WORKSPACE : process.cwd();
  let cfg;
  try {
    cfg = readConfig(env);
  } catch (err) {
    annotate("error", err.message);
    setOutput("passed", "false", env);
    return 1;
  }
  const target = path.resolve(cwd, cfg.path);
  if (!fs.existsSync(target)) {
    annotate("error", "SBOM License Guard: path not found: " + cfg.path);
    setOutput("passed", "false", env);
    return 1;
  }
  let scanResult;
  try {
    scanResult = scan(target, { base: cwd });
  } catch (err) {
    annotate("error", "SBOM License Guard could not scan " + cfg.path + ": " + err.message);
    setOutput("passed", "false", env);
    return 1;
  }
  if (scanResult.files.length === 0) {
    scanResult.notes.push("No supported manifests (package-lock.json, package.json, requirements.txt, pyproject.toml, go.mod, Cargo.lock, Cargo.toml) found under " + cfg.path + ".");
    annotate("warning", scanResult.notes[scanResult.notes.length - 1]);
  }
  const result = evaluate(scanResult.packages, cfg);

  let sbomFile = "";
  if (cfg.sbomOutput && cfg.sbomOutput.toLowerCase() !== "none") {
    const bom = buildCycloneDx({ packages: result.packages, roots: scanResult.roots, version: VERSION });
    const errs = validateCycloneDx(bom);
    if (errs.length) annotate("warning", "CycloneDX self-check: " + errs.join("; "));
    sbomFile = path.resolve(cwd, cfg.sbomOutput);
    writeFileEnsured(sbomFile, JSON.stringify(bom, null, 2) + "\n");
  }
  let sarifFile = "";
  if (cfg.sarifOutput && cfg.sarifOutput.toLowerCase() !== "none") {
    const sarif = buildSarif({ packages: result.packages, cwd, version: VERSION });
    const errs = validateSarif(sarif);
    if (errs.length) annotate("warning", "SARIF self-check: " + errs.join("; "));
    sarifFile = path.resolve(cwd, cfg.sarifOutput);
    writeFileEnsured(sarifFile, JSON.stringify(sarif, null, 2) + "\n");
  }

  const c = result.counts;
  setOutput("passed", result.passed ? "true" : "false", env);
  setOutput("package-count", result.packages.length, env);
  setOutput("violation-count", result.violations.length, env);
  setOutput("strong-copyleft-count", c["strong-copyleft"] || 0, env);
  setOutput("source-available-count", c["source-available"] || 0, env);
  setOutput("unknown-license-count", c.unknown || 0, env);
  setOutput("weak-copyleft-count", c["weak-copyleft"] || 0, env);
  setOutput("permissive-count", c.permissive || 0, env);
  setOutput("sbom-file", sbomFile ? path.relative(cwd, sbomFile).split(path.sep).join("/") || sbomFile : "", env);
  setOutput("sarif-file", sarifFile ? path.relative(cwd, sarifFile).split(path.sep).join("/") || sarifFile : "", env);

  const summary = buildSummary({ cfg, scanResult, result, target: cfg.path });
  appendSummary(summary, env);
  process.stdout.write("\n" + summary.replace(/<\/?sub>/g, "") + "\n");

  let emitted = 0;
  for (const p of result.packages) {
    if (emitted >= 100) break;
    if (!p.violation && !["strong-copyleft", "source-available", "unknown"].includes(p.tier)) continue;
    annotate(p.violation ? "error" : "warning", (p.violation ? "Policy violation: " : "") + p.ecosystem + " " + p.name + (p.version ? "@" + p.version : "") + " license \"" + (p.license || "none") + "\" (" + p.tier + ")" + (p.reasons.length ? " [" + p.reasons.join(", ") + "]" : ""), { file: p.source, title: "SBOM License Guard: " + p.tier });
    emitted++;
  }

  if (!result.passed) {
    annotate("error", "SBOM License Guard failed: " + result.violations.length + " license policy violation(s).");
    return 1;
  }
  process.stdout.write("✅ SBOM License Guard passed: " + result.packages.length + " package(s), 0 policy violations.\n");
  return 0;
}

module.exports = { run, buildSummary, VERSION, OUTPUTS };

const isEntry = typeof require !== "undefined" && typeof module !== "undefined" && require.main === module;
if (isEntry || process.env.SBOM_LICENSE_GUARD_RUN === "1") {
  run().then(
    (code) => { process.exitCode = code; },
    (err) => {
      annotate("error", "Unexpected error: " + (err && err.stack ? err.stack : err));
      process.exitCode = 1;
    },
  );
}
