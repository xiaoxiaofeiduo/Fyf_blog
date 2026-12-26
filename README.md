# 云飞的测试日志

[个人主页](https://xiaoxiaofeiduo.github.io/Fyf_blog/) · [文章](https://xiaoxiaofeiduo.github.io/Fyf_blog/#/posts) · [归档](https://xiaoxiaofeiduo.github.io/Fyf_blog/#/archive)

这里收录我在做软件测试、写工具和排查系统问题时留下的笔记。站点直接在浏览器里完成全文搜索、分类筛选和图片预览。主题偏好与收藏保存在当前浏览器。

## 本地预览

使用 Node.js 22 或更新版本。在仓库根目录运行以下命令。

```sh
npm ci
npm run dev
```

访问 [本地预览](http://127.0.0.1:4173/Fyf_blog/)。修改文章或样式后，运行 `npm run build` 并刷新页面。也可用 `npm run preview` 直接预览已有的 `docs/`。

## 写一篇文章

在 `src/content/posts/` 下选择一个分类目录，添加 Markdown 文件。文件也可以放在子目录里。现有分类包括 AI 实践、安全研究、系统运维、功能测试和性能测试。

```markdown
---
id: notebook-example
title: 一次慢请求排查记录
date: 2026-09-10
summary: 对照客户端和服务端时间，定位等待发生在哪一步。
tags: 日志, 延迟
---

## 现象

在这里写正文。
```

- 每项元数据单独占一行。`id` 使用小写字母、数字和连字符，发布后保持不变。旧文的 `legacySlug` 用于兼容原网址。
- 分类取自一级目录。文章按日期倒序排列，正文的二级标题生成侧边目录。
- `readingTime` 可写为 `5 分钟`，省略时按字数估算。`art` 可选 0 到 32 的封面编号。
- 将可公开的 WebP、PNG 或 JPEG 放入 `public/media/`，在 Markdown 里用相对路径引用。从分类目录下的文章可写 `![图注](<../../../../public/media/example.webp>)`。
- 流程图保留 Mermaid 源码。填写 `diagram: example` 后，按出现顺序放入离线导出的 `example-1.svg`、`example-2.svg` 等文件。修改源图后需同步重新导出。
- 本站用 `panel` 和 `caption` 围栏块展示参数表与图注。可参考 BPS 测试文章。可点击的站外参考链接由 `scripts/render.mjs` 的 `linkAllowed` 控制。

## 发布

提交前检查文章源码、图片内容与元数据。仓库公开，未被网页引用的已提交文件也能被读到。私人原件放在仓库外。

运行 `npm test` 重新构建并检查文章和资源。将源码、资源和生成的 `docs/` 一起提交到 `main`。GitHub Actions 会使用锁定的依赖重新构建并发布 `docs/`。
