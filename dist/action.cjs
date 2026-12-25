"use strict";
var __getOwnPropNames = Object.getOwnPropertyNames;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};

// src/scanner.js
var require_scanner = __commonJS({
  "src/scanner.js"(exports2, module2) {
    "use strict";
    var fs2 = require("node:fs");
    var path2 = require("node:path");
    var SKIP_DIRS = /* @__PURE__ */ new Set([
      "node_modules",
      ".git",
      ".hg",
      ".svn",
      "vendor",
      "target",
      "dist",
      "build",
      ".venv",
      "venv",
      "env",
      "__pycache__",
      ".tox",
      ".mypy_cache",
      ".pytest_cache",
      "site-packages",
      ".next",
      ".cache",
      "coverage",
      "bower_components",
      ".gradle",
      ".idea"
    ]);
    var MANIFESTS = /* @__PURE__ */ new Set([
      "package-lock.json",
      "npm-shrinkwrap.json",
      "package.json",
      "requirements.txt",
      "pyproject.toml",
      "go.mod",
      "Cargo.lock",
      "Cargo.toml"
    ]);
    function isRequirementsName(name) {
      return /^requirements.*\.txt$/i.test(name) && !/dev|test|doc|lint|ci/i.test(name) || /^requirements\.txt$/i.test(name);
    }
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
    function licenseFromField(lic) {
      if (!lic) return "";
      if (typeof lic === "string") return lic.trim();
      if (Array.isArray(lic)) {
        const parts = lic.map(licenseFromField).filter(Boolean);
        return parts.length > 1 ? parts.map((p) => /\s(OR|AND)\s/i.test(p) ? "(" + p + ")" : p).join(" OR ") : parts[0] || "";
      }
      if (typeof lic === "object") {
        if (lic.expression) return String(lic.expression).trim();
        if (lic.type) return String(lic.type).trim();
        if (lic.text) return String(lic.text).trim();
        if (lic.file) return "";
      }
      return "";
    }
    function stripTomlComment(line) {
      let out = "";
      let q = null;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (q) {
          out += c;
          if (c === "\\" && q === '"') {
            out += line[++i] ?? "";
            continue;
          }
          if (c === q) q = null;
        } else if (c === '"' || c === "'") {
          q = c;
          out += c;
        } else if (c === "#") break;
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
          if (c === "\\" && q === '"') {
            cur += s[++i] ?? "";
            continue;
          }
          if (c === q) q = null;
          continue;
        }
        if (c === '"' || c === "'") {
          q = c;
          cur += c;
          continue;
        }
        if (c === "[" || c === "{") depth++;
        if (c === "]" || c === "}") depth--;
        if (c === sep && depth === 0) {
          parts.push(cur);
          cur = "";
          continue;
        }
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
            out += n === "n" ? "\n" : n === "t" ? "	" : n;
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
        if (q) {
          if (c === q) q = null;
          else cur += c;
          continue;
        }
        if (c === '"' || c === "'") {
          q = c;
          continue;
        }
        if (c === ".") {
          keys.push(cur.trim());
          cur = "";
          continue;
        }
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
            if (q) {
              if (c === q) q = null;
              continue;
            }
            if (c === '"' || c === "'") {
              q = c;
              continue;
            }
            if (c === "=") return j;
          }
          return -1;
        })();
        if (eq < 0) continue;
        const keys = splitKeyPath(line.slice(0, eq));
        let value = line.slice(eq + 1).trim();
        const balance = (s) => {
          let d = 0, q = null;
          for (let j = 0; j < s.length; j++) {
            const c = s[j];
            if (q) {
              if (c === "\\" && q === '"') {
                j++;
                continue;
              }
              if (c === q) q = null;
              continue;
            }
            if (c === '"' || c === "'") {
              q = c;
              continue;
            }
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
    function discover(target, notes) {
      const st = fs2.statSync(target);
      if (st.isFile()) return [target];
      const found = [];
      const walk = (dir, depth) => {
        if (depth > 12) return;
        let entries;
        try {
          entries = fs2.readdirSync(dir, { withFileTypes: true });
        } catch (e) {
          notes.push("Cannot read " + dir + ": " + e.message);
          return;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const e of entries) {
          const p = path2.join(dir, e.name);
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
      const text = fs2.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
      return JSON.parse(text);
    }
    function rel(file, base) {
      const r = path2.relative(base, file);
      return (r && !r.startsWith("..") ? r : file).split(path2.sep).join("/");
    }
    function npmNameFromPath(key, entry) {
      if (entry && entry.name) return entry.name;
      const idx = key.lastIndexOf("node_modules/");
      if (idx >= 0) return key.slice(idx + "node_modules/".length);
      return key.split("/").pop();
    }
    function installedNpmLicense(lockDir, key) {
      const p = path2.join(lockDir, key, "package.json");
      try {
        if (!fs2.existsSync(p)) return "";
        const pj = readJson(p);
        return licenseFromField(pj.license) || licenseFromField(pj.licenses);
      } catch {
        return "";
      }
    }
    function parsePackageLock(file, base, notes) {
      const lock = readJson(file);
      const lockDir = path2.dirname(file);
      const source = rel(file, base);
      const out = [];
      let root = null;
      if (lock.packages && typeof lock.packages === "object") {
        for (const [key, entry] of Object.entries(lock.packages)) {
          if (!entry || typeof entry !== "object") continue;
          if (key === "") {
            root = { name: entry.name || lock.name || path2.basename(lockDir), version: entry.version || lock.version || "", license: licenseFromField(entry.license) };
            continue;
          }
          if (entry.link) continue;
          const name = npmNameFromPath(key, entry);
          let license = licenseFromField(entry.license) || licenseFromField(entry.licenses);
          if (!license) license = installedNpmLicense(lockDir, key);
          out.push({
            name,
            version: entry.version || "",
            ecosystem: "npm",
            license,
            dev: !!entry.dev,
            optional: !!entry.optional,
            source
          });
        }
        if (!root) root = { name: lock.name || path2.basename(lockDir), version: lock.version || "", license: "" };
      } else if (lock.dependencies && typeof lock.dependencies === "object") {
        root = { name: lock.name || path2.basename(lockDir), version: lock.version || "", license: "" };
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
        const pj = path2.join(lockDir, "package.json");
        if (fs2.existsSync(pj)) {
          try {
            root.license = licenseFromField(readJson(pj).license);
          } catch {
          }
        }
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
      return { deps: out, root: { name: pj.name || path2.basename(path2.dirname(file)), version: pj.version || "", license: licenseFromField(pj.license) || licenseFromField(pj.licenses) } };
    }
    function parseRequirementLine(line) {
      let s = line.trim();
      if (!s || s.startsWith("#")) return null;
      if (/^(-r|-c|--requirement|--constraint|-e|--editable|-f|--find-links|-i|--index-url|--extra-index-url|--hash|--pre|--no-binary|--only-binary|--trusted-host)\b/.test(s) && !/^(git|https?)\+/.test(s)) {
        const m2 = s.match(/^(?:-r|-c|--requirement|--constraint)\s+(\S+)/);
        return m2 ? { include: m2[1] } : null;
      }
      s = s.replace(/\s+#.*$/, "");
      s = s.replace(/--hash=\S+/g, "").trim();
      s = s.replace(/\\$/, "").trim();
      if (/^(?:[A-Za-z][A-Za-z0-9.+-]*:)?\/\//.test(s) || /^(?:git|hg|svn|bzr)\+/.test(s) || /^\.{0,2}\//.test(s) || /^file:/.test(s)) return null;
      let m = s.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?:@\s*(\S+))?\s*(.*)$/);
      if (!m) return null;
      const name = m[1];
      let rest = (m[3] || "").split(";")[0].trim();
      let version = "";
      const vm = rest.match(/^\(?\s*(===|==|~=|>=|<=|!=|>|<)\s*([^,\s)]+)/);
      if (vm) version = vm[2].replace(/\.\*$/, "");
      return { name, version };
    }
    function parseRequirements(file, base, notes, seen = /* @__PURE__ */ new Set()) {
      const real = path2.resolve(file);
      if (seen.has(real)) return [];
      seen.add(real);
      const source = rel(file, base);
      const out = [];
      const lines = fs2.readFileSync(file, "utf8").split(/\r?\n/);
      let buf = "";
      for (const raw of lines) {
        let line = raw;
        if (buf) {
          line = buf + line.trim();
          buf = "";
        }
        if (/\\\s*$/.test(line)) {
          buf = line.replace(/\\\s*$/, "");
          continue;
        }
        const r = parseRequirementLine(line);
        if (!r) continue;
        if (r.include) {
          const inc = path2.resolve(path2.dirname(file), r.include);
          if (fs2.existsSync(inc)) out.push(...parseRequirements(inc, base, notes, seen));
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
      const doc = parseToml(fs2.readFileSync(file, "utf8"));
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
        for (const [name2, spec] of Object.entries(poetry.dependencies)) {
          if (name2.toLowerCase() === "python") continue;
          let version2 = "";
          if (typeof spec === "string") version2 = spec.replace(/^[\^~=]+/, "");
          else if (spec && typeof spec === "object" && typeof spec.version === "string") version2 = spec.version.replace(/^[\^~=]+/, "");
          out.push({ name: name2, version: version2, ecosystem: "pypi", license: "", dev: !!(spec && spec.optional), source });
        }
      }
      if (poetry && poetry.group && typeof poetry.group === "object") {
        for (const g of Object.values(poetry.group)) {
          if (g && g.dependencies) for (const [name2, spec] of Object.entries(g.dependencies)) {
            if (name2.toLowerCase() === "python") continue;
            const version2 = typeof spec === "string" ? spec.replace(/^[\^~=]+/, "") : spec && spec.version ? String(spec.version).replace(/^[\^~=]+/, "") : "";
            out.push({ name: name2, version: version2, ecosystem: "pypi", license: "", dev: true, source });
          }
        }
      }
      const pdm = doc.tool && doc.tool.pdm;
      if (pdm && pdm["dev-dependencies"]) {
        for (const list of Object.values(pdm["dev-dependencies"])) if (Array.isArray(list)) for (const d of list) add(d, true);
      }
      let license = licenseFromField(project.license) || (poetry && typeof poetry.license === "string" ? poetry.license : "");
      const name = project.name || poetry && poetry.name || path2.basename(path2.dirname(file));
      const version = project.version || poetry && poetry.version || "";
      return { deps: out, root: { name, version: String(version), license } };
    }
    function parseGoMod(file, base) {
      const source = rel(file, base);
      const text = fs2.readFileSync(file, "utf8");
      const lines = text.split(/\r?\n/);
      const out = [];
      const replaces = /* @__PURE__ */ new Map();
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
        const code2 = raw.replace(/\/\/.*$/, "").trim();
        if (!code2) continue;
        if (block) {
          if (code2 === ")") {
            block = null;
            continue;
          }
          if (block === "require") {
            const m2 = code2.match(/^(\S+)\s+(\S+)/);
            if (m2) out.push({ name: unq(m2[1]), version: unq(m2[2]), ecosystem: "golang", license: "", dev: /indirect/.test(comment), source });
          } else if (block === "replace") handleReplace(code2);
          continue;
        }
        let m;
        if (m = code2.match(/^module\s+(\S+)/)) {
          moduleName = unq(m[1]);
          continue;
        }
        if (/^require\s*\($/.test(code2)) {
          block = "require";
          continue;
        }
        if (/^replace\s*\($/.test(code2)) {
          block = "replace";
          continue;
        }
        if (/^(exclude|retract)\s*\($/.test(code2)) {
          block = "skip";
          continue;
        }
        if (m = code2.match(/^require\s+(\S+)\s+(\S+)/)) {
          out.push({ name: unq(m[1]), version: unq(m[2]), ecosystem: "golang", license: "", dev: /indirect/.test(comment), source });
          continue;
        }
        if (m = code2.match(/^replace\s+(.+)$/)) handleReplace(m[1]);
      }
      for (const d of out) {
        const rep = replaces.get(d.name + "@" + d.version) || replaces.get(d.name + "@");
        if (rep) {
          d.replacedBy = rep.name + (rep.version ? "@" + rep.version : "");
          if (rep.version) {
            d.name = rep.name;
            d.version = rep.version;
          }
        }
      }
      return { deps: out, root: { name: moduleName || path2.basename(path2.dirname(file)), version: "", license: "" } };
    }
    function cargoLicense(doc) {
      const pkg = doc.package || {};
      if (typeof pkg.license === "string") return pkg.license;
      if (pkg.license && typeof pkg.license === "object" && pkg.license.workspace && doc.workspace && doc.workspace.package) return doc.workspace.package.license || "";
      if (pkg["license-file"] || pkg["license_file"]) return "";
      return "";
    }
    function parseCargoToml(file) {
      try {
        return parseToml(fs2.readFileSync(file, "utf8"));
      } catch {
        return {};
      }
    }
    function parseCargoLock(file, base) {
      const source = rel(file, base);
      const doc = parseToml(fs2.readFileSync(file, "utf8"));
      const dir = path2.dirname(file);
      const manifestPath = path2.join(dir, "Cargo.toml");
      const manifest = fs2.existsSync(manifestPath) ? parseCargoToml(manifestPath) : {};
      const localNames = /* @__PURE__ */ new Set();
      if (manifest.package && manifest.package.name) localNames.add(manifest.package.name);
      const pkgs = Array.isArray(doc.package) ? doc.package : [];
      const out = [];
      let root = null;
      for (const p of pkgs) {
        if (!p || !p.name) continue;
        if (!p.source) {
          if (!root && (!manifest.package || manifest.package.name === p.name)) {
            root = { name: p.name, version: p.version || "", license: cargoLicense(manifest) };
          }
          localNames.add(p.name);
          continue;
        }
        out.push({ name: p.name, version: p.version || "", ecosystem: "cargo", license: typeof p.license === "string" ? p.license : "", source });
      }
      if (!root) {
        const name = manifest.package && manifest.package.name || path2.basename(dir);
        root = { name, version: manifest.package && manifest.package.version || "", license: cargoLicense(manifest) };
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
            if (spec.path && !spec.version) continue;
          }
          out.push({ name, version: String(version).replace(/^[\^~=]+/, ""), ecosystem: "cargo", license: "", dev, source });
        }
      };
      for (const [s, dev] of sections) collect(doc[s], dev);
      if (doc.target && typeof doc.target === "object") {
        for (const t of Object.values(doc.target)) for (const [s, dev] of sections) if (t) collect(t[s], dev);
      }
      if (doc.workspace && doc.workspace.dependencies) collect(doc.workspace.dependencies, false);
      const root = { name: doc.package && doc.package.name || path2.basename(path2.dirname(file)), version: doc.package && String(doc.package.version || "") || "", license: cargoLicense(doc) };
      return { deps: out, root };
    }
    function scan2(target, options = {}) {
      let base = options.base || (fs2.statSync(target).isDirectory() ? target : path2.dirname(target));
      const relToBase = path2.relative(base, target);
      if (relToBase.startsWith("..") || path2.isAbsolute(relToBase)) base = fs2.statSync(target).isDirectory() ? target : path2.dirname(target);
      const notes = [];
      const files = discover(target, notes);
      const lockDirs = /* @__PURE__ */ new Set();
      const cargoLockDirs = /* @__PURE__ */ new Set();
      for (const f of files) {
        const b = path2.basename(f);
        if (b === "package-lock.json" || b === "npm-shrinkwrap.json") lockDirs.add(path2.dirname(f));
        if (b === "Cargo.lock") cargoLockDirs.add(path2.dirname(f));
      }
      const packages = [];
      const roots = [];
      const used = [];
      for (const f of files) {
        const b = path2.basename(f);
        const dir = path2.dirname(f);
        try {
          if (b === "package-lock.json" || b === "npm-shrinkwrap.json") {
            const r = parsePackageLock(f, base, notes);
            packages.push(...r.deps);
            if (r.root) roots.push({ ...r.root, ecosystem: "npm", source: rel(f, base) });
            used.push(rel(f, base));
          } else if (b === "package.json") {
            if (lockDirs.has(dir)) continue;
            const r = parsePackageJson(f, base);
            packages.push(...r.deps);
            roots.push({ ...r.root, ecosystem: "npm", source: rel(f, base) });
            used.push(rel(f, base));
          } else if (isRequirementsName(b)) {
            packages.push(...parseRequirements(f, base, notes));
            used.push(rel(f, base));
          } else if (b === "pyproject.toml") {
            const r = parsePyproject(f, base);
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
      const map = /* @__PURE__ */ new Map();
      for (const p of packages) {
        if (!p.name) continue;
        const key = p.ecosystem + "|" + (p.ecosystem === "pypi" ? p.name.toLowerCase().replace(/[-_.]+/g, "-") : p.name) + "|" + p.version;
        const prev = map.get(key);
        if (!prev) {
          map.set(key, { ...p, sources: [p.source] });
          continue;
        }
        if (!prev.license && p.license) prev.license = p.license;
        if (!prev.sources.includes(p.source)) prev.sources.push(p.source);
        if (prev.dev && !p.dev) prev.dev = false;
      }
      const result = [...map.values()].map((p) => ({ ...p, purl: purl(p.ecosystem, p.name, p.version) }));
      result.sort((a, b) => a.ecosystem.localeCompare(b.ecosystem) || a.name.localeCompare(b.name) || String(a.version).localeCompare(String(b.version)));
      return { packages: result, roots, files: used, notes };
    }
    module2.exports = { scan: scan2, purl, parseToml, parsePackageLock, parseRequirements, parsePyproject, parseGoMod, parseCargoLock, licenseFromField, discover };
  }
});

// src/licenses.js
var require_licenses = __commonJS({
  "src/licenses.js"(exports2, module2) {
    "use strict";
    var TIERS = ["permissive", "weak-copyleft", "unknown", "source-available", "strong-copyleft"];
    var RANK = { permissive: 0, "weak-copyleft": 1, unknown: 2, "source-available": 3, "strong-copyleft": 4 };
    var CANON = /* @__PURE__ */ new Map();
    function reg(tier, ids) {
      for (const id of ids) CANON.set(id.toLowerCase(), { id, tier });
    }
    reg("permissive", [
      "MIT",
      "MIT-0",
      "MIT-CMU",
      "MIT-Modern-Variant",
      "MIT-open-group",
      "Apache-2.0",
      "Apache-1.1",
      "Apache-1.0",
      "BSD-1-Clause",
      "BSD-2-Clause",
      "BSD-3-Clause",
      "BSD-2-Clause-Patent",
      "BSD-3-Clause-Clear",
      "BSD-3-Clause-LBNL",
      "BSD-4-Clause",
      "BSD-4-Clause-UC",
      "0BSD",
      "ISC",
      "Unlicense",
      "CC0-1.0",
      "Zlib",
      "libpng-2.0",
      "BSL-1.0",
      "PostgreSQL",
      "Python-2.0",
      "PSF-2.0",
      "BlueOak-1.0.0",
      "WTFPL",
      "X11",
      "NCSA",
      "ICU",
      "Unicode-DFS-2016",
      "Unicode-3.0",
      "AFL-3.0",
      "Artistic-2.0",
      "JSON",
      "MS-PL",
      "UPL-1.0",
      "NTP",
      "curl",
      "HPND",
      "FTL",
      "IJG",
      "MirOS",
      "Fair",
      "blessing",
      "CC-BY-3.0",
      "CC-BY-4.0",
      "OFL-1.1",
      "Beerware",
      "bzip2-1.0.6",
      "Libpng",
      "OpenSSL",
      "SSLeay",
      "W3C",
      "Xnet",
      "Zend-2.0",
      "AML",
      "CNRI-Python",
      "Intel",
      "OLDAP-2.8",
      "PHP-3.01",
      "TCL",
      "Vim",
      "Ruby",
      "FSFAP",
      "FSFUL",
      "FSFULLR",
      "Spencer-99",
      "SGI-B-2.0",
      "Info-ZIP",
      "libtiff",
      "Adobe-Glyph",
      "Bitstream-Vera",
      "OML",
      "EFL-2.0",
      "LPPL-1.3c",
      "MulanPSL-2.0",
      "Saxpath",
      "W3C-20150513"
    ]);
    reg("weak-copyleft", [
      "MPL-1.0",
      "MPL-1.1",
      "MPL-2.0",
      "MPL-2.0-no-copyleft-exception",
      "LGPL-2.0",
      "LGPL-2.0-only",
      "LGPL-2.0-or-later",
      "LGPL-2.1",
      "LGPL-2.1-only",
      "LGPL-2.1-or-later",
      "LGPL-3.0",
      "LGPL-3.0-only",
      "LGPL-3.0-or-later",
      "LGPLLR",
      "EPL-1.0",
      "EPL-2.0",
      "CDDL-1.0",
      "CDDL-1.1",
      "CPL-1.0",
      "APSL-2.0",
      "MS-RL",
      "OSL-3.0",
      "EUPL-1.1",
      "EUPL-1.2",
      "CC-BY-SA-4.0",
      "CC-BY-SA-3.0",
      "Artistic-1.0",
      "Artistic-1.0-Perl",
      "IPL-1.0",
      "Nokia",
      "Motosoto",
      "ErlPL-1.1",
      "LiLiQ-R-1.1",
      "CECILL-C"
    ]);
    reg("strong-copyleft", [
      "GPL-1.0",
      "GPL-1.0-only",
      "GPL-1.0-or-later",
      "GPL-2.0",
      "GPL-2.0-only",
      "GPL-2.0-or-later",
      "GPL-3.0",
      "GPL-3.0-only",
      "GPL-3.0-or-later",
      "AGPL-1.0",
      "AGPL-1.0-only",
      "AGPL-1.0-or-later",
      "AGPL-3.0",
      "AGPL-3.0-only",
      "AGPL-3.0-or-later",
      "CC-BY-NC-4.0",
      "CC-BY-NC-SA-4.0",
      "CC-BY-NC-3.0",
      "CC-BY-NC-SA-3.0",
      "CC-BY-ND-4.0",
      "NPL-1.1",
      "QPL-1.0",
      "RPL-1.5",
      "SISSL",
      "Sleepycat",
      "CECILL-2.1",
      "CECILL-B",
      "Parity-7.0.0",
      "Parity-6.0.0",
      "RPSL-1.0",
      "NGPL",
      "OGTSL"
    ]);
    reg("source-available", [
      "SSPL-1.0",
      "BUSL-1.1",
      "Elastic-2.0",
      "CC-BY-NC-ND-4.0"
    ]);
    var ALIASES = new Map(Object.entries({
      "mit license": "MIT",
      "the mit license": "MIT",
      "mit/x11": "MIT",
      "expat": "MIT",
      "apache": "Apache-2.0",
      "apache 2": "Apache-2.0",
      "apache 2.0": "Apache-2.0",
      "apache2": "Apache-2.0",
      "apache-2": "Apache-2.0",
      "apache license 2.0": "Apache-2.0",
      "apache license, version 2.0": "Apache-2.0",
      "apache software license": "Apache-2.0",
      "apache-2.0 license": "Apache-2.0",
      "asl 2.0": "Apache-2.0",
      "bsd": "BSD-3-Clause",
      "bsd license": "BSD-3-Clause",
      "new bsd": "BSD-3-Clause",
      "bsd 3-clause": "BSD-3-Clause",
      "3-clause bsd": "BSD-3-Clause",
      "bsd-3": "BSD-3-Clause",
      "simplified bsd": "BSD-2-Clause",
      "bsd 2-clause": "BSD-2-Clause",
      "2-clause bsd": "BSD-2-Clause",
      "freebsd": "BSD-2-Clause",
      "isc license": "ISC",
      "isc license (iscl)": "ISC",
      "gpl": "GPL-3.0",
      "gplv2": "GPL-2.0",
      "gplv3": "GPL-3.0",
      "gpl v2": "GPL-2.0",
      "gpl v3": "GPL-3.0",
      "gpl-2": "GPL-2.0",
      "gpl-3": "GPL-3.0",
      "gnu gpl v3": "GPL-3.0",
      "gnu general public license v3 (gplv3)": "GPL-3.0",
      "gnu general public license v2 (gplv2)": "GPL-2.0",
      "gplv2+": "GPL-2.0-or-later",
      "gplv3+": "GPL-3.0-or-later",
      "gpl-2.0+": "GPL-2.0-or-later",
      "gpl-3.0+": "GPL-3.0-or-later",
      "lgpl": "LGPL-3.0",
      "lgplv2": "LGPL-2.1",
      "lgplv3": "LGPL-3.0",
      "lgpl v3": "LGPL-3.0",
      "lgpl-3": "LGPL-3.0",
      "gnu lesser general public license v3 (lgplv3)": "LGPL-3.0",
      "lgpl-2.1+": "LGPL-2.1-or-later",
      "lgpl-3.0+": "LGPL-3.0-or-later",
      "lgplv3+": "LGPL-3.0-or-later",
      "agpl": "AGPL-3.0",
      "agplv3": "AGPL-3.0",
      "agpl-3": "AGPL-3.0",
      "agpl-3.0+": "AGPL-3.0-or-later",
      "mpl": "MPL-2.0",
      "mpl 2.0": "MPL-2.0",
      "mplv2": "MPL-2.0",
      "mozilla public license 2.0 (mpl 2.0)": "MPL-2.0",
      "psf": "PSF-2.0",
      "python software foundation license": "PSF-2.0",
      "psfl": "PSF-2.0",
      "zlib/libpng": "Zlib",
      "public domain": "CC0-1.0",
      "cc0": "CC0-1.0",
      "unlicensed": "UNLICENSED",
      "bsl-1.1": "BUSL-1.1",
      "bsl 1.1": "BUSL-1.1",
      "business source license 1.1": "BUSL-1.1",
      "busl": "BUSL-1.1",
      "elastic license 2.0": "Elastic-2.0",
      "elastic-license-2.0": "Elastic-2.0",
      "elv2": "Elastic-2.0",
      "sspl": "SSPL-1.0",
      "server side public license": "SSPL-1.0",
      "boost": "BSL-1.0",
      "boost software license 1.0": "BSL-1.0",
      "boost software license 1.0 (bsl-1.0)": "BSL-1.0",
      "artistic license 2.0": "Artistic-2.0",
      "eclipse public license 2.0": "EPL-2.0"
    }));
    var UNKNOWN_TOKENS = /* @__PURE__ */ new Set(["", "unknown", "none", "noassertion", "no-assertion", "unspecified", "other", "custom", "see license", "see license in license", "todo", "tbd", "n/a"]);
    var LINKING_EXCEPTIONS = /* @__PURE__ */ new Set([
      "classpath-exception-2.0",
      "gcc-exception-3.1",
      "gcc-exception-2.0",
      "llvm-exception",
      "bison-exception-2.2",
      "autoconf-exception-3.0",
      "autoconf-exception-2.0",
      "libtool-exception",
      "ocaml-lgpl-linking-exception",
      "qt-lgpl-exception-1.1",
      "wxwindows-exception-3.1",
      "openvpn-openssl-exception",
      "fltk-exception",
      "gnu-javamail-exception",
      "u-boot-exception-2.0",
      "freertos-exception-2.0",
      "swift-exception",
      "digirule-foss-exception",
      "bootloader-exception",
      "linux-syscall-note",
      "gpl-3.0-linking-exception",
      "gpl-3.0-linking-source-exception",
      "gpl-cc-1.0",
      "qt-gpl-exception-1.0",
      "universal-foss-exception-1.0"
    ]);
    function canonicalId(raw) {
      const s = String(raw || "").trim();
      const lower = s.toLowerCase();
      if (CANON.has(lower)) return CANON.get(lower).id;
      if (ALIASES.has(lower)) return ALIASES.get(lower);
      return s;
    }
    function tierOfId(id) {
      const s = String(id || "").trim();
      const lower = s.toLowerCase().replace(/\+$/, "");
      if (UNKNOWN_TOKENS.has(lower)) return "unknown";
      if (lower === "unlicensed" || lower === "proprietary" || lower === "commercial" || lower === "all rights reserved") return "source-available";
      if (CANON.has(lower)) return CANON.get(lower).tier;
      if (ALIASES.has(lower)) {
        const a = ALIASES.get(lower);
        if (a === "UNLICENSED") return "source-available";
        return CANON.has(a.toLowerCase()) ? CANON.get(a.toLowerCase()).tier : "unknown";
      }
      if (/^licenseref-/i.test(s) || /^documentref-/i.test(s)) {
        if (/proprietary|commercial/i.test(s)) return "source-available";
        return "unknown";
      }
      if (/^agpl-/.test(lower) || /^gpl-/.test(lower)) return "strong-copyleft";
      if (/^lgpl-/.test(lower)) return "weak-copyleft";
      if (/^bsd-/.test(lower) || /^mit-/.test(lower)) return "permissive";
      return "unknown";
    }
    var ParseError = class extends Error {
    };
    function tokenize(input) {
      const tokens = [];
      const re = /\s*(\(|\)|[^\s()]+)/g;
      let m;
      while (m = re.exec(input)) tokens.push(m[1]);
      return tokens;
    }
    function preprocess(expr) {
      let s = String(expr ?? "").trim();
      s = s.replace(/^["']|["']$/g, "").trim();
      const whole = s.toLowerCase();
      if (ALIASES.has(whole) && !/[()]/.test(s)) return ALIASES.get(whole) === "UNLICENSED" ? "UNLICENSED" : ALIASES.get(whole);
      if (!/^https?:/i.test(s)) s = s.replace(/\s*\/\s*/g, " OR ");
      s = s.replace(/\s*,\s*/g, " OR ");
      s = s.replace(/\b([A-Za-z0-9.\-]+)\+(?=\s|$|\))/g, (all, id) => {
        if (/-(only|or-later)$/i.test(id)) return id;
        return id + "-or-later";
      });
      return s;
    }
    function parseExpression(expr) {
      const src = preprocess(expr);
      if (UNKNOWN_TOKENS.has(src.toLowerCase())) return { type: "license", id: "UNKNOWN", tier: "unknown" };
      const tokens = tokenize(src);
      let pos = 0;
      const peek = () => tokens[pos];
      const next = () => tokens[pos++];
      function parsePrimary() {
        const t = next();
        if (t === void 0) throw new ParseError("unexpected end of license expression");
        if (t === "(") {
          const e = parseOr();
          if (next() !== ")") throw new ParseError("missing closing parenthesis");
          return e;
        }
        if (t === ")" || /^(and|or|with)$/i.test(t)) throw new ParseError("unexpected token " + t);
        let id = t;
        let plus = false;
        if (id.endsWith("+") && id.length > 1) {
          plus = true;
          id = id.slice(0, -1);
        }
        const node = { type: "license", id: canonicalId(id), orLater: plus };
        if (plus && !/-(only|or-later)$/i.test(node.id)) node.id = node.id + "-or-later";
        if (peek() && /^with$/i.test(peek())) {
          next();
          const ex = next();
          if (!ex || /^(\(|\)|and|or|with)$/i.test(ex)) throw new ParseError("missing exception after WITH");
          node.exception = ex;
        }
        node.tier = tierOfId(node.id);
        if (node.exception && node.tier === "strong-copyleft" && LINKING_EXCEPTIONS.has(node.exception.toLowerCase())) {
          node.tier = "weak-copyleft";
        }
        return node;
      }
      function parseAnd() {
        let left = parsePrimary();
        while (peek() && /^and$/i.test(peek())) {
          next();
          const right = parsePrimary();
          left = left.type === "and" ? { type: "and", children: [...left.children, right] } : { type: "and", children: [left, right] };
        }
        return left;
      }
      function parseOr() {
        let left = parseAnd();
        while (peek() && /^or$/i.test(peek())) {
          next();
          const right = parseAnd();
          left = left.type === "or" ? { type: "or", children: [...left.children, right] } : { type: "or", children: [left, right] };
        }
        return left;
      }
      const ast = parseOr();
      if (pos !== tokens.length) throw new ParseError("unexpected token " + tokens[pos]);
      return ast;
    }
    function tierOfNode(node) {
      if (node.type === "license") return node.tier;
      const tiers = node.children.map(tierOfNode);
      if (node.type === "or") {
        return tiers.reduce((a, b) => RANK[b] < RANK[a] ? b : a);
      }
      return tiers.reduce((a, b) => RANK[b] > RANK[a] ? b : a);
    }
    function idsOfNode(node, out = []) {
      if (node.type === "license") out.push(node.id);
      else for (const c of node.children) idsOfNode(c, out);
      return out;
    }
    function stringify(node) {
      if (node.type === "license") return node.id + (node.exception ? " WITH " + node.exception : "");
      const parts = node.children.map((c) => {
        const s = stringify(c);
        return c.type !== "license" && c.type !== node.type ? "(" + s + ")" : s;
      });
      return parts.join(node.type === "and" ? " AND " : " OR ");
    }
    function classify(expr) {
      const raw = expr === void 0 || expr === null ? "" : String(expr).trim();
      if (!raw) return { expression: "UNKNOWN", tier: "unknown", ids: ["UNKNOWN"], valid: true, spdx: false };
      let ast;
      try {
        ast = parseExpression(raw);
      } catch (e) {
        return { expression: raw, tier: "unknown", ids: [], valid: false, spdx: false, error: e.message };
      }
      const ids = idsOfNode(ast);
      const spdx = ids.every((id) => CANON.has(id.toLowerCase()) || /^licenseref-/i.test(id));
      return { expression: stringify(ast), tier: tierOfNode(ast), ids, valid: true, spdx, ast };
    }
    function normKey(id) {
      return canonicalId(String(id || "").trim()).toLowerCase().replace(/-or-later$/, "").replace(/-only$/, "");
    }
    function parseLicenseList(value) {
      const set = /* @__PURE__ */ new Set();
      for (const part of String(value || "").split(/[,\n;]+/)) {
        const p = part.trim();
        if (p) set.add(normKey(p));
      }
      return set;
    }
    function matchesList(id, set) {
      if (!set || set.size === 0) return false;
      const k = normKey(id);
      if (set.has(k)) return true;
      return false;
    }
    function satisfiable(node, pred) {
      if (node.type === "license") return pred(node.id);
      if (node.type === "or") return node.children.some((c) => satisfiable(c, pred));
      return node.children.every((c) => satisfiable(c, pred));
    }
    function isDenied(node, deny) {
      if (!deny || deny.size === 0) return false;
      if (node.type === "license") return matchesList(node.id, deny);
      if (node.type === "or") return node.children.every((c) => isDenied(c, deny));
      return node.children.some((c) => isDenied(c, deny));
    }
    module2.exports = {
      TIERS,
      RANK,
      classify,
      parseExpression,
      tierOfId,
      canonicalId,
      parseLicenseList,
      satisfiable,
      isDenied,
      matchesList,
      normKey,
      stringify
    };
  }
});

// src/policy.js
var require_policy = __commonJS({
  "src/policy.js"(exports2, module2) {
    "use strict";
    var { classify, parseLicenseList, satisfiable, isDenied } = require_licenses();
    function parseBoolean(value, fallback) {
      if (value === void 0 || value === null || String(value).trim() === "") return fallback;
      const v = String(value).trim().toLowerCase();
      if (["true", "1", "yes", "on"].includes(v)) return true;
      if (["false", "0", "no", "off"].includes(v)) return false;
      throw new Error("Invalid boolean value: " + value);
    }
    function getInput(env, name) {
      const upper = name.toUpperCase();
      const candidates = ["INPUT_" + upper, "INPUT_" + upper.replace(/-/g, "_"), "INPUT_" + upper.replace(/ /g, "_")];
      for (const c of candidates) if (env[c] !== void 0) return String(env[c]).trim();
      return void 0;
    }
    function readConfig2(env = process.env) {
      const val = (n, d) => {
        const v = getInput(env, n);
        return v === void 0 || v === "" ? d : v;
      };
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
        includeDev: parseBoolean(getInput(env, "include-dev"), true)
      };
    }
    function evaluate2(packages, cfg) {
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
          allowedByList = ast ? satisfiable(ast, (id) => cfg.allow.has(require_licenses().normKey(id))) : false;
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
    module2.exports = { readConfig: readConfig2, evaluate: evaluate2, parseBoolean, getInput };
  }
});

// src/cyclonedx.js
var require_cyclonedx = __commonJS({
  "src/cyclonedx.js"(exports2, module2) {
    "use strict";
    var crypto = require("node:crypto");
    var { classify } = require_licenses();
    var TOOL_NAME2 = "SBOM & SPDX License Compliance Guard";
    function uuidV4() {
      if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
      const b = crypto.randomBytes(16);
      b[6] = b[6] & 15 | 64;
      b[8] = b[8] & 63 | 128;
      const h = b.toString("hex");
      return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
    }
    function licensesFor(pkg) {
      const declared = (pkg.license || "").trim();
      if (!declared) return void 0;
      const c = classify(declared);
      if (!c.valid || c.expression === "UNKNOWN") return [{ license: { name: declared } }];
      if (c.ast && c.ast.type === "license" && !c.ast.exception && c.spdx && !/^licenseref-/i.test(c.ast.id)) {
        return [{ license: { id: c.ast.id } }];
      }
      if (c.spdx || c.ast && c.ast.type !== "license") return [{ expression: c.expression }];
      return [{ license: { name: declared } }];
    }
    function buildCycloneDx2({ packages, roots = [], version = "1.0.0", timestamp, serialNumber }) {
      const root = roots[0];
      const components = packages.map((p) => {
        const comp = {
          type: "library",
          "bom-ref": p.purl,
          name: p.name,
          version: p.version || "",
          purl: p.purl,
          scope: p.optional ? "optional" : "required"
        };
        const lic = licensesFor(p);
        if (lic) comp.licenses = lic;
        const props = [
          { name: "sbom-license-guard:ecosystem", value: p.ecosystem },
          { name: "sbom-license-guard:license-tier", value: p.tier || classify(p.license).tier },
          { name: "sbom-license-guard:source", value: (p.sources || [p.source]).join(", ") }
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
          timestamp: timestamp || (/* @__PURE__ */ new Date()).toISOString(),
          tools: {
            components: [{
              type: "application",
              name: TOOL_NAME2,
              version,
              publisher: "matkang",
              externalReferences: [{ type: "website", url: "https://github.com/matkang/sbom-license-guard-action" }]
            }]
          }
        },
        components
      };
      if (root) {
        bom.metadata.component = {
          type: "application",
          "bom-ref": "root-component",
          name: root.name || "application",
          ...root.version ? { version: String(root.version) } : {}
        };
        const lic = licensesFor(root);
        if (lic) bom.metadata.component.licenses = lic;
      }
      bom.dependencies = [{
        ref: root ? "root-component" : "sbom-license-guard",
        dependsOn: components.map((c) => c["bom-ref"])
      }];
      return bom;
    }
    function validateCycloneDx2(bom) {
      const errors = [];
      if (!bom || typeof bom !== "object") return ["not an object"];
      if (bom.bomFormat !== "CycloneDX") errors.push("bomFormat must be CycloneDX");
      if (bom.specVersion !== "1.5") errors.push("specVersion must be 1.5");
      if (bom.serialNumber && !/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bom.serialNumber)) errors.push("serialNumber must be a urn:uuid");
      if (!Number.isInteger(bom.version) || bom.version < 1) errors.push("version must be a positive integer");
      if (!bom.metadata || typeof bom.metadata !== "object") errors.push("metadata missing");
      else if (bom.metadata.timestamp && Number.isNaN(Date.parse(bom.metadata.timestamp))) errors.push("metadata.timestamp invalid");
      if (!Array.isArray(bom.components)) errors.push("components must be an array");
      const refs = /* @__PURE__ */ new Set();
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
    module2.exports = { buildCycloneDx: buildCycloneDx2, validateCycloneDx: validateCycloneDx2, licensesFor, TOOL_NAME: TOOL_NAME2 };
  }
});

// src/sarif.js
var require_sarif = __commonJS({
  "src/sarif.js"(exports2, module2) {
    "use strict";
    var path2 = require("node:path");
    var { TOOL_NAME: TOOL_NAME2 } = require_cyclonedx();
    var RULES = [
      { id: "SLG001", name: "StrongCopyleftLicense", title: "Dependency uses a strong copyleft license (GPL/AGPL family)", tier: "strong-copyleft" },
      { id: "SLG002", name: "SourceAvailableLicense", title: "Dependency uses a source-available or proprietary license (SSPL, BUSL, Elastic, UNLICENSED)", tier: "source-available" },
      { id: "SLG003", name: "UnknownLicense", title: "Dependency license is missing, unknown or not a recognised SPDX expression", tier: "unknown" },
      { id: "SLG004", name: "WeakCopyleftLicense", title: "Dependency uses a weak copyleft license (MPL/LGPL/EPL family)", tier: "weak-copyleft" },
      { id: "SLG005", name: "DeniedLicense", title: "Dependency license is on the deny-licenses list", tier: null },
      { id: "SLG006", name: "LicenseNotAllowed", title: "Dependency license is not on the allow-licenses list", tier: null }
    ];
    function uriFor(file, cwd) {
      if (!file) return ".";
      const rel = path2.relative(cwd, path2.resolve(cwd, file));
      return (rel && !rel.startsWith("..") ? rel : file).split(path2.sep).join("/");
    }
    function ruleFor(pkg) {
      if (pkg.reasons.includes("denied")) return "SLG005";
      if (pkg.reasons.includes("not-allowed")) return "SLG006";
      const r = RULES.find((x) => x.tier === pkg.tier);
      return r ? r.id : null;
    }
    function buildSarif2({ packages, cwd = process.cwd(), version = "1.0.0" }) {
      const rules = RULES.map((r) => ({
        id: r.id,
        name: r.name,
        shortDescription: { text: r.title },
        fullDescription: { text: r.title + "." },
        defaultConfiguration: { level: r.id === "SLG004" ? "note" : r.id === "SLG003" ? "warning" : "error" },
        helpUri: "https://github.com/matkang/sbom-license-guard-action#license-risk-tiers",
        properties: { tags: ["license-compliance", "sbom", "supply-chain"], ...r.tier ? { tier: r.tier } : {} }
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
          message: { text: verdict + ": " + p.ecosystem + " package " + p.name + (p.version ? "@" + p.version : "") + ' declares license "' + lic + '" (' + p.tier + ")" + (p.reasons.length ? " [" + p.reasons.join(", ") + "]" : "") + "." },
          locations: [{
            physicalLocation: {
              artifactLocation: { uri: uriFor(p.source, cwd), uriBaseId: "%SRCROOT%" },
              region: { startLine: 1 }
            },
            logicalLocations: [{ fullyQualifiedName: p.purl, name: p.name, kind: "package" }]
          }],
          partialFingerprints: { "sbomLicenseGuard/v1": p.purl + "|" + lic },
          properties: { ecosystem: p.ecosystem, license: lic, tier: p.tier, purl: p.purl, violation: !!p.violation }
        });
      }
      return {
        $schema: "https://json.schemastore.org/sarif-2.1.0.json",
        version: "2.1.0",
        runs: [{
          tool: {
            driver: {
              name: TOOL_NAME2,
              informationUri: "https://github.com/matkang/sbom-license-guard-action",
              semanticVersion: version,
              version,
              rules
            }
          },
          columnKind: "utf16CodeUnits",
          results
        }]
      };
    }
    function validateSarif2(sarif) {
      const errors = [];
      if (!sarif || typeof sarif !== "object") return ["not an object"];
      if (sarif.version !== "2.1.0") errors.push("version must be 2.1.0");
      if (!Array.isArray(sarif.runs) || sarif.runs.length === 0) errors.push("runs must be a non-empty array");
      for (const run2 of sarif.runs || []) {
        const driver = run2.tool && run2.tool.driver;
        if (!driver || typeof driver.name !== "string" || !driver.name) errors.push("tool.driver.name missing");
        const ids = new Set((driver && driver.rules || []).map((r) => r.id));
        if (!Array.isArray(run2.results)) errors.push("results must be an array");
        for (const res of run2.results || []) {
          if (!ids.has(res.ruleId)) errors.push("result ruleId " + res.ruleId + " not declared");
          if (!["none", "note", "warning", "error"].includes(res.level)) errors.push("bad level " + res.level);
          if (!res.message || typeof res.message.text !== "string") errors.push("message.text missing");
          const loc = res.locations && res.locations[0];
          if (!loc || !loc.physicalLocation || !loc.physicalLocation.artifactLocation || typeof loc.physicalLocation.artifactLocation.uri !== "string") errors.push("location missing");
        }
      }
      return errors;
    }
    module2.exports = { buildSarif: buildSarif2, validateSarif: validateSarif2, RULES };
  }
});

// src/main.js
var fs = require("node:fs");
var path = require("node:path");
var { scan } = require_scanner();
var { readConfig, evaluate } = require_policy();
var { buildCycloneDx, validateCycloneDx, TOOL_NAME } = require_cyclonedx();
var { buildSarif, validateSarif } = require_sarif();
var VERSION = "1.0.0";
var OUTPUTS = ["passed", "package-count", "violation-count", "strong-copyleft-count", "source-available-count", "unknown-license-count", "weak-copyleft-count", "permissive-count", "sbom-file", "sarif-file"];
var escData = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
var escProp = (s) => escData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
function annotate(kind, message, props = {}) {
  const p = Object.entries(props).filter(([, v]) => v !== void 0 && v !== null && v !== "").map(([k, v]) => k + "=" + escProp(v)).join(",");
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
function appendSummary(md2, env = process.env) {
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, md2 + "\n");
}
function md(s) {
  return String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
var code = (s) => "`" + String(s ?? "").replace(/`/g, "'") + "`";
var TIER_BADGE = {
  permissive: "\u{1F7E2} permissive",
  "weak-copyleft": "\u{1F7E1} weak-copyleft",
  "strong-copyleft": "\u{1F534} strong-copyleft",
  "source-available": "\u{1F7E0} source-available",
  unknown: "\u26AA unknown"
};
function buildSummary({ cfg, scanResult, result, target }) {
  const L = [];
  const { counts, violations, packages, passed } = result;
  L.push("# " + TOOL_NAME);
  L.push("");
  L.push("**" + (passed ? "\u2705 Passed" : "\u274C Failed") + "** \xB7 " + packages.length + " package(s) scanned \xB7 " + violations.length + " policy violation(s)");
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
  const byLic = /* @__PURE__ */ new Map();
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
  if (!violations.length) L.push("No policy violations. \u{1F389}");
  else {
    L.push("| Package | Ecosystem | License | Risk tier | Reason | Manifest |");
    L.push("|---|---|---|---|---|---|");
    for (const p of violations.slice(0, 50)) {
      L.push("| " + code(p.name + (p.version ? "@" + p.version : "")) + " | " + md(p.ecosystem) + " | " + code(p.license || "none") + " | " + TIER_BADGE[p.tier] + " | " + md(p.reasons.join(", ")) + " | " + code(p.source) + " |");
    }
    if (violations.length > 50) L.push("\n_\u2026and " + (violations.length - 50) + " more violation(s). See the SARIF report._");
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
    if (risky.length > 30) L.push("\n_\u2026and " + (risky.length - 30) + " more._");
    L.push("");
  }
  L.push("## Policy");
  L.push("");
  L.push("| Setting | Value |");
  L.push("|---|---|");
  L.push("| fail-on-strong-copyleft | " + cfg.failOnStrongCopyleft + " |");
  L.push("| fail-on-source-available | " + cfg.failOnSourceAvailable + " |");
  L.push("| fail-on-unknown | " + cfg.failOnUnknown + " |");
  L.push("| allow-licenses | " + (cfg.allowRaw ? code(cfg.allowRaw) : "\u2014") + " |");
  L.push("| deny-licenses | " + (cfg.denyRaw ? code(cfg.denyRaw) : "\u2014") + " |");
  L.push("");
  if (scanResult.notes.length) {
    L.push("## Notes");
    L.push("");
    for (const n of scanResult.notes) L.push("- " + md(n));
    L.push("");
  }
  L.push("---");
  L.push("");
  L.push("<sub>" + TOOL_NAME + " \xB7 Developer compliance kits: [Gumroad store](https://vortex4844.gumroad.com) \xB7 Supply-chain checks: [Install Guard Action](https://github.com/matkang/install-guard)</sub>");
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
    annotate(p.violation ? "error" : "warning", (p.violation ? "Policy violation: " : "") + p.ecosystem + " " + p.name + (p.version ? "@" + p.version : "") + ' license "' + (p.license || "none") + '" (' + p.tier + ")" + (p.reasons.length ? " [" + p.reasons.join(", ") + "]" : ""), { file: p.source, title: "SBOM License Guard: " + p.tier });
    emitted++;
  }
  if (!result.passed) {
    annotate("error", "SBOM License Guard failed: " + result.violations.length + " license policy violation(s).");
    return 1;
  }
  process.stdout.write("\u2705 SBOM License Guard passed: " + result.packages.length + " package(s), 0 policy violations.\n");
  return 0;
}
module.exports = { run, buildSummary, VERSION, OUTPUTS };
var isEntry = typeof require !== "undefined" && typeof module !== "undefined" && require.main === module;
if (isEntry || process.env.SBOM_LICENSE_GUARD_RUN === "1") {
  run().then(
    (code2) => {
      process.exitCode = code2;
    },
    (err) => {
      annotate("error", "Unexpected error: " + (err && err.stack ? err.stack : err));
      process.exitCode = 1;
    }
  );
}
