"use strict";
/** Policy evaluation for license compliance gates. */
const { classify, parseLicenseList, satisfiable, isDenied } = require("./licenses.js");

function parseBoolean(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  const v = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(v)) return true;
  if (["false", "0", "no", "off"].includes(v)) return false;
  throw new Error("Invalid boolean value: " + value);
}

function getInput(env, name) {
  const upper = name.toUpperCase();
  const candidates = ["INPUT_" + upper, "INPUT_" + upper.replace(/-/g, "_"), "INPUT_" + upper.replace(/ /g, "_")];
  for (const c of candidates) if (env[c] !== undefined) return String(env[c]).trim();
  return undefined;
}

function readConfig(env = process.env) {
  const val = (n, d) => { const v = getInput(env, n); return v === undefined || v === "" ? d : v; };
  return {
    path: val("path", "."),
    failOnStrongCopyleft: parseBoolean(getInput(env, "fail-on-strong-copyleft"), true),
    failOnSourceAvailable: parseBoolean(getInput(env, "fail-on-source-available"), false),
    failOnUnknown: parseBoolean(getInput(env, "fail-on-unknown"), false),
    allow: parseLicenseList(val("allow-licenses", "")),
    deny: parseLicenseList(val("deny-licenses", "")),
    allowRaw: val("allow-licenses", ""),
    denyRaw: val("deny-licenses", ""),
    sbomOutput: val("sbom-output", "sbom.cdx.json"),
    sarifOutput: val("sarif-output", "license-guard.sarif"),
    includeDev: parseBoolean(getInput(env, "include-dev"), true),
  };
}

/**
 * Classify and evaluate every package against the policy.
 * Mutates nothing; returns annotated copies plus aggregate counts.
 */
function evaluate(packages, cfg) {
  const counts = { permissive: 0, "weak-copyleft": 0, "strong-copyleft": 0, "source-available": 0, unknown: 0 };
  const out = [];
  for (const p of packages) {
    if (!cfg.includeDev && p.dev) continue;
    const c = classify(p.license);
    const tier = c.tier;
    counts[tier] = (counts[tier] || 0) + 1;
    const reasons = [];
    const ast = c.ast;
    const denied = ast ? isDenied(ast, cfg.deny) : false;
    let allowedByList = false;
    let notAllowed = false;
    if (cfg.allow && cfg.allow.size > 0) {
      allowedByList = ast ? satisfiable(ast, (id) => cfg.allow.has(require("./licenses.js").normKey(id))) : false;
      if (!allowedByList) notAllowed = true;
    }
    if (denied) reasons.push("denied");
    if (notAllowed) reasons.push("not-allowed");
    if (!allowedByList) {
      if (tier === "strong-copyleft" && cfg.failOnStrongCopyleft) reasons.push("strong-copyleft");
      if (tier === "source-available" && cfg.failOnSourceAvailable) reasons.push("source-available");
      if (tier === "unknown" && cfg.failOnUnknown) reasons.push("unknown-license");
    }
    out.push({ ...p, license: p.license || "", normalizedLicense: c.expression, tier, licenseIds: c.ids, reasons, violation: reasons.length > 0, allowedByList });
  }
  const violations = out.filter((p) => p.violation);
  return { packages: out, counts, violations, passed: violations.length === 0 };
}

module.exports = { readConfig, evaluate, parseBoolean, getInput };
