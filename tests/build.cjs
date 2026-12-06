const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');

const runtime = process.env.CYTV_RUNTIME;
assert(runtime, 'Set CYTV_RUNTIME to the trusted Clean Your TV webOS checkout');
const root = path.resolve(__dirname, '..');
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'atmosphere-theme-test-'));
function git(...args) {
  return execFileSync('git', ['-C', fixture, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
}
function build(selectedRuntime = runtime) {
  return spawnSync(process.execPath, ['--max-old-space-size=256', path.join(fixture, 'build.cjs'), '--runtime', selectedRuntime], {encoding: 'utf8', timeout: 30000});
}
function commit() {
  git('add', '-A');
  git('-c', 'user.name=Theme test', '-c', 'user.email=theme-test@example.invalid', 'commit', '-qm', 'Test source');
}
function linearChannel(c) {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
function luminance(rgba) {
  return 0.2126 * linearChannel(rgba[0]) + 0.7152 * linearChannel(rgba[1]) + 0.0722 * linearChannel(rgba[2]);
}
function compositeOver(fg, bg) {
  const a = fg[3];
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
    1
  ];
}
function contrastRatio(fg, bg) {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
function findRule(rules, part, states = []) {
  return rules.find(r => r.selector.length === 1 && r.selector[0].part === part &&
    r.selector[0].states.length === states.length && states.every((s, i) => r.selector[0].states[i] === s));
}
function declValue(rule, prop) {
  assert(rule, 'Expected CSS rule for property ' + prop);
  const decl = rule.declarations.find(d => d.property === prop);
  return decl ? decl.value : undefined;
}
try {
  execFileSync('git', ['clone', '--quiet', '--shared', root, fixture], {stdio: 'pipe'});
  fs.mkdirSync(path.join(fixture, '.dist-build-orphaned'), {recursive: true});
  fs.writeFileSync(path.join(fixture, '.dist-build-orphaned/stale.txt'), 'orphan');
  let result = build();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    fs.readdirSync(fixture).some(name => name.startsWith('.dist-build-')),
    false,
    'build must clean up orphaned .dist-build-* staging directories'
  );
  const packagePath = path.join(fixture, 'dist/atmosphere.theme.json');
  const first = fs.readFileSync(packagePath);
  assert(first.length <= 400 * 1024, 'atmosphere.theme.json must be <= 400 KiB, got ' + first.length);
  result = build();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readFileSync(packagePath), first, 'identical committed source produces identical bytes');

  const envelope = JSON.parse(first);
  const data = require(path.join(path.resolve(runtime), 'launcher/theme-data.js'));
  const unpacked = data.verify(data.unpackEnvelope(envelope, '1.7.0'), '1.7.0');
  const manifest = unpacked.manifest;
  assert.equal(manifest.source.commit, git('rev-parse', 'HEAD'), 'source provenance is the actual theme commit');
  assert.equal(manifest.id, 'github:luigy-lemon/atmosphere-theme:atmosphere');
  assert.equal(manifest.themeVersion, '1.1.0');
  assert(manifest.defaults.dim >= 0.28, 'defaults.dim must be >= 0.28 for sky/horizon contrast');
  assert.equal(manifest.defaults.accent.toLowerCase(), '#f3f5f7', 'defaults.accent must match .ctv-card.is-focused (#f3f5f7)');

  assert.equal(fs.existsSync(path.join(fixture, 'preview.png')), false, 'unused root preview.png must be removed');
  assert.equal(fs.existsSync(path.join(fixture, 'assets/wallpaper.png')), false, 'unused assets/wallpaper.png must be removed');
  const wallpaper = manifest.assets.find(a => a.id === 'landscape');
  assert(wallpaper, 'landscape asset must exist');
  assert.equal(wallpaper.path, 'assets/wallpaper.jpg');
  assert.equal(wallpaper.mediaType, 'image/jpeg');
  assert.equal(wallpaper.width, 1672);
  assert.equal(wallpaper.height, 941);
  assert(wallpaper.size <= 280 * 1024, 'wallpaper.jpg must be <= 280 KiB, got ' + wallpaper.size);

  const rules = JSON.parse(Buffer.from(envelope.files['rules.json'], 'base64').toString('utf8')).rules;
  assert.equal(findRule(rules, 'ambient'), undefined, 'dead .ctv-ambient transparent gradient rule must be removed');
  const clockRule = findRule(rules, 'clock');
  assert.equal(declValue(clockRule, 'font-size'), undefined, 'dead overridden .ctv-clock font-size must be removed');
  assert.equal(declValue(clockRule, 'letter-spacing'), undefined, 'dead overridden .ctv-clock letter-spacing must be removed');
  const shortcutRule = findRule(rules, 'shortcut');
  assert(declValue(shortcutRule, 'background-image'), '.ctv-shortcut must clear Classic .pill linear-gradient bleed');
  assert.equal(declValue(findRule(rules, 'card'), 'box-shadow'), undefined, 'no-op .ctv-card box-shadow must be removed');
  assert.equal(declValue(findRule(rules, 'card', ['focused']), 'box-shadow'), undefined, 'redundant .ctv-card.is-focused box-shadow must be removed');
  for (const part of ['input-row', 'library-row', 'library-close']) {
    const r = findRule(rules, part);
    assert(declValue(r, 'border-width')?.value >= 1, part + ' must declare explicit border-width');
    assert.equal(declValue(r, 'border-style')?.value, 'solid', part + ' must declare explicit border-style: solid');
  }

  const baseDark = [7, 17, 28, 1];
  for (const [part, minRatio] of [['clock', 3.0], ['date', 4.5], ['period', 4.5], ['label', 4.5]]) {
    const r = findRule(rules, part);
    const fg = declValue(r, 'color').rgba;
    const shadow = declValue(r, 'text-shadow');
    assert(shadow && shadow.items.length >= 1, part + ' must have text-shadow');
    assert(shadow.items.some(item => item.color.rgba[3] >= 0.85), part + ' text-shadow alpha must be >= 0.85');
    const haloBg = compositeOver(shadow.items[0].color.rgba, [180, 195, 210, 1]);
    assert(contrastRatio(fg, haloBg) >= minRatio, part + ' text-shadow contrast must be >= ' + minRatio);
  }
  const dividerRule = findRule(rules, 'divider');
  const dividerBg = declValue(dividerRule, 'background-color').rgba;
  const dividerShadow = declValue(dividerRule, 'box-shadow');
  assert(dividerShadow && dividerShadow.items.length >= 1, 'divider must have box-shadow halo');
  assert(dividerShadow.items.some(item => item.color.rgba[3] >= 0.85), 'divider box-shadow alpha must be >= 0.85');
  const dividerHaloBg = compositeOver(dividerShadow.items[0].color.rgba, [180, 195, 210, 1]);
  assert(contrastRatio(compositeOver(dividerBg, dividerHaloBg), dividerHaloBg) >= 3.0, '.ctv-divider halo contrast >= 3.0');
  assert(contrastRatio(compositeOver(dividerBg, baseDark), baseDark) >= 4.5, '.ctv-divider contrast on baseDark >= 4.5');

  const cardFocusRule = findRule(rules, 'card', ['focused']);
  const cardFocusBorder = declValue(cardFocusRule, 'border-color').rgba;
  const accentHex = '#' + cardFocusBorder.slice(0, 3).map(n => n.toString(16).padStart(2, '0')).join('');
  assert.equal(manifest.defaults.accent.toLowerCase(), accentHex, 'defaults.accent must match .ctv-card.is-focused border-color');
  const cardBg = compositeOver(declValue(findRule(rules, 'card'), 'background-color').rgba, baseDark);
  const dimmedSky = compositeOver([0, 0, 0, manifest.defaults.dim], [180, 195, 210, 1]);
  assert(contrastRatio(cardFocusBorder, cardBg) >= 4.5, '.ctv-card.is-focused border contrast on cardBg >= 4.5');
  assert(contrastRatio(cardFocusBorder, compositeOver(declValue(findRule(rules, 'card'), 'background-color').rgba, dimmedSky)) >= 3.0, '.ctv-card.is-focused border contrast over dimmed sky >= 3.0');
  const shortcutBg = compositeOver(declValue(shortcutRule, 'background-color').rgba, baseDark);
  assert(contrastRatio(declValue(shortcutRule, 'color').rgba, shortcutBg) >= 4.5, '.ctv-shortcut contrast >= 4.5');
  const shortcutFocused = findRule(rules, 'shortcut', ['focused']);
  assert(contrastRatio(declValue(shortcutFocused, 'color').rgba, declValue(shortcutFocused, 'background-color').rgba) >= 4.5, '.ctv-shortcut.is-focused contrast >= 4.5');
  const panelRule = findRule(rules, 'inputs');
  const panelBg = compositeOver(declValue(panelRule, 'background-color').rgba, baseDark);
  assert(contrastRatio(declValue(panelRule, 'color').rgba, panelBg) >= 4.5, '.ctv-inputs contrast >= 4.5');
  const rowRule = findRule(rules, 'input-row');
  const rowBg = compositeOver(declValue(rowRule, 'background-color').rgba, panelBg);
  assert(contrastRatio(declValue(rowRule, 'color').rgba, rowBg) >= 4.5, '.ctv-input-row contrast >= 4.5');
  const rowFocused = findRule(rules, 'input-row', ['focused']);
  assert(contrastRatio(declValue(rowFocused, 'color').rgba, declValue(rowFocused, 'background-color').rgba) >= 4.5, '.ctv-input-row.is-focused contrast >= 4.5');

  fs.appendFileSync(path.join(fixture, 'theme.css'), '\n.ctv-home { color: red; }\n');
  result = build();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Commit source changes/);
  assert.deepEqual(fs.readFileSync(packagePath), first, 'rejected source cannot overwrite the last package');
  git('restore', 'theme.css');

  fs.rmSync(path.join(fixture, 'dist'), {recursive: true, force: true});
  fs.symlinkSync(path.join(fixture, 'missing-target'), path.join(fixture, 'dist'));
  result = build();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /dist must be a generated directory/);
  fs.unlinkSync(path.join(fixture, 'dist'));
  result = build();
  assert.equal(result.status, 0, result.stderr);

  const ignoredSource = JSON.parse(fs.readFileSync(path.join(fixture, 'theme.json')));
  fs.mkdirSync(path.join(fixture, 'dist/inputs'), {recursive: true});
  fs.copyFileSync(path.join(fixture, 'assets/wallpaper.jpg'), path.join(fixture, 'dist/inputs/wallpaper.jpg'));
  ignoredSource.assets[0].path = 'dist/inputs/wallpaper.jpg';
  fs.writeFileSync(path.join(fixture, 'theme.json'), JSON.stringify(ignoredSource));
  commit();
  assert.equal(git('status', '--porcelain'), '', 'ignored input does not dirty the source tree');
  result = build();
  assert.notEqual(result.status, 0, 'an ignored asset absent from the source commit must be rejected');
  assert.match(result.stderr, /Input must match committed source/);
  assert.deepEqual(fs.readFileSync(packagePath), first, 'uncommitted input cannot overwrite the last package');
  git('restore', '--source', 'HEAD~1', 'theme.json');
  commit();

  const source = JSON.parse(fs.readFileSync(path.join(fixture, 'theme.json')));
  source.assets[0].path = '../outside.jpg';
  fs.writeFileSync(path.join(fixture, 'theme.json'), JSON.stringify(source));
  commit();
  result = build();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unsafe local path/);

  git('restore', '--source', 'HEAD~1', 'theme.json');
  fs.unlinkSync(path.join(fixture, 'assets/wallpaper.jpg'));
  fs.symlinkSync(path.join(root, 'assets/wallpaper.jpg'), path.join(fixture, 'assets/wallpaper.jpg'));
  commit();
  result = build();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Symlink/);

  result = build(fixture);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Runtime must descend from/);

  const releaseDir = path.join(fixture, 'releases/1.1.0');
  if (fs.existsSync(releaseDir)) {
    for (const relFile of ['CREDITS.txt', 'LICENSE.txt', 'assets/preview.jpg', 'assets/wallpaper.jpg', 'cytv-theme.json', 'rules.json']) {
      assert(fs.existsSync(path.join(releaseDir, relFile)), 'releases/1.1.0 missing ' + relFile);
    }
    assert.equal(fs.existsSync(path.join(releaseDir, 'atmosphere.theme.json')), false, 'releases/1.1.0 must not include atmosphere.theme.json');
  }
  console.log('Passed: deterministic verified build, committed provenance, package budget, contrast gate, staging cleanup, ignored-input rejection, dirty-source preservation, path/symlink rejection, runtime ancestry.');
} finally {
  fs.rmSync(fixture, {recursive: true, force: true});
}
