"use strict";
/** SARIF 2.1.0 generator for GitHub code scanning. */
const path = require("node:path");
const { TOOL_NAME } = require("./cyclonedx.js");

const RULES = [
  { id: "SLG001", name: "StrongCopyleftLicense", title: "Dependency uses a strong copyleft license (GPL/AGPL family)", tier: "strong-copyleft" },
  { id: "SLG002", name: "SourceAvailableLicense", title: "Dependency uses a source-available or proprietary license (SSPL, BUSL, Elastic, UNLICENSED)", tier: "source-available" },
  { id: "SLG003", name: "UnknownLicense", title: "Dependency license is missing, unknown or not a recognised SPDX expression", tier: "unknown" },
  { id: "SLG004", name: "WeakCopyleftLicense", title: "Dependency uses a weak copyleft license (MPL/LGPL/EPL family)", tier: "weak-copyleft" },
  { id: "SLG005", name: "DeniedLicense", title: "Dependency license is on the deny-licenses list", tier: null },
  { id: "SLG006", name: "LicenseNotAllowed", title: "Dependency license is not on the allow-licenses list", tier: null },
];

function uriFor(file, cwd) {
  if (!file) return ".";
  const rel = path.relative(cwd, path.resolve(cwd, file));
  return (rel && !rel.startsWith("..") ? rel : file).split(path.sep).join("/");
}

function ruleFor(pkg) {
  if (pkg.reasons.includes("denied")) return "SLG005";
  if (pkg.reasons.includes("not-allowed")) return "SLG006";
  const r = RULES.find((x) => x.tier === pkg.tier);
  return r ? r.id : null;
}

function buildSarif({ packages, cwd = process.cwd(), version = "1.0.0" }) {
  const rules = RULES.map((r) => ({
    id: r.id,
    name: r.name,
    shortDescription: { text: r.title },
    fullDescription: { text: r.title + "." },
    defaultConfiguration: { level: r.id === "SLG004" ? "note" : r.id === "SLG003" ? "warning" : "error" },
    helpUri: "https://github.com/matkang/sbom-license-guard-action#license-risk-tiers",
    properties: { tags: ["license-compliance", "sbom", "supply-chain"], ...(r.tier ? { tier: r.tier } : {}) },
  }));
  const results = [];
  for (const p of packages) {
    const ruleId = ruleFor(p);
    if (!ruleId) continue;
    const level = p.violation ? "error" : p.tier === "weak-copyleft" ? "note" : "warning";
    const lic = p.license ? p.license : "none declared";
    const verdict = p.violation ? "Policy violation" : "Informational";
    results.push({
      ruleId,
      level,
      message: { text: verdict + ": " + p.ecosystem + " package " + p.name + (p.version ? "@" + p.version : "") + " declares license \"" + lic + "\" (" + p.tier + ")" + (p.reasons.length ? " [" + p.reasons.join(", ") + "]" : "") + "." },
      locations: [{
        physicalLocation: {
          artifactLocation: { uri: uriFor(p.source, cwd), uriBaseId: "%SRCROOT%" },
          region: { startLine: 1 },
        },
        logicalLocations: [{ fullyQualifiedName: p.purl, name: p.name, kind: "package" }],
      }],
      partialFingerprints: { "sbomLicenseGuard/v1": p.purl + "|" + lic },
      properties: { ecosystem: p.ecosystem, license: lic, tier: p.tier, purl: p.purl, violation: !!p.violation },
    });
  }
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [{
      tool: {
        driver: {
          name: TOOL_NAME,
          informationUri: "https://github.com/matkang/sbom-license-guard-action",
          semanticVersion: version,
          version,
          rules,
        },
      },
      columnKind: "utf16CodeUnits",
      results,
    }],
  };
}

function validateSarif(sarif) {
  const errors = [];
  if (!sarif || typeof sarif !== "object") return ["not an object"];
  if (sarif.version !== "2.1.0") errors.push("version must be 2.1.0");
  if (!Array.isArray(sarif.runs) || sarif.runs.length === 0) errors.push("runs must be a non-empty array");
  for (const run of sarif.runs || []) {
    const driver = run.tool && run.tool.driver;
    if (!driver || typeof driver.name !== "string" || !driver.name) errors.push("tool.driver.name missing");
    const ids = new Set(((driver && driver.rules) || []).map((r) => r.id));
    if (!Array.isArray(run.results)) errors.push("results must be an array");
    for (const res of run.results || []) {
      if (!ids.has(res.ruleId)) errors.push("result ruleId " + res.ruleId + " not declared");
      if (!["none", "note", "warning", "error"].includes(res.level)) errors.push("bad level " + res.level);
      if (!res.message || typeof res.message.text !== "string") errors.push("message.text missing");
      const loc = res.locations && res.locations[0];
      if (!loc || !loc.physicalLocation || !loc.physicalLocation.artifactLocation || typeof loc.physicalLocation.artifactLocation.uri !== "string") errors.push("location missing");
    }
  }
  return errors;
}

module.exports = { buildSarif, validateSarif, RULES };
