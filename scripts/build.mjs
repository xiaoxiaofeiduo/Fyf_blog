import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from './render.mjs';

const root = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const source = path.join(root, 'src/content/posts');
const publicDir = path.join(root, 'public');
const out = path.join(root, 'docs');
const categories = ['AI 实践', '安全研究', '系统运维', '功能测试', '性能测试'];
const read = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
const selected = new Map();

// 仅发布主题所需文件和文章实际引用的图片。
function include(file) {
  const absolute = path.join(publicDir, file);
  if (!fs.realpathSync(absolute).startsWith(publicDir + path.sep)) throw Error('无效资源路径 ' + file);
  selected.set(file, absolute);
  return absolute;
}

for (const file of ['index.html', 'journal.js', 'style.css', 'cat.svg',
  'media/covers.webp', 'media/stars.webp', 'media/coast.webp', 'media/library.webp']) include(file);

function article(file) {
  const category = file.split(path.sep)[0];
  const location = path.join(source, file);
  if (!categories.includes(category)) throw Error('未知分类 ' + category);
  const match = read(location).match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) throw Error('缺少文章信息 ' + file);
  const [, front, body] = match;
  const meta = Object.fromEntries(front.split('\n').filter(Boolean).map(line => {
    const i = line.indexOf(':');
    if (i < 1) throw Error('文章信息格式错误 ' + file);
    return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
  }));
  const { id, title, date, summary, legacySlug, diagram } = meta;
  const number = Number(meta.art ?? 32);
  const tags = [...new Set([category, ...(meta.tags || '').split(/[,，]/).map(t => t.trim()).filter(Boolean)])];
  const readingTime = meta.readingTime || Math.max(1, Math.ceil(body.length / 500)) + ' 分钟';
  if (!id || !/^[a-z0-9-]+$/.test(id) || !title || !summary || !body.trim()
    || !/^\d{4}-\d\d-\d\d$/.test(date) || !/^\d+ 分钟$/.test(readingTime)
    || !Number.isInteger(number) || number < 0 || number > 32
    || (diagram && !/^[a-z0-9-]+$/.test(diagram))) throw Error('文章信息不完整或格式错误 ' + file);

  function image(src) {
    const absolute = path.resolve(path.dirname(location), decodeURIComponent(src));
    const relative = path.relative(publicDir, absolute).split(path.sep).join('/');
    if (!/^media\/[\p{L}\p{N}._ -]+\.(?:webp|png|jpe?g)$/iu.test(relative)) {
      throw Error('文章图片应放在 public/media/ 下 ' + file);
    }
    return { path: include(relative), url: encodeURI(relative) };
  }
  const { toc, html } = render(body, { title, diagram, image, include });
  return { id, number, category, title, date, summary, tags, readingTime, legacySlug, toc, html };
}

const posts = fs.readdirSync(source, {recursive: true})
  .filter(file => file.endsWith('.md')).sort().map(article)
  .sort((a, b) => b.date.localeCompare(a.date) || a.number - b.number);

for (const key of ['id', 'legacySlug']) {
  const ids = posts.map(p => p[key]).filter(Boolean);
  if (new Set(ids).size !== ids.length) throw Error('重复的文章标识 ' + key);
}

const data = 'window.JOURNAL = ' + JSON.stringify(posts, null, 1) + ';\n';
const files = new Set([...selected.keys(), '.nojekyll', 'articles-public.js']);

// 构建成功后再替换发布文件。拒绝写入链接指向的目录。
for (const dir of [out, path.join(out, 'media')]) {
  fs.mkdirSync(dir, { recursive: true });
  if (fs.realpathSync(dir) !== dir) throw Error('发布目录不能使用符号链接');
}
for (const file of fs.readdirSync(out, { recursive: true })) {
  const dest = path.join(out, file);
  const stat = fs.lstatSync(dest);
  if (stat.isSymbolicLink()) throw Error('发布目录包含符号链接 ' + file);
  if (stat.isFile() && !files.has(file.split(path.sep).join('/'))) {
    if (!/^media[\\/][^\\/]+\.(?:webp|svg|jpe?g|png)$/i.test(file)) throw Error('请检查未管理的文件 ' + file);
    fs.unlinkSync(dest);
  }
}
for (const [file, absolute] of selected) fs.copyFileSync(absolute, path.join(out, file));
fs.writeFileSync(path.join(out, 'articles-public.js'), data);
fs.writeFileSync(path.join(out, '.nojekyll'), '');
console.log(`已生成 ${posts.length} 篇文章，发布文件 ${files.size} 个。`);
