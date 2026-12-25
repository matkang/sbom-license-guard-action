"use strict";
/**
 * Multi-ecosystem dependency & license scanner.
 * Reads package-lock.json (v1/v2/v3), package.json, requirements.txt, pyproject.toml,
 * go.mod and Cargo.lock / Cargo.toml and returns normalised dependency records.
 */
const fs = require("node:fs");
const path = require("node:path");

const SKIP_DIRS = new Set([
  "node_modules", ".git", ".hg", ".svn", "vendor", "target", "dist", "build", ".venv", "venv", "env",
  "__pycache__", ".tox", ".mypy_cache", ".pytest_cache", "site-packages", ".next", ".cache", "coverage",
  "bower_components", ".gradle", ".idea",
]);

const MANIFESTS = new Set([
  "package-lock.json", "npm-shrinkwrap.json", "package.json", "requirements.txt", "pyproject.toml",
  "go.mod", "Cargo.lock", "Cargo.toml",
]);

function isRequirementsName(name) {
  return /^requirements.*\.txt$/i.test(name) && !/dev|test|doc|lint|ci/i.test(name) || /^requirements\.txt$/i.test(name);
}

// ---------------------------------------------------------------------------
// purl helpers (https://github.com/package-url/purl-spec)
// ---------------------------------------------------------------------------
function enc(s) {
  return encodeURIComponent(String(s)).replace(/%3A/gi, ":");
}

function purl(ecosystem, name, version) {
  let n = String(name);
  let type = ecosystem;
  if (ecosystem === "npm") {
    if (n.startsWith("@")) {
      const [scope, rest] = n.split("/");
      n = enc(scope) + "/" + enc(rest || "");
    } else n = enc(n);
  } else if (ecosystem === "pypi") {
    n = enc(n.toLowerCase().replace(/[-_.]+/g, "-"));
  } else if (ecosystem === "golang") {
    n = n.split("/").map(enc).join("/");
  } else {
    n = enc(n);
  }
  return "pkg:" + type + "/" + n + (version ? "@" + enc(version) : "");
}

// ---------------------------------------------------------------------------
// License text helpers
// ---------------------------------------------------------------------------
function licenseFromField(lic) {
  if (!lic) return "";
  if (typeof lic === "string") return lic.trim();
  if (Array.isArray(lic)) {
    const parts = lic.map(licenseFromField).filter(Boolean);
    return parts.length > 1 ? parts.map((p) => (/\s(OR|AND)\s/i.test(p) ? "(" + p + ")" : p)).join(" OR ") : parts[0] || "";
  }
  if (typeof lic === "object") {
    if (lic.expression) return String(lic.expression).trim();
    if (lic.type) return String(lic.type).trim();
    if (lic.text) return String(lic.text).trim();
    if (lic.file) return "";
  }
  return "";
}

// ---------------------------------------------------------------------------
// Minimal TOML reader (tables, arrays of tables, strings, arrays, inline tables)
// Sufficient for pyproject.toml and Cargo manifests/lockfiles.
// ---------------------------------------------------------------------------
function stripTomlComment(line) {
  let out = "";
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      out += c;
      if (c === "\\" && q === '"') { out += line[++i] ?? ""; continue; }
      if (c === q) q = null;
    } else if (c === '"' || c === "'") { q = c; out += c; }
    else if (c === "#") break;
    else out += c;
  }
  return out;
}

function splitTop(s, sep) {
  const parts = [];
  let depth = 0, q = null, cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      cur += c;
      if (c === "\\" && q === '"') { cur += s[++i] ?? ""; continue; }
      if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === "[" || c === "{") depth++;
    if (c === "]" || c === "}") depth--;
    if (c === sep && depth === 0) { parts.push(cur); cur = ""; continue; }
    cur += c;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

