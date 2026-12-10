# Third-Party Notices

本仓库包含以下第三方组件。原始许可证文件随代码一起分发，未做修改。

---

## PDF.js

- 项目：Mozilla PDF.js
- 主页：https://github.com/mozilla/pdf.js
- 许可证：Apache License 2.0
- 位置：`vendor/`（`pdf.min.mjs`、`pdf.worker.min.mjs`、`cmaps/` 等）
- 用途：在「导入」中解析 PDF 文本

Apache-2.0 许可证全文保存在 `vendor/LICENSE-PDFJS-APACHE-2.0.txt`（随本仓库原样保留）。
`vendor/cmaps/` 下的字体映射表另受 Adobe 的 BSD 风格许可约束，原文在 `vendor/cmaps/LICENSE`。
使用时需遵守其条款：保留版权与许可声明、标注修改（本项目未修改其源码，仅原样打包）。

```
Copyright 2012 Mozilla Foundation
Licensed under the Apache License, Version 2.0
http://www.apache.org/licenses/LICENSE-2.0
```

---

## 本项目自有内容

以下内容为原创，采用与本仓库相同的 MIT 许可证：

- `extractor.js`、`workbench.*`、`practice.*`、`popup.*`、`import.js`、`theme.*`
- `assets/` 下的图标与署名素材
- 文档：`README.md`、`安装说明.txt`、`功能对照与路线图.txt` 等

若你二次分发本项目，请同时保留本文件与各许可证原文。
