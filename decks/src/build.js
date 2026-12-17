"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { buildDeck } = require("./lib.js");

const root = path.resolve(__dirname, "..");
const deckNames = ["explainer", "roadmap", "sample"];

function runQualityChecks(file) {
  const roots = [
    process.env.PPTX_SKILL_DIR,
    root,
    path.resolve(root, ".."),
  ].filter(Boolean);
  const skill = roots.find(dir =>
    fs.existsSync(path.join(dir, "scripts", "office", "validate.py")) &&
    fs.existsSync(path.join(dir, "scripts", "slide_text.py")));

  if (!skill) {
    console.warn("File and content QA skipped. Set PPTX_SKILL_DIR to the directory containing the skill scripts.");
    return;
  }

  const python = process.env.PYTHON || "python";
  for (const script of ["office/validate.py", "slide_text.py"]) {
    const result = spawnSync(python, [path.join(skill, "scripts", script), file], {
      encoding: "utf8",
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${script} failed for ${file}`);
  }
}

async function main() {
  const target = process.argv[2] || "sample";
  if (process.argv.length > 3 || ![...deckNames, "all"].includes(target)) {
    throw new Error("Usage: node src/build.js [explainer|roadmap|sample|all]");
  }
  const names = target === "all" ? deckNames : [target];
  let built = 0;
  let failed = 0;

  for (const name of names) {
    const seedPath = path.join(__dirname, "seeds", `${name}.js`);
    if (!fs.existsSync(seedPath) && target === "all") {
      console.warn(`Skipping ${name}. No seed at ${seedPath}`);
      continue;
    }
    try {
      if (!fs.existsSync(seedPath)) throw new Error(`Missing seed ${seedPath}`);
      const seed = require(seedPath);
      const result = await buildDeck(seed, path.join(root, `${name}.pptx`));
      console.log(`${name}: ${result.slideCount} slides, ${result.warnings.length} warnings`);
      console.log(result.file);
      runQualityChecks(result.file);
      built++;
    } catch (error) {
      failed++;
      console.error(`${name}: ${error.message}`);
    }
  }

  if (!built && !failed) throw new Error("No deck seeds were found");
  if (failed) process.exitCode = 1;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
