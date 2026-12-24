import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';

test('manifest 声明 bundle/fiels/engines 且资源存在', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.exports['.'], './index.js');
  assert.ok(pkg.exports['./locale/*.json']);
  assert.ok(pkg.exports['./icon']);
  assert.ok(pkg.engines.dsh);
  assert.ok(pkg.files.includes('index.js'));
  assert.ok(pkg.files.includes('lib'));
  for (const file of ['index.js', 'cordis.patch.yml', 'icon.svg', 'docs/DETAIL.md', 'locale/en.json', 'locale/zh.json']) {
    const s = await stat(new URL('../' + file, import.meta.url));
    assert.ok(s.size > 0, file);
  }
  const icon = await stat(new URL('../icon.svg', import.meta.url));
  assert.ok(icon.size <= 256 * 1024);
});

test('locale 元数据完整', async () => {
  for (const lang of ['en', 'zh']) {
    const data = JSON.parse(await readFile(new URL(`../locale/${lang}.json`, import.meta.url), 'utf8'));
    assert.ok(data.meta.title);
    if (lang === 'zh') assert.equal(data.meta.title, 'Ai工具门禁（tools-access）');
    assert.ok(data.meta.description);
    assert.equal(data.meta.detail, 'docs/DETAIL.md');
  }
});

test('cordis patch 插入插件行', async () => {
  const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  assert.match(patch, /- insert:/);
  assert.match(patch, /id:\s*tools-access/);
  assert.match(patch, /name:\s*'@kaijerome\/dsh-tools-access'/);
});
