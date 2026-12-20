"use strict";

// Deterministic, read-only provenance inventory for the production dependency
// closure and selected vendored source. This is metadata only; it does not
// enable integrations or assert that a declared upstream checkout is present.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const defaultRoot = path.resolve(__dirname, "..");
const outputPath = path.join(defaultRoot, "src", "component-manifest.json");
const ordinal = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function normalizedText(bytes) {
  return bytes.toString("utf8").replace(/\r\n?/g, "\n");
}

function sha256Text(bytes) {
  return crypto.createHash("sha256").update(normalizedText(bytes), "utf8").digest("hex");
}

function fileHash(repoRoot, relativePath) {
  return sha256Text(fs.readFileSync(path.join(repoRoot, relativePath)));
}

function productionPackages(lock) {
  return Object.entries(lock.packages)
    .filter(([location, entry]) => location === "" || entry.dev !== true)
    .sort(([a], [b]) => ordinal(a, b))
    .map(([location, entry]) => {
      const packageName = location === ""
        ? lock.name
        : location.split("/node_modules/").at(-1).replace(/^node_modules\//, "");
      return {
      location: location || ".",
      name: entry.name || packageName,
      version: entry.version,
      integrity: entry.integrity || null,
      license: entry.license,
      optional: entry.optional === true,
      bundled: entry.bundled === true,
      os: entry.os || null,
      cpu: entry.cpu || null,
      libc: entry.libc || null,
      };
    });
}

function directDependencies(lock, pkg) {
  return Object.entries(pkg.dependencies || {})
    .sort(([a], [b]) => ordinal(a, b))
    .map(([name, requested]) => {
      const location = `node_modules/${name}`;
      const entry = lock.packages[location];
      if (!entry) throw new Error(`Missing lock entry for direct dependency ${name}`);
      return { name, requested, version: entry.version, integrity: entry.integrity, license: entry.license };
    });
}

function vendoredTree(repoRoot, relativeRoot) {
  const base = path.join(repoRoot, relativeRoot);
  const files = [];
  function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => ordinal(a.name, b.name))) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Unsupported symbolic link in vendored tree: ${path.relative(repoRoot, full)}`);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const relative = path.relative(repoRoot, full).replaceAll(path.sep, "/");
        files.push({ path: relative, sha256Utf8Lf: fileHash(repoRoot, relative) });
      } else throw new Error(`Unsupported directory entry in vendored tree: ${path.relative(repoRoot, full)}`);
    }
  }
  walk(base);
  return files;
}

function declaredUpstreamRefs(notices) {
  return [...notices.matchAll(/^https?:\/\/github\.com\/[^\s]+/gmi)]
    .map((match) => match[0].replace(/[),.;]+$/, ""))
    .filter((url) => /\/tree\/|\/blob\/|\/releases\/tag\//.test(url))
    .sort(ordinal)
    .map((url) => {
      const ref = url.match(/\/tree\/([^/]+)|\/blob\/([^/]+)|\/releases\/tag\/([^/]+)/)?.slice(1).find(Boolean) || null;
      return { url, ref, status: "declared-not-source-verified", source: "THIRD-PARTY-NOTICES.txt" };
    });
}

function dependencyInventory(lock, pkg) {
  if (lock.name !== pkg.name || lock.version !== pkg.version) throw new Error("package.json and package-lock.json root identity mismatch");
  const packages = productionPackages(lock);
  return {
    productionPackageCount: packages.length,
    productionPackages: packages,
    directDependencies: directDependencies(lock, pkg),
  };
}

function generate(repoRoot = defaultRoot) {
  const lock = JSON.parse(fs.readFileSync(path.join(repoRoot, "package-lock.json"), "utf8"));
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const dependencies = dependencyInventory(lock, pkg);
  const notices = fs.readFileSync(path.join(repoRoot, "THIRD-PARTY-NOTICES.txt"), "utf8");
  const catalog = JSON.parse(fs.readFileSync(path.join(repoRoot, "src", "upstream-integrations.json"), "utf8"));
  const manifest = {
    schema: "agoragentic.desktop.component-manifest.v1",
    generatedFrom: { packageLock: "package-lock.json", lockfileVersion: lock.lockfileVersion, package: "package.json" },
    normalization: "UTF-8 text with CRLF/CR converted to LF before hashing; paths sorted with ordinal code-unit comparison.",
    ...dependencies,
    vendored: [
      { root: "src/official-memory", upstream: "declared in THIRD-PARTY-NOTICES.txt", files: vendoredTree(repoRoot, "src/official-memory") },
      { root: "src/risk-fork", upstream: "declared in THIRD-PARTY-NOTICES.txt", files: vendoredTree(repoRoot, "src/risk-fork") },
    ],
    integrationCatalog: {
      path: "src/upstream-integrations.json",
      repository: catalog.repository,
      commit: catalog.commit,
      version: catalog.version,
      sha256Utf8Lf: fileHash(repoRoot, "src/upstream-integrations.json"),
      authority: "discovery metadata only; not executable authority",
    },
    declaredUpstreamRefs: declaredUpstreamRefs(notices),
  };
  return JSON.stringify(manifest, null, 2) + "\n";
}

function verify(repoRoot = defaultRoot) {
  const manifestPath = path.join(repoRoot, "src", "component-manifest.json");
  if (!fs.existsSync(manifestPath)) throw new Error("Component manifest is missing");
  const current = normalizedText(fs.readFileSync(manifestPath));
  const expected = generate(repoRoot);
  if (current !== expected) throw new Error("Component manifest drift detected");
  return true;
}

if (require.main === module) {
  if (process.argv.includes("--check")) {
    try { verify(defaultRoot); }
    catch (error) { process.stderr.write(`${error.message}; run node scripts/generate-component-manifest.cjs\n`); process.exitCode = 1; }
  } else {
    const generated = generate(defaultRoot);
    fs.writeFileSync(outputPath, generated, "utf8");
  }
}

module.exports = { dependencyInventory, generate, normalizedText, sha256Text, verify };
