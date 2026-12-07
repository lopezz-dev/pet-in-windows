// Usage: npm run set-version -- 0.2.0
// Writes the version everywhere it lives, so the updater compares the right
// numbers: package.json, package-lock.json, Cargo.toml, Cargo.lock and
// tauri.conf.json.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const v = process.argv[2];
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v ?? "")) {
  console.error("Uso: npm run set-version -- 0.2.0");
  process.exit(1);
}
const root = resolve(import.meta.dirname, "..");
const file = (p) => resolve(root, p);
const json = (p, edit) => {
  const data = JSON.parse(readFileSync(file(p), "utf8"));
  edit(data);
  writeFileSync(file(p), JSON.stringify(data, null, 2) + "\n");
};
const text = (p, re, to) => {
  const before = readFileSync(file(p), "utf8");
  // Found, not "changed": running it twice with the same version is fine.
  if (!re.test(before)) throw new Error(`No encuentro la versión en ${p}`);
  writeFileSync(file(p), before.replace(re, to));
};

json("package.json", (d) => (d.version = v));
json("package-lock.json", (d) => {
  d.version = v;
  if (d.packages?.[""]) d.packages[""].version = v;
});
json("src-tauri/tauri.conf.json", (d) => (d.version = v));
// Only the [package] version (the first one in the file).
text("src-tauri/Cargo.toml", /^version = "[^"]*"/m, `version = "${v}"`);
// \r?\n: with core.autocrlf the checkout on Windows has CRLF line endings.
text("src-tauri/Cargo.lock", /(name = "pet-in-windows"\r?\nversion = )"[^"]*"/, `$1"${v}"`);

console.log(`Versión ${v} escrita. Ahora:\n  git commit -am "chore: v${v}" && git tag v${v} && git push origin HEAD v${v}`);