function parseTomlValue(v) {
  v = v.trim();
  if (!v) return "";
  if (v[0] === '"' || v[0] === "'") {
    const q = v[0];
    let out = "";
    for (let i = 1; i < v.length; i++) {
      const c = v[i];
      if (c === q && !(q === '"' && v.startsWith('"""', 0) === false && false)) return q === '"' ? out : out;
      if (c === "\\" && q === '"') {
        const n = v[++i];
        out += n === "n" ? "\n" : n === "t" ? "\t" : n;
        continue;
      }
      out += c;
    }
    return out;
  }
  if (v[0] === "[") {
    const inner = v.slice(1, v.lastIndexOf("]"));
    return splitTop(inner, ",").map(parseTomlValue);
  }
  if (v[0] === "{") {
    const inner = v.slice(1, v.lastIndexOf("}"));
    const obj = {};
    for (const part of splitTop(inner, ",")) {
      const eq = part.indexOf("=");
      if (eq < 0) continue;
      const k = part.slice(0, eq).trim().replace(/^["']|["']$/g, "");
      obj[k] = parseTomlValue(part.slice(eq + 1));
    }
    return obj;
  }
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^[+-]?\d[\d_]*$/.test(v)) return Number(v.replace(/_/g, ""));
  return v;
}

function splitKeyPath(s) {
  const keys = [];
  let cur = "", q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; else cur += c; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === ".") { keys.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  keys.push(cur.trim());
  return keys;
}

function parseToml(text) {
  const root = {};
  let current = root;
  const lines = String(text).replace(/^\uFEFF/, "").split(/\r?\n/);
  let i = 0;
  const setPath = (obj, keys, value) => {
    let o = obj;
    for (let k = 0; k < keys.length - 1; k++) {
      if (typeof o[keys[k]] !== "object" || o[keys[k]] === null || Array.isArray(o[keys[k]])) o[keys[k]] = {};
      o = o[keys[k]];
    }
    o[keys[keys.length - 1]] = value;
  };
  const getTable = (keys, arrayTable) => {
    let o = root;
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      const last = k === keys.length - 1;
      if (last && arrayTable) {
        if (!Array.isArray(o[key])) o[key] = [];
        const t = {};
        o[key].push(t);
        return t;
      }
      if (Array.isArray(o[key])) o = o[key][o[key].length - 1];
      else {
        if (typeof o[key] !== "object" || o[key] === null) o[key] = {};
        o = o[key];
      }
    }
    return o;
  };
  while (i < lines.length) {
    let line = stripTomlComment(lines[i]).trim();
    i++;
    if (!line) continue;
    if (line.startsWith("[[")) {
      const end = line.indexOf("]]");
      current = getTable(splitKeyPath(line.slice(2, end)), true);
      continue;
    }
    if (line.startsWith("[")) {
      const end = line.indexOf("]");
      current = getTable(splitKeyPath(line.slice(1, end)), false);
      continue;
    }
    const eq = (() => {
      let q = null;
      for (let j = 0; j < line.length; j++) {
        const c = line[j];
        if (q) { if (c === q) q = null; continue; }
        if (c === '"' || c === "'") { q = c; continue; }
        if (c === "=") return j;
      }
      return -1;
    })();
    if (eq < 0) continue;
    const keys = splitKeyPath(line.slice(0, eq));
    let value = line.slice(eq + 1).trim();
    // Multi-line arrays / inline tables / multi-line strings
    const balance = (s) => {
      let d = 0, q = null;
      for (let j = 0; j < s.length; j++) {
        const c = s[j];
        if (q) { if (c === "\\" && q === '"') { j++; continue; } if (c === q) q = null; continue; }
        if (c === '"' || c === "'") { q = c; continue; }
        if (c === "[" || c === "{") d++;
        if (c === "]" || c === "}") d--;
      }
      return d;
    };
    if (value.startsWith('"""') || value.startsWith("'''")) {
      const q = value.slice(0, 3);
      let body = value.slice(3);
      while (!body.includes(q) && i < lines.length) body += "\n" + lines[i++];
      value = '"' + body.slice(0, body.indexOf(q)).replace(/"/g, '\\"') + '"';
    } else {
      while (balance(value) > 0 && i < lines.length) {
        value += " " + stripTomlComment(lines[i]).trim();
        i++;
      }
    }
    setPath(current, keys, parseTomlValue(value));
  }
  return root;
}

// ---------------------------------------------------------------------------
// File discovery
// ---------------------------------------------------------------------------
function discover(target, notes) {
  const st = fs.statSync(target);
  if (st.isFile()) return [target];
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 12) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { notes.push("Cannot read " + dir + ": " + e.message); return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        walk(p, depth + 1);
      } else if (e.isFile()) {
        if (MANIFESTS.has(e.name) || isRequirementsName(e.name)) found.push(p);
      }
    }
  };
  walk(target, 0);
  return found;
}

