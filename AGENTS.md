# 云飞的测试日志

- 用 Node.js 22 或更新版本和 `npm ci` 准备环境。`npm run dev` 构建后启动本地预览，默认地址为 `http://127.0.0.1:4173/Fyf_blog/`。
- `public/index.html`、`public/style.css` 与 `public/journal.js` 是页面源码。保留相对资源路径、哈希路由和已有文章的 `id`、`legacySlug`。
- 文章放在 `src/content/posts/分类/` 下。按 README 的格式编写 Markdown，发布前检查正文、元数据及所有图片，只提交可公开内容。
- `scripts/build.mjs` 扫描 Markdown 并收集引用资源。`scripts/render.mjs` 负责生成目录、代码高亮和安全的正文 HTML。不要直接编辑 `docs/`。
- 修改后运行 `npm test`，确认 `docs/` 与源码一起提交。部署沿用 `.github/workflows/deploy.yml`。
