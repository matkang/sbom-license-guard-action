"use strict";
/**
 * SPDX license expression parser and risk classifier.
 * Zero dependencies. Implements the SPDX expression grammar:
 *   expression := term ((AND | OR) term)*
 *   term       := "(" expression ")" | license [ "+" ] [ WITH exception ]
 * AND binds tighter than OR (per the SPDX specification).
 */

const TIERS = ["permissive", "weak-copyleft", "unknown", "source-available", "strong-copyleft"];
// Restrictiveness rank used to combine compound expressions.
const RANK = { permissive: 0, "weak-copyleft": 1, unknown: 2, "source-available": 3, "strong-copyleft": 4 };

// Canonical SPDX identifiers (SPDX License List) keyed by lowercase id.
const CANON = new Map();
function reg(tier, ids) {
  for (const id of ids) CANON.set(id.toLowerCase(), { id, tier });
}

reg("permissive", [
  "MIT", "MIT-0", "MIT-CMU", "MIT-Modern-Variant", "MIT-open-group", "Apache-2.0", "Apache-1.1", "Apache-1.0",
  "BSD-1-Clause", "BSD-2-Clause", "BSD-3-Clause", "BSD-2-Clause-Patent", "BSD-3-Clause-Clear", "BSD-3-Clause-LBNL",
  "BSD-4-Clause", "BSD-4-Clause-UC", "0BSD", "ISC", "Unlicense", "CC0-1.0", "Zlib", "libpng-2.0", "BSL-1.0",
  "PostgreSQL", "Python-2.0", "PSF-2.0", "BlueOak-1.0.0", "WTFPL", "X11", "NCSA", "ICU", "Unicode-DFS-2016",
  "Unicode-3.0", "AFL-3.0", "Artistic-2.0", "JSON", "MS-PL", "UPL-1.0", "NTP", "curl", "HPND", "FTL", "IJG",
  "MirOS", "Fair", "blessing", "CC-BY-3.0", "CC-BY-4.0", "OFL-1.1", "Beerware", "bzip2-1.0.6", "Libpng",
  "OpenSSL", "SSLeay", "W3C", "Xnet", "Zend-2.0", "AML", "CNRI-Python", "Intel", "OLDAP-2.8", "PHP-3.01",
  "TCL", "Vim", "Ruby", "FSFAP", "FSFUL", "FSFULLR", "Spencer-99", "SGI-B-2.0", "Info-ZIP", "libtiff",
  "Adobe-Glyph", "Bitstream-Vera", "OML", "EFL-2.0", "LPPL-1.3c", "MulanPSL-2.0", "Saxpath", "W3C-20150513",
]);

reg("weak-copyleft", [
  "MPL-1.0", "MPL-1.1", "MPL-2.0", "MPL-2.0-no-copyleft-exception",
  "LGPL-2.0", "LGPL-2.0-only", "LGPL-2.0-or-later", "LGPL-2.1", "LGPL-2.1-only", "LGPL-2.1-or-later",
  "LGPL-3.0", "LGPL-3.0-only", "LGPL-3.0-or-later", "LGPLLR",
  "EPL-1.0", "EPL-2.0", "CDDL-1.0", "CDDL-1.1", "CPL-1.0", "APSL-2.0", "MS-RL", "OSL-3.0", "EUPL-1.1", "EUPL-1.2",
  "CC-BY-SA-4.0", "CC-BY-SA-3.0", "Artistic-1.0", "Artistic-1.0-Perl", "IPL-1.0", "Nokia", "Motosoto",
  "ErlPL-1.1", "LiLiQ-R-1.1", "CECILL-C",
]);

reg("strong-copyleft", [
  "GPL-1.0", "GPL-1.0-only", "GPL-1.0-or-later", "GPL-2.0", "GPL-2.0-only", "GPL-2.0-or-later",
  "GPL-3.0", "GPL-3.0-only", "GPL-3.0-or-later",
  "AGPL-1.0", "AGPL-1.0-only", "AGPL-1.0-or-later", "AGPL-3.0", "AGPL-3.0-only", "AGPL-3.0-or-later",
  "CC-BY-NC-4.0", "CC-BY-NC-SA-4.0", "CC-BY-NC-3.0", "CC-BY-NC-SA-3.0", "CC-BY-ND-4.0",
  "NPL-1.1", "QPL-1.0", "RPL-1.5", "SISSL", "Sleepycat", "CECILL-2.1", "CECILL-B", "Parity-7.0.0",
  "Parity-6.0.0", "RPSL-1.0", "NGPL", "OGTSL",
]);

