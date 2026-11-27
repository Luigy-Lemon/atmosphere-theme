#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = __dirname;
const baseline = 'e44c056dbdd8619525fdb90a69a53bddb034130f';
const repository = 'https://github.com/luigy-lemon/atmosphere-theme';
const stagePrefix = '.dist-build-';
function git(directory, ...args) {
  return execFileSync('git', ['-C', directory, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
}
function lstatOrNull(target) {
  try { return fs.lstatSync(target); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function cleanOrphanedStages(excludePath) {
  for (const entry of fs.readdirSync(root, {withFileTypes: true})) {
    if (!entry.name.startsWith(stagePrefix)) continue;
    const target = path.join(root, entry.name);
    if (target === excludePath || entry.isSymbolicLink() || !entry.isDirectory()) continue;
    fs.rmSync(target, {recursive: true, force: true});
  }
}
async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--runtime' || !args[1]) throw Error('Usage: npm run build -- --runtime /path/to/cleanyourtv-webos');
  const runtime = fs.realpathSync(args[1]);
  try { git(runtime, 'merge-base', '--is-ancestor', baseline, 'HEAD'); }
  catch { throw Error('Runtime must descend from Clean Your TV webOS v1.7.1 (' + baseline + ')'); }
  const output = path.join(root, 'dist');
  const outputStat = lstatOrNull(output);
  if (outputStat && (!outputStat.isDirectory() || outputStat.isSymbolicLink())) {
    throw Error('dist must be a generated directory, not a file or symlink');
  }
  if (git(root, 'status', '--porcelain')) throw Error('Commit source changes before building; generated dist/ is ignored.');
  const commit = git(root, 'rev-parse', 'HEAD');
  const {readLocal} = require(path.join(runtime, 'scripts/check-theme-submissions.cjs'));
  const {compileSource} = require(path.join(runtime, 'theme-api/compile.cjs'));
  const data = require(path.join(runtime, 'launcher/theme-data.js'));
  function readSource(name, limit) {
    const bytes = readLocal(root, name, limit);
    let committed;
    try { committed = execFileSync('git', ['-C', root, 'show', commit + ':' + name], {maxBuffer: limit + 1, stdio: ['ignore', 'pipe', 'pipe']}); }
    catch { throw Error('Input must match committed source: ' + name); }
    if (!bytes.equals(committed)) throw Error('Input must match committed source: ' + name);
    return bytes;
  }
  readSource('build.cjs', 65536);
  const manifest = JSON.parse(readSource('theme.json', 65536));
  const result = await compileSource({
    manifest,
    css: readSource('theme.css', 131072).toString('utf8'),
    source: {repository, commit},
    minimumHomeVersion: '1.7.0',
    assets: manifest.assets.map(asset => ({...asset, data: readSource(asset.path, 2097152)})),
    documents: [...new Set([manifest.license.textPath, manifest.license.creditsPath])].map(name => ({path: name, data: readSource(name, 32768)}))
  });
  const descriptor = Buffer.from(JSON.stringify(result.manifest) + '\n');
  const files = [{path: result.manifest.rules.path, data: Buffer.from(JSON.stringify(result.rules) + '\n')}, ...result.assets, ...result.documents];
  const envelope = {schemaVersion: 1, descriptor: descriptor.toString('base64'), files: {}};
  for (const file of files) envelope.files[file.path] = Buffer.from(file.data).toString('base64');
  data.verify(data.unpackEnvelope(envelope, '1.7.0'), '1.7.0');

  cleanOrphanedStages(null);
  const stage = fs.mkdtempSync(path.join(root, stagePrefix));
  const stagedPackage = path.join(stage, 'package');
  const previous = path.join(stage, 'previous');
  let published = false;
  let movedPrevious = false;
  try {
    for (const file of files.concat([{path: 'cytv-theme.json', data: descriptor}, {path: 'atmosphere.theme.json', data: JSON.stringify(envelope)}])) {
      const target = path.join(stagedPackage, file.path);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.writeFileSync(target, file.data);
    }
    if (outputStat) {
      fs.renameSync(output, previous);
      movedPrevious = true;
    }
    try { fs.renameSync(stagedPackage, output); }
    catch (error) { if (movedPrevious && lstatOrNull(previous)) fs.renameSync(previous, output); throw error; }
    published = true;
    console.log('Built Atmosphere ' + result.manifest.themeVersion + ' from ' + commit + ' into dist/');
  } finally {
    // Preserve the previous package if even the recovery rename fails.
    if (published || !movedPrevious || !lstatOrNull(previous)) fs.rmSync(stage, {recursive: true, force: true});
    else console.error('Previous distribution retained at ' + previous);
  }
}
main().catch(error => {console.error(error.message); process.exitCode = 1;});
