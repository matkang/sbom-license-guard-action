"use strict";
/** CycloneDX 1.5 JSON SBOM generator (zero dependencies). */
const crypto = require("node:crypto");
const { classify } = require("./licenses.js");

const TOOL_NAME = "SBOM & SPDX License Compliance Guard";

function uuidV4() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
}

function licensesFor(pkg) {
  const declared = (pkg.license || "").trim();
  if (!declared) return undefined;
  const c = classify(declared);
  if (!c.valid || c.expression === "UNKNOWN") return [{ license: { name: declared } }];
  if (c.ast && c.ast.type === "license" && !c.ast.exception && c.spdx && !/^licenseref-/i.test(c.ast.id)) {
    return [{ license: { id: c.ast.id } }];
  }
  if (c.spdx || (c.ast && c.ast.type !== "license")) return [{ expression: c.expression }];
  return [{ license: { name: declared } }];
}

function buildCycloneDx({ packages, roots = [], version = "1.0.0", timestamp, serialNumber }) {
  const root = roots[0];
  const components = packages.map((p) => {
    const comp = {
      type: "library",
      "bom-ref": p.purl,
      name: p.name,
      version: p.version || "",
      purl: p.purl,
      scope: p.optional ? "optional" : "required",
    };
    const lic = licensesFor(p);
    if (lic) comp.licenses = lic;
    const props = [
      { name: "sbom-license-guard:ecosystem", value: p.ecosystem },
      { name: "sbom-license-guard:license-tier", value: p.tier || classify(p.license).tier },
      { name: "sbom-license-guard:source", value: (p.sources || [p.source]).join(", ") },
    ];
    if (p.dev) props.push({ name: "sbom-license-guard:dev-dependency", value: "true" });
    if (!p.license) props.push({ name: "sbom-license-guard:license-declared", value: "false" });
    comp.properties = props;
    return comp;
  });
  const bom = {
    $schema: "http://cyclonedx.org/schema/bom-1.5.schema.json",
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber: serialNumber || "urn:uuid:" + uuidV4(),
    version: 1,
    metadata: {
      timestamp: timestamp || new Date().toISOString(),
      tools: {
        components: [{
          type: "application",
          name: TOOL_NAME,
          version,
          publisher: "matkang",
          externalReferences: [{ type: "website", url: "https://github.com/matkang/sbom-license-guard-action" }],
        }],
      },
    },
    components,
  };
  if (root) {
    bom.metadata.component = {
      type: "application",
      "bom-ref": "root-component",
      name: root.name || "application",
      ...(root.version ? { version: String(root.version) } : {}),
    };
    const lic = licensesFor(root);
    if (lic) bom.metadata.component.licenses = lic;
  }
  bom.dependencies = [{
    ref: root ? "root-component" : "sbom-license-guard",
    dependsOn: components.map((c) => c["bom-ref"]),
  }];
  return bom;
}

/** Structural validation against the CycloneDX 1.5 JSON requirements used by this action. */
function validateCycloneDx(bom) {
  const errors = [];
  if (!bom || typeof bom !== "object") return ["not an object"];
  if (bom.bomFormat !== "CycloneDX") errors.push("bomFormat must be CycloneDX");
  if (bom.specVersion !== "1.5") errors.push("specVersion must be 1.5");
  if (bom.serialNumber && !/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bom.serialNumber)) errors.push("serialNumber must be a urn:uuid");
  if (!Number.isInteger(bom.version) || bom.version < 1) errors.push("version must be a positive integer");
  if (!bom.metadata || typeof bom.metadata !== "object") errors.push("metadata missing");
  else if (bom.metadata.timestamp && Number.isNaN(Date.parse(bom.metadata.timestamp))) errors.push("metadata.timestamp invalid");
  if (!Array.isArray(bom.components)) errors.push("components must be an array");
  const refs = new Set();
  for (const c of bom.components || []) {
    if (!["application", "framework", "library", "container", "platform", "operating-system", "device", "device-driver", "firmware", "file", "machine-learning-model", "data", "cryptographic-asset"].includes(c.type)) errors.push("bad component type " + c.type);
    if (typeof c.name !== "string" || !c.name) errors.push("component name missing");
    if (typeof c.purl !== "string" || !/^pkg:[a-z0-9.+-]+\/.+/.test(c.purl)) errors.push("component purl invalid for " + c.name);
    if (c["bom-ref"]) {
      if (refs.has(c["bom-ref"])) errors.push("duplicate bom-ref " + c["bom-ref"]);
      refs.add(c["bom-ref"]);
    }
    if (c.scope && !["required", "optional", "excluded"].includes(c.scope)) errors.push("bad scope");
    for (const l of c.licenses || []) {
      const hasLic = l.license && typeof l.license === "object";
      const hasExpr = typeof l.expression === "string";
      if (hasLic === hasExpr) errors.push("license choice must be exactly one of license/expression for " + c.name);
      if (hasLic && !(typeof l.license.id === "string" || typeof l.license.name === "string")) errors.push("license id/name missing");
    }
  }
  return errors;
}

module.exports = { buildCycloneDx, validateCycloneDx, licensesFor, TOOL_NAME };