reg("source-available", [
  "SSPL-1.0", "BUSL-1.1", "Elastic-2.0", "CC-BY-NC-ND-4.0",
]);

// Common non-SPDX spellings seen in real manifests -> SPDX id (or special marker).
const ALIASES = new Map(Object.entries({
  "mit license": "MIT", "the mit license": "MIT", "mit/x11": "MIT", "expat": "MIT",
  "apache": "Apache-2.0", "apache 2": "Apache-2.0", "apache 2.0": "Apache-2.0", "apache2": "Apache-2.0",
  "apache-2": "Apache-2.0", "apache license 2.0": "Apache-2.0", "apache license, version 2.0": "Apache-2.0",
  "apache software license": "Apache-2.0", "apache-2.0 license": "Apache-2.0", "asl 2.0": "Apache-2.0",
  "bsd": "BSD-3-Clause", "bsd license": "BSD-3-Clause", "new bsd": "BSD-3-Clause", "bsd 3-clause": "BSD-3-Clause",
  "3-clause bsd": "BSD-3-Clause", "bsd-3": "BSD-3-Clause", "simplified bsd": "BSD-2-Clause",
  "bsd 2-clause": "BSD-2-Clause", "2-clause bsd": "BSD-2-Clause", "freebsd": "BSD-2-Clause",
  "isc license": "ISC", "isc license (iscl)": "ISC",
  "gpl": "GPL-3.0", "gplv2": "GPL-2.0", "gplv3": "GPL-3.0", "gpl v2": "GPL-2.0", "gpl v3": "GPL-3.0",
  "gpl-2": "GPL-2.0", "gpl-3": "GPL-3.0", "gnu gpl v3": "GPL-3.0", "gnu general public license v3 (gplv3)": "GPL-3.0",
  "gnu general public license v2 (gplv2)": "GPL-2.0", "gplv2+": "GPL-2.0-or-later", "gplv3+": "GPL-3.0-or-later",
  "gpl-2.0+": "GPL-2.0-or-later", "gpl-3.0+": "GPL-3.0-or-later",
  "lgpl": "LGPL-3.0", "lgplv2": "LGPL-2.1", "lgplv3": "LGPL-3.0", "lgpl v3": "LGPL-3.0", "lgpl-3": "LGPL-3.0",
  "gnu lesser general public license v3 (lgplv3)": "LGPL-3.0", "lgpl-2.1+": "LGPL-2.1-or-later",
  "lgpl-3.0+": "LGPL-3.0-or-later", "lgplv3+": "LGPL-3.0-or-later",
  "agpl": "AGPL-3.0", "agplv3": "AGPL-3.0", "agpl-3": "AGPL-3.0", "agpl-3.0+": "AGPL-3.0-or-later",
  "mpl": "MPL-2.0", "mpl 2.0": "MPL-2.0", "mplv2": "MPL-2.0", "mozilla public license 2.0 (mpl 2.0)": "MPL-2.0",
  "psf": "PSF-2.0", "python software foundation license": "PSF-2.0", "psfl": "PSF-2.0",
  "zlib/libpng": "Zlib", "public domain": "CC0-1.0", "cc0": "CC0-1.0", "unlicensed": "UNLICENSED",
  "bsl-1.1": "BUSL-1.1", "bsl 1.1": "BUSL-1.1", "business source license 1.1": "BUSL-1.1", "busl": "BUSL-1.1",
  "elastic license 2.0": "Elastic-2.0", "elastic-license-2.0": "Elastic-2.0", "elv2": "Elastic-2.0",
  "sspl": "SSPL-1.0", "server side public license": "SSPL-1.0",
  "boost": "BSL-1.0", "boost software license 1.0": "BSL-1.0", "boost software license 1.0 (bsl-1.0)": "BSL-1.0",
  "artistic license 2.0": "Artistic-2.0", "eclipse public license 2.0": "EPL-2.0",
}));

const UNKNOWN_TOKENS = new Set(["", "unknown", "none", "noassertion", "no-assertion", "unspecified", "other", "custom", "see license", "see license in license", "todo", "tbd", "n/a"]);

