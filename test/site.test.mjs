import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from '../scripts/render.mjs';

const docs = fileURLToPath(new URL('../docs/', import.meta.url));
const data = fs.readFileSync(path.join(docs, 'articles-public.js'), 'utf8');
const posts = JSON.parse(data.replace(/^window\.JOURNAL = /, '').replace(/;\s*$/, ''));

test('文章顺序、首页推荐与旧链接', () => {
  const ids = new Set(posts.map(p => p.id));
  assert.equal(ids.size, posts.length);
  for (const id of ['deepseek-vision', 'vllm-nvml', 'pcie-40g']) assert.ok(ids.has(id), id);
  const slugs = posts.map(p => p.legacySlug).filter(Boolean);
  assert.equal(new Set(slugs).size, slugs.length);
  for (const [i, p] of posts.entries()) {
    if (i) assert.ok(posts[i - 1].date >= p.date, p.title);
    assert.ok(p.html.trim().length, p.id);
    for (const h of p.toc) assert.ok(p.html.includes(`<h2 id="${h.anchor}">`), p.id);
  }
});

test('配图全部本地提供，发布目录中没有多余图像', () => {
  const images = new Set(['coast.webp', 'stars.webp', 'covers.webp', 'library.webp']);
  for (const p of posts) {
    assert.doesNotMatch(p.html, /<(script|iframe|form|object|embed|style)\b/i, p.id);
    for (const [, url] of p.html.matchAll(/<img src="([^"]+)"/g)) {
      assert.match(url, /^media\/[^/]+$/, p.id);
      images.add(decodeURIComponent(url.slice('media/'.length)));
    }
  }
  const dir = path.join(docs, 'media');
  assert.deepEqual(fs.readdirSync(dir).sort(), [...images].sort());
  for (const file of images) {
    if (!file.endsWith('.svg')) continue;
    const svg = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.doesNotMatch(svg, /<(?:script|foreignObject|image)\b|\son\w+\s*=|\shref\s*=\s*["'](?!#)/i, file);
  }
});

test('正文不透传任意 HTML、远程图片或示例链接', () => {
  const {html} = render('<iframe></iframe>\n\n[测试](https://example.org/)', {});
  assert.doesNotMatch(html, /<iframe|<a /);
  assert.match(html, /测试/);
  assert.doesNotMatch(data, /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{30,}|\bsk-[A-Za-z0-9_-]{30,}/);
});