function readJson(file) {
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  return JSON.parse(text);
}

function rel(file, base) {
  const r = path.relative(base, file);
  return (r && !r.startsWith("..") ? r : file).split(path.sep).join("/");
}

// ---------------------------------------------------------------------------
// npm
// ---------------------------------------------------------------------------
function npmNameFromPath(key, entry) {
  if (entry && entry.name) return entry.name;
  const idx = key.lastIndexOf("node_modules/");
  if (idx >= 0) return key.slice(idx + "node_modules/".length);
  return key.split("/").pop();
}

function installedNpmLicense(lockDir, key) {
  const p = path.join(lockDir, key, "package.json");
  try {
    if (!fs.existsSync(p)) return "";
    const pj = readJson(p);
    return licenseFromField(pj.license) || licenseFromField(pj.licenses);
  } catch { return ""; }
}

function parsePackageLock(file, base, notes) {
  const lock = readJson(file);
  const lockDir = path.dirname(file);
  const source = rel(file, base);
  const out = [];
  let root = null;
  if (lock.packages && typeof lock.packages === "object") {
    for (const [key, entry] of Object.entries(lock.packages)) {
      if (!entry || typeof entry !== "object") continue;
      if (key === "") {
        root = { name: entry.name || lock.name || path.basename(lockDir), version: entry.version || lock.version || "", license: licenseFromField(entry.license) };
        continue;
      }
      if (entry.link) continue; // workspace symlink; the real entry is listed separately
      const name = npmNameFromPath(key, entry);
      let license = licenseFromField(entry.license) || licenseFromField(entry.licenses);
      if (!license) license = installedNpmLicense(lockDir, key);
      out.push({
        name, version: entry.version || "", ecosystem: "npm", license,
        dev: !!entry.dev, optional: !!entry.optional, source,
      });
    }
    if (!root) root = { name: lock.name || path.basename(lockDir), version: lock.version || "", license: "" };
  } else if (lock.dependencies && typeof lock.dependencies === "object") {
    root = { name: lock.name || path.basename(lockDir), version: lock.version || "", license: "" };
    const visit = (deps) => {
      for (const [name, entry] of Object.entries(deps || {})) {
        if (!entry || typeof entry !== "object") continue;
        out.push({ name, version: entry.version || "", ecosystem: "npm", license: licenseFromField(entry.license), dev: !!entry.dev, optional: !!entry.optional, source });
        if (entry.dependencies) visit(entry.dependencies);
      }
    };
    visit(lock.dependencies);
  } else {
    notes.push(source + ": no packages or dependencies found in lockfile.");
  }
  if (root && !root.license) {
    const pj = path.join(lockDir, "package.json");
    if (fs.existsSync(pj)) { try { root.license = licenseFromField(readJson(pj).license); } catch {} }
  }
  return { deps: out, root, dir: lockDir };
}

function depSpecVersion(spec) {
  const s = String(spec || "").trim();
  return /^\d+\.\d+\.\d+[\w.\-+]*$/.test(s) ? s : s.replace(/^[\^~=v]+/, "");
}