// Linking exceptions that relax GPL-family obligations to weak copyleft.
const LINKING_EXCEPTIONS = new Set([
  "classpath-exception-2.0", "gcc-exception-3.1", "gcc-exception-2.0", "llvm-exception",
  "bison-exception-2.2", "autoconf-exception-3.0", "autoconf-exception-2.0", "libtool-exception",
  "ocaml-lgpl-linking-exception", "qt-lgpl-exception-1.1", "wxwindows-exception-3.1",
  "openvpn-openssl-exception", "fltk-exception", "gnu-javamail-exception", "u-boot-exception-2.0",
  "freertos-exception-2.0", "swift-exception", "digirule-foss-exception", "bootloader-exception",
  "linux-syscall-note", "gpl-3.0-linking-exception", "gpl-3.0-linking-source-exception",
  "gpl-cc-1.0", "qt-gpl-exception-1.0", "universal-foss-exception-1.0",
]);

function canonicalId(raw) {
  const s = String(raw || "").trim();
  const lower = s.toLowerCase();
  if (CANON.has(lower)) return CANON.get(lower).id;
  if (ALIASES.has(lower)) return ALIASES.get(lower);
  return s;
}

/** Tier of a single license id (ignoring exceptions). */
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
  // Family fallbacks for uncommon but recognisable SPDX ids.
  if (/^agpl-/.test(lower) || (/^gpl-/.test(lower))) return "strong-copyleft";
  if (/^lgpl-/.test(lower)) return "weak-copyleft";
  if (/^bsd-/.test(lower) || /^mit-/.test(lower)) return "permissive";
  return "unknown";
}

class ParseError extends Error {}

function tokenize(input) {
  const tokens = [];
  const re = /\s*(\(|\)|[^\s()]+)/g;
  let m;
  while ((m = re.exec(input))) tokens.push(m[1]);
  return tokens;
}

/** Normalise whole-string aliases and legacy separators before tokenising. */
function preprocess(expr) {
  let s = String(expr ?? "").trim();
  // Strip wrapping quotes
  s = s.replace(/^["']|["']$/g, "").trim();
  const whole = s.toLowerCase();
  if (ALIASES.has(whole) && !/[()]/.test(s)) return ALIASES.get(whole) === "UNLICENSED" ? "UNLICENSED" : ALIASES.get(whole);
  // Legacy "MIT/X11" style dual licensing uses "/" as OR (but not inside URLs).
  if (!/^https?:/i.test(s)) s = s.replace(/\s*\/\s*/g, " OR ");
  // "MIT, Apache-2.0" (comma lists in old npm metadata) means a choice.
  s = s.replace(/\s*,\s*/g, " OR ");
  // Legacy "+" suffix: GPL-2.0+ -> GPL-2.0-or-later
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
    if (t === undefined) throw new ParseError("unexpected end of license expression");
    if (t === "(") {
      const e = parseOr();
      if (next() !== ")") throw new ParseError("missing closing parenthesis");
      return e;
    }
    if (t === ")" || /^(and|or|with)$/i.test(t)) throw new ParseError("unexpected token " + t);
    let id = t;
    let plus = false;
    if (id.endsWith("+") && id.length > 1) { plus = true; id = id.slice(0, -1); }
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
    // The licensee may choose the least restrictive option.
    return tiers.reduce((a, b) => (RANK[b] < RANK[a] ? b : a));
  }
  // AND: every license applies, so the most restrictive obligation wins.
  return tiers.reduce((a, b) => (RANK[b] > RANK[a] ? b : a));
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

/**
 * Classify a declared license expression.
 * Returns { expression, tier, ids, valid, spdx }.
 */
function classify(expr) {
  const raw = expr === undefined || expr === null ? "" : String(expr).trim();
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

/** Parse a comma/newline separated list of license ids into a Set of normalised keys. */
function parseLicenseList(value) {
  const set = new Set();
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
  // Allow family entries such as "GPL-3.0" to match "GPL-3.0-only".
  return false;
}

/** Evaluate whether an expression is satisfiable using only licenses accepted by pred. */
function satisfiable(node, pred) {
  if (node.type === "license") return pred(node.id);
  if (node.type === "or") return node.children.some((c) => satisfiable(c, pred));
  return node.children.every((c) => satisfiable(c, pred));
}

/** True when the expression cannot avoid a denied license. */
function isDenied(node, deny) {
  if (!deny || deny.size === 0) return false;
  if (node.type === "license") return matchesList(node.id, deny);
  if (node.type === "or") return node.children.every((c) => isDenied(c, deny));
  return node.children.some((c) => isDenied(c, deny));
}

module.exports = {
  TIERS, RANK, classify, parseExpression, tierOfId, canonicalId, parseLicenseList, satisfiable, isDenied,
  matchesList, normKey, stringify,
};
