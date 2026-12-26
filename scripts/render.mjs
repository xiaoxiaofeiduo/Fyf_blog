import fs from 'node:fs';
import { unified } from 'unified';
import parse from 'remark-parse';
import gfm from 'remark-gfm';
import rehype from 'remark-rehype';
import hljs from 'highlight.js';
import { imageSize } from 'image-size';

const parser = unified().use(parse).use(gfm).use(rehype, {allowDangerousHtml: true});
const tags = new Set('p strong em del code hr ul ol li blockquote br table thead tbody tr th td sup sub'.split(' '));
const text = node => node.value ?? node.children?.map(text).join('') ?? '';
const escape = value => String(value).replace(/[<>"&]/g, c => ({
  '<': '&lt;', '>': '&gt;', '"': '&quot;', '&': '&amp;'
})[c]);

// 示例地址保留为文本。仅明确列出的公开资料可以跳转。
const linkAllowed = url => /^https:\/\/(?:marketplace\.visualstudio\.com|github\.com|docs\.github\.com|owasp\.org|cwe\.mitre\.org|memcached\.org)\//i.test(url);

function panel(code, variant) {
  const [title, ...fields] = code.split('\n').map(escape);
  const pairs = fields.map(line => {
    const i = line.indexOf(' | ');
    if (i < 1) throw Error('缺少字段分隔符 ' + title);
    return `<span><small>${line.slice(0, i)}</small><b>${line.slice(i + 3)}</b></span>`;
  });
  const style = variant === 'phases' ? 'phases' : '';
  return `<p><span class="public-panel ${style}" role="group" aria-label="${title}"><strong class="panel-title">${title}</strong><span class="panel-fields">${pairs.join('')}</span></span></p>`;
}

export function render(body, { title, diagram, image, include }) {
  const markdown = body.replace(/<\/?font\b[^>]*>/gi, '').replace(/^(?:<br\s*\/?>\s*)+$/gmi, '\n');
  const tree = parser.runSync(parser.parse(markdown));
  const toc = [];
  let figures = 0, photos = 0, headings = 0;

  function block(node) {
    const lang = node.properties?.className?.[0]?.replace('language-', '') || 'text';
    const code = text(node).replace(/\n$/, '');
    if (lang === 'panel') return panel(code, node.data?.meta);
    if (lang === 'caption') return `<p><span class="public-caption">${escape(code)}</span></p>`;
    if (lang === 'mermaid' && diagram) {
      const name = `media/${diagram}-${++figures}.svg`;
      include(name);
      const alt = escape(toc.at(-1)?.title || title);
      return `<figure><img src="${name}" loading="lazy" alt="${alt}" class="diagram" tabindex="0" role="button" aria-label="放大流程图"></figure>`;
    }
    const codeHtml = hljs.getLanguage(lang)
      ? hljs.highlight(code, {language: lang, ignoreIllegals: true}).value : escape(code);
    return `<div class="snippet"><div class="codehead"><span>${escape(lang.toUpperCase())}</span><button data-copy>复制</button></div><pre tabindex="0"><code>${codeHtml}</code></pre></div>`;
  }

  function visit(node) {
    if (node.type === 'text') return escape(node.value);
    if (node.type === 'raw') {
      const raw = node.value.trim();
      if (/^<!--/.test(raw)) return '';
      if (/^<br\s*\/?>$/i.test(raw)) return '<br>';
      if (/^<\/?(strong|em|sup|sub)>$/i.test(raw)) return raw;
      return escape(node.value);
    }
    const tag = node.tagName, attrs = node.properties ?? {};
    if (tag === 'pre') return block(node.children[0]);
    if (tag === 'img') {
      const ref = image(attrs.src);
      const {width, height} = imageSize(fs.readFileSync(ref.path));
      const alt = escape(!attrs.alt || attrs.alt === 'alt text' ? title + ' · 配图 ' + (photos + 1) : attrs.alt);
      const loading = photos++ ? 'lazy' : 'eager';
      return `<img src="${escape(ref.url)}" width="${width}" height="${height}" alt="${alt}" loading="${loading}" decoding="async" tabindex="0" role="button" aria-label="放大图片 · ${alt}">`;
    }
    const inner = node.children?.map(visit).join('') || '';
    if (!tag) return inner;
    if (/^h[1-6]$/.test(tag)) {
      const level = Math.max(2, Number(tag[1]));
      const anchor = 's' + ++headings;
      if (level === 2) toc.push({anchor, title: text(node)});
      return `<h${level} id="${anchor}">${inner}</h${level}>`;
    }
    if (tag === 'a') {
      if (!linkAllowed(attrs.href)) return inner;
      return `<a href="${escape(attrs.href)}" rel="noreferrer noopener" target="_blank">${inner}</a>`;
    }
    if (tag === 'input' && attrs.type === 'checkbox') return `<input type="checkbox" disabled ${attrs.checked ? 'checked' : ''}>`;
    if (!tags.has(tag)) return inner;
    if (tag === 'br' || tag === 'hr') return '<' + tag + '>';
    if (tag === 'table') return `<div class="table-scroll" tabindex="0"><table>${inner}</table></div>`;
    const start = tag === 'ol' && Number(attrs.start) > 1 ? ` start="${Number(attrs.start)}"` : '';
    return `<${tag}${start}>${inner}</${tag}>`;
  }

  return {toc, html: visit(tree).replace(/<p>\s*<\/p>/g, '')};
}