function parsePackageJson(file, base) {
  const pj = readJson(file);
  const source = rel(file, base);
  const out = [];
  const groups = [["dependencies", false], ["optionalDependencies", false], ["peerDependencies", false], ["devDependencies", true]];
  for (const [g, dev] of groups) {
    const deps = pj[g];
    if (!deps || typeof deps !== "object") continue;
    for (const [name, spec] of Object.entries(deps)) {
      out.push({ name, version: depSpecVersion(spec), ecosystem: "npm", license: "", dev, source, declaredOnly: true });
    }
  }
  return { deps: out, root: { name: pj.name || path.basename(path.dirname(file)), version: pj.version || "", license: licenseFromField(pj.license) || licenseFromField(pj.licenses) } };
}

// ---------------------------------------------------------------------------
// Python
// ---------------------------------------------------------------------------
function parseRequirementLine(line) {
  let s = line.trim();
  if (!s || s.startsWith("#")) return null;
  if (/^(-r|-c|--requirement|--constraint|-e|--editable|-f|--find-links|-i|--index-url|--extra-index-url|--hash|--pre|--no-binary|--only-binary|--trusted-host)\b/.test(s) && !/^(git|https?)\+/.test(s)) {
    const m = s.match(/^(?:-r|-c|--requirement|--constraint)\s+(\S+)/);
    return m ? { include: m[1] } : null;
  }
  s = s.replace(/\s+#.*$/, "");
  s = s.replace(/--hash=\S+/g, "").trim();
  s = s.replace(/\\$/, "").trim();
  if (/^(?:[A-Za-z][A-Za-z0-9.+-]*:)?\/\//.test(s) || /^(?:git|hg|svn|bzr)\+/.test(s) || /^\.{0,2}\//.test(s) || /^file:/.test(s)) return null;
  // PEP 508 direct URL
  let m = s.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?:@\s*(\S+))?\s*(.*)$/);
  if (!m) return null;
  const name = m[1];
  let rest = (m[3] || "").split(";")[0].trim();
  let version = "";
  const vm = rest.match(/^\(?\s*(===|==|~=|>=|<=|!=|>|<)\s*([^,\s)]+)/);
  if (vm) version = vm[2].replace(/\.\*$/, "");
  return { name, version };
}

function parseRequirements(file, base, notes, seen = new Set()) {
  const real = path.resolve(file);
  if (seen.has(real)) return [];
  seen.add(real);
  const source = rel(file, base);
  const out = [];
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  let buf = "";
  for (const raw of lines) {
    let line = raw;
    if (buf) { line = buf + line.trim(); buf = ""; }
    if (/\\\s*$/.test(line)) { buf = line.replace(/\\\s*$/, ""); continue; }
    const r = parseRequirementLine(line);
    if (!r) continue;
    if (r.include) {
      const inc = path.resolve(path.dirname(file), r.include);
      if (fs.existsSync(inc)) out.push(...parseRequirements(inc, base, notes, seen));
      else notes.push(source + ": included requirements file not found: " + r.include);
      continue;
    }
    out.push({ name: r.name, version: r.version, ecosystem: "pypi", license: "", source });
  }
  return out;
}

function pep508Name(spec) {
  const m = String(spec).trim().match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(.*)$/);
  if (!m) return null;
  const rest = (m[2] || "").replace(/^@\s*\S+/, "").split(";")[0];
  const vm = rest.match(/(===|==|~=|>=)\s*([^\s,)]+)/);
  return { name: m[1], version: vm ? vm[2].replace(/\.\*$/, "") : "" };
}

