[![下载最新版](https://img.shields.io/badge/%E2%AC%87%EF%B8%8F%E4%B8%8B%E8%BD%BD%E5%AE%89%E8%A3%85%E5%8C%85-Releases-2ea44f?style=for-the-badge)](https://github.com/yyuubboo/Local-Quiz-Helper/releases/latest)

# Local Quiz Helper

> **点上面的绿色按钮，或直接打开 [Releases](https://github.com/yyuubboo/Local-Quiz-Helper/releases/latest)，下载 `Local-Quiz-Helper-v1.7.0.zip`。**
>
> **不要点页面右上角绿色的 `Code → Download ZIP`。** 那是源码，解压出来会多套一层文件夹，装了 100% 报「清单文件缺失或不可读取」。

一个纯本地的题库浏览器扩展：把你**自己账号里已经能看到**的题目、选项、答案读下来，存进浏览器本地，用来复习、背题、随机练习。

不上传、不联网、不代答、不自动提交。所有数据只存在你自己的浏览器里。

---

## 安装（三分钟）

1. 从 Releases 下载 zip，**右键 → 全部解压**（不要双击压缩包直接进去）。
2. 一路双击进去，直到**能直接看到 `manifest.json`** 的那一层（文件夹通常叫 `TK_Helper_v1.7`）。
3. 浏览器地址栏输入 `edge://extensions/`（Chrome 用 `chrome://extensions/`），打开「开发者模式」。
4. 把上一步那个文件夹**整个拖进页面**松手；拖不动就点「加载解压缩的扩展」，选中它。
5. 打开课程页面刷新，点扩展图标 →「显示题库按钮（当前页）」，页面右下角出现「题库」。

**判断标准**：扩展列表里出现 `Local Quiz Helper`，没有红色报错。
**选错层的标志**：文件夹里看不到 `manifest.json` —— 再往里进一层。

## 功能

- **抓取**：已作答页面（含答案）；未作答页面只读收录（答案留空，交卷后重抓自动补全）
- **去重**：同 ID 只补空字段，先抓题、后抓答案不会产生重复题
- **质量标记**：完整可读 / 部分可读 / 无答案，加题库体检，一眼看出哪些题缺东西
- **导入**：PDF / Word(.docx) / TXT，自动清洗与题型判断
- **导出**：JSON / Excel / CSV / 卡片 TXT / **单文件手机背题 HTML**（图片 Base64 内嵌，微信发过去点开就能背）
- **练习**：随机 / 顺序 / 错题 / 收藏组卷，键盘快捷键、深色模式、AI 解析、题目图片 OCR
- **数据看板**：做题量、正确率、最近 7 天趋势、题型正确率排行
- **备份**：JSON 合并导入（只增不改）、清空前双重确认

## 支持范围

**任何网页都能用**：扩展会注入到所有 http/https 页面，但它自己判断这页像不像题目页（页面里有成组的单选/多选框 + 单选/多选/判断/填空这些字样），不像就不显示按钮、也不自动抓，免得每个网页右下角都挂个按钮。

已知会直接放行的站点：超星学习通（`chaoxing.com` / `chaoxing.cn`）、所有 `*.edu.cn`、智慧树/知到、中国大学 MOOC、学堂在线、雨课堂、云班课、智慧职教。

不是题目页但你想抓：点扩展图标 →「显示题库按钮（当前页）」，强制把这页当题目页处理。

**权限说明（装的时候会看到）**：因为要覆盖任意网站，扩展会请求「读取和更改你在所有网站上的数据」。它只读当前页面的题目文字，数据全部留在 `chrome.storage.local`，不发送任何网络请求。介意这条警告的话，把 `manifest.json` 里 `content_scripts.matches`、`host_permissions` 的 `<all_urls>` 改成具体域名再装。
## 兼容性

Chromium 内核桌面浏览器：Edge / Chrome / 360 极速 / QQ 浏览器 / 搜狗 / Opera / Brave。
仅桌面端，手机浏览器不能装扩展。

## 目录结构

```
manifest.json
extractor.js      页面解析、面板注入、断点保护
workbench.html/js 工作台（预览/题库/导入/备份/看板/设置）
practice.html/js  练习页
popup.html/js     工具栏弹窗
import.js         PDF / Word / TXT 导入
theme.css/js      深色模式
assets/           图标与署名素材
vendor/           PDF.js（Apache-2.0，见 THIRD_PARTY_NOTICES.md）
```

## 常见问题

| 你看到的 | 原因 | 怎么办 |
| --- | --- | --- |
| 文件夹名无效 | 选的是压缩包，或压缩包里的虚拟目录 | 先「全部解压」，再选解压出来的文件夹 |
| 清单文件缺失或不可读取 | 选到了外层，`manifest.json` 在更里面 | 再进一层，看到 `manifest.json` 为止 |
| 不允许在此页面使用扩展 | 当前页面是 `edge://extensions` 本身 | 正常现象，去课程页面再点扩展图标 |
| 装了但没有「题库」按钮 | 页面在装扩展之前就打开了 | 刷新页面；仍没有就用弹窗里的「显示题库按钮（当前页）」 |
| 换电脑/换文件夹后题库空了 | 扩展 ID 随路径变化，本地数据不跟随 | 旧版先「备份」导出 JSON，新版「合并导入」 |

## 隐私

- 不收集任何数据，没有服务器，没有统计上报。
- 只读取页面文本与图片，不修改页面、不点击提交、不操作答题控件。
- 题库、设置、题目图片全部存在 `chrome.storage.local`，卸载扩展即清除。

## License

本仓库代码采用 **MIT**，见 [LICENSE](LICENSE)。
`vendor/` 下的 PDF.js 为 **Apache-2.0**，其许可证原文件保留在 `vendor/` 内，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 免责声明

仅供个人学习、复习与资料整理使用。请遵守你所在平台的服务条款与学校规定，不要用于作弊、代答、自动提交或传播他人题目。使用产生的任何后果由使用者自行承担。