function parsePyproject(file, base) {
  const doc = parseToml(fs.readFileSync(file, "utf8"));
  const source = rel(file, base);
  const out = [];
  const project = doc.project || {};
  const add = (spec, dev) => {
    const p = pep508Name(spec);
    if (p) out.push({ name: p.name, version: p.version, ecosystem: "pypi", license: "", dev, source });
  };
  for (const d of Array.isArray(project.dependencies) ? project.dependencies : []) add(d, false);
  if (project["optional-dependencies"] && typeof project["optional-dependencies"] === "object") {
    for (const list of Object.values(project["optional-dependencies"])) if (Array.isArray(list)) for (const d of list) add(d, true);
  }
  const poetry = doc.tool && doc.tool.poetry;
  if (poetry && poetry.dependencies && typeof poetry.dependencies === "object") {
    for (const [name, spec] of Object.entries(poetry.dependencies)) {
      if (name.toLowerCase() === "python") continue;
      let version = "";
      if (typeof spec === "string") version = spec.replace(/^[\^~=]+/, "");
      else if (spec && typeof spec === "object" && typeof spec.version === "string") version = spec.version.replace(/^[\^~=]+/, "");
      out.push({ name, version, ecosystem: "pypi", license: "", dev: !!(spec && spec.optional), source });
    }
  }
  if (poetry && poetry.group && typeof poetry.group === "object") {
    for (const g of Object.values(poetry.group)) {
      if (g && g.dependencies) for (const [name, spec] of Object.entries(g.dependencies)) {
        if (name.toLowerCase() === "python") continue;
        const version = typeof spec === "string" ? spec.replace(/^[\^~=]+/, "") : (spec && spec.version ? String(spec.version).replace(/^[\^~=]+/, "") : "");
        out.push({ name, version, ecosystem: "pypi", license: "", dev: true, source });
      }
    }
  }
  const pdm = doc.tool && doc.tool.pdm;
  if (pdm && pdm["dev-dependencies"]) {
    for (const list of Object.values(pdm["dev-dependencies"])) if (Array.isArray(list)) for (const d of list) add(d, true);
  }
  let license = licenseFromField(project.license) || (poetry && typeof poetry.license === "string" ? poetry.license : "");
  const name = project.name || (poetry && poetry.name) || path.basename(path.dirname(file));
  const version = project.version || (poetry && poetry.version) || "";
  return { deps: out, root: { name, version: String(version), license } };
}

// ---------------------------------------------------------------------------
// Go
// ---------------------------------------------------------------------------
function parseGoMod(file, base) {
  const source = rel(file, base);
  const text = fs.readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/);
  const out = [];
  const replaces = new Map();
  let moduleName = "";
  let block = null;
  const unq = (s) => s.replace(/^"|"$/g, "");
  const handleReplace = (s) => {
    const m = s.match(/^(\S+)(?:\s+(\S+))?\s+=>\s+(\S+)(?:\s+(\S+))?/);
    if (m) replaces.set(unq(m[1]) + "@" + (m[2] || ""), { name: unq(m[3]), version: m[4] || "" });
  };
  for (const raw of lines) {
    const line = raw.replace(/\/\/.*$/, (c, off) => raw.slice(0, off).trim() === "" ? "" : c).trim();
    const comment = (raw.match(/\/\/(.*)$/) || [])[1] || "";
    const code = raw.replace(/\/\/.*$/, "").trim();
    if (!code) continue;
    if (block) {
      if (code === ")") { block = null; continue; }
      if (block === "require") {
        const m = code.match(/^(\S+)\s+(\S+)/);
        if (m) out.push({ name: unq(m[1]), version: unq(m[2]), ecosystem: "golang", license: "", dev: /indirect/.test(comment), source });
      } else if (block === "replace") handleReplace(code);
      continue;
    }
    let m;
    if ((m = code.match(/^module\s+(\S+)/))) { moduleName = unq(m[1]); continue; }
    if (/^require\s*\($/.test(code)) { block = "require"; continue; }
    if (/^replace\s*\($/.test(code)) { block = "replace"; continue; }
    if (/^(exclude|retract)\s*\($/.test(code)) { block = "skip"; continue; }
    if ((m = code.match(/^require\s+(\S+)\s+(\S+)/))) { out.push({ name: unq(m[1]), version: unq(m[2]), ecosystem: "golang", license: "", dev: /indirect/.test(comment), source }); continue; }
    if ((m = code.match(/^replace\s+(.+)$/))) handleReplace(m[1]);
  }
  for (const d of out) {
    const rep = replaces.get(d.name + "@" + d.version) || replaces.get(d.name + "@");
    if (rep) {
      d.replacedBy = rep.name + (rep.version ? "@" + rep.version : "");
      if (rep.version) { d.name = rep.name; d.version = rep.version; }
    }
  }
  return { deps: out, root: { name: moduleName || path.basename(path.dirname(file)), version: "", license: "" } };
}

// ---------------------------------------------------------------------------
// Cargo
// ---------------------------------------------------------------------------
function cargoLicense(doc) {
  const pkg = doc.package || {};
  if (typeof pkg.license === "string") return pkg.license;
  if (pkg.license && typeof pkg.license === "object" && pkg.license.workspace && doc.workspace && doc.workspace.package) return doc.workspace.package.license || "";
  if (pkg["license-file"] || pkg["license_file"]) return "";
  return "";
}

function parseCargoToml(file) {
  try { return parseToml(fs.readFileSync(file, "utf8")); } catch { return {}; }
}

function parseCargoLock(file, base) {
  const source = rel(file, base);
  const doc = parseToml(fs.readFileSync(file, "utf8"));
  const dir = path.dirname(file);
  const manifestPath = path.join(dir, "Cargo.toml");
  const manifest = fs.existsSync(manifestPath) ? parseCargoToml(manifestPath) : {};
  const localNames = new Set();
  if (manifest.package && manifest.package.name) localNames.add(manifest.package.name);
  const pkgs = Array.isArray(doc.package) ? doc.package : [];
  const out = [];
  let root = null;
  for (const p of pkgs) {
    if (!p || !p.name) continue;
    if (!p.source) {
      // Path/workspace member: local crate, not a third-party dependency.
      if (!root && (!manifest.package || manifest.package.name === p.name)) {
        root = { name: p.name, version: p.version || "", license: cargoLicense(manifest) };
      }
      localNames.add(p.name);
      continue;
    }
    out.push({ name: p.name, version: p.version || "", ecosystem: "cargo", license: typeof p.license === "string" ? p.license : "", source });
  }
  if (!root) {
    const name = (manifest.package && manifest.package.name) || path.basename(dir);
    root = { name, version: (manifest.package && manifest.package.version) || "", license: cargoLicense(manifest) };
  }
  return { deps: out, root };
}

function parseCargoManifestOnly(file, base) {
  const source = rel(file, base);
  const doc = parseCargoToml(file);
  const out = [];
  const sections = [["dependencies", false], ["build-dependencies", true], ["dev-dependencies", true]];
  const collect = (tbl, dev) => {
    if (!tbl || typeof tbl !== "object") return;
    for (const [key, spec] of Object.entries(tbl)) {
      let name = key, version = "";
      if (typeof spec === "string") version = spec;
      else if (spec && typeof spec === "object") {
        if (spec.package) name = spec.package;
        if (typeof spec.version === "string") version = spec.version;
        if (spec.path && !spec.version) continue; // local path dependency
      }
      out.push({ name, version: String(version).replace(/^[\^~=]+/, ""), ecosystem: "cargo", license: "", dev, source });
    }
  };
  for (const [s, dev] of sections) collect(doc[s], dev);
  if (doc.target && typeof doc.target === "object") {
    for (const t of Object.values(doc.target)) for (const [s, dev] of sections) if (t) collect(t[s], dev);
  }
  if (doc.workspace && doc.workspace.dependencies) collect(doc.workspace.dependencies, false);
  const root = { name: (doc.package && doc.package.name) || path.basename(path.dirname(file)), version: (doc.package && String(doc.package.version || "")) || "", license: cargoLicense(doc) };
  return { deps: out, root };
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------
/**
 * Scan a directory (or a single manifest file).
 * Returns { packages, roots, files, notes }.
 */
function scan(target, options = {}) {
  let base = options.base || (fs.statSync(target).isDirectory() ? target : path.dirname(target));
  const relToBase = path.relative(base, target);
  if (relToBase.startsWith("..") || path.isAbsolute(relToBase)) base = fs.statSync(target).isDirectory() ? target : path.dirname(target);
  const notes = [];
  const files = discover(target, notes);
  const lockDirs = new Set();
  const cargoLockDirs = new Set();
  for (const f of files) {
    const b = path.basename(f);
    if (b === "package-lock.json" || b === "npm-shrinkwrap.json") lockDirs.add(path.dirname(f));
    if (b === "Cargo.lock") cargoLockDirs.add(path.dirname(f));
  }
  const packages = [];
  const roots = [];
  const used = [];
  for (const f of files) {
    const b = path.basename(f);
    const dir = path.dirname(f);
    try {
      if (b === "package-lock.json" || b === "npm-shrinkwrap.json") {
        const r = parsePackageLock(f, base, notes);
        packages.push(...r.deps);
        if (r.root) roots.push({ ...r.root, ecosystem: "npm", source: rel(f, base) });
        used.push(rel(f, base));
      } else if (b === "package.json") {
        if (lockDirs.has(dir)) continue; // lockfile is authoritative for this project
        const r = parsePackageJson(f, base);
        packages.push(...r.deps);
        roots.push({ ...r.root, ecosystem: "npm", source: rel(f, base) });
        used.push(rel(f, base));
      } else if (isRequirementsName(b)) {
        packages.push(...parseRequirements(f, base, notes));
        used.push(rel(f, base));
      } else if (b === "pyproject.toml") {
        const r = parsePyproject(f, base);
        // If a requirements.txt sits beside pyproject, keep both but dedupe later.
        packages.push(...r.deps);
        roots.push({ ...r.root, ecosystem: "pypi", source: rel(f, base) });
        used.push(rel(f, base));
      } else if (b === "go.mod") {
        const r = parseGoMod(f, base);
        packages.push(...r.deps);
        roots.push({ ...r.root, ecosystem: "golang", source: rel(f, base) });
        used.push(rel(f, base));
      } else if (b === "Cargo.lock") {
        const r = parseCargoLock(f, base);
        packages.push(...r.deps);
        roots.push({ ...r.root, ecosystem: "cargo", source: rel(f, base) });
        used.push(rel(f, base));
      } else if (b === "Cargo.toml") {
        if (cargoLockDirs.has(dir)) continue;
        const r = parseCargoManifestOnly(f, base);
        packages.push(...r.deps);
        roots.push({ ...r.root, ecosystem: "cargo", source: rel(f, base) });
        used.push(rel(f, base));
      }
    } catch (e) {
      notes.push(rel(f, base) + ": could not parse (" + e.message + ")");
    }
  }

  // Dedupe by ecosystem + lowercase name + version; prefer entries that declare a license.
  const map = new Map();
  for (const p of packages) {
    if (!p.name) continue;
    const key = p.ecosystem + "|" + (p.ecosystem === "pypi" ? p.name.toLowerCase().replace(/[-_.]+/g, "-") : p.name) + "|" + p.version;
    const prev = map.get(key);
    if (!prev) { map.set(key, { ...p, sources: [p.source] }); continue; }
    if (!prev.license && p.license) prev.license = p.license;
    if (!prev.sources.includes(p.source)) prev.sources.push(p.source);
    if (prev.dev && !p.dev) prev.dev = false;
  }
  const result = [...map.values()].map((p) => ({ ...p, purl: purl(p.ecosystem, p.name, p.version) }));
  result.sort((a, b) => a.ecosystem.localeCompare(b.ecosystem) || a.name.localeCompare(b.name) || String(a.version).localeCompare(String(b.version)));
  return { packages: result, roots, files: used, notes };
}

module.exports = { scan, purl, parseToml, parsePackageLock, parseRequirements, parsePyproject, parseGoMod, parseCargoLock, licenseFromField, discover };
