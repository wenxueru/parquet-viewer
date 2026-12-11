[English](README.md) · **简体中文**

<div align="center">
  <img src="media/icon.png" alt="Parquet Viewer 标志" width="104" height="104">
  <h1>Parquet Viewer</h1>
  <p><strong>在 VS Code 中按页浏览 Parquet 文件。</strong></p>
  <p>为 <code>.parquet</code> 文件提供只读表格、记录详情和字段结构视图。</p>
  <p>
    <img src="https://img.shields.io/badge/VS_Code-1.85%2B-1677C8" alt="VS Code 1.85 或更高版本">
    <img src="https://img.shields.io/badge/License-Apache_2.0-22845E" alt="Apache 2.0 许可证">
  </p>
  <p>
    <a href="https://github.com/wenxueru/parquet-viewer/releases/latest/download/parquet-viewer.vsix"><strong>下载 VSIX</strong></a>
    · <a href="#快速开始">快速开始</a>
  </p>
  <img src="media/preview-data.png" alt="深色主题下的 Parquet 表格、字段类型和翻页控件" width="900">
</div>

## 快速开始

1. 从 [GitHub Releases](https://github.com/wenxueru/parquet-viewer/releases) 下载 `parquet-viewer.vsix`，在 VS Code 中运行 **Extensions: Install from VSIX…** 和 **Developer: Reload Window**。使用 Remote SSH 时，在已连接的窗口运行这两个命令。
2. 在文件浏览器打开 `.parquet` 文件，或从命令面板运行 **Parquet Viewer: Open File**。也可以试用[示例文件](examples/sample.parquet)。
3. 用 **Columns** 选择表格显示的字段。悬停在单元格上预览内容，点击行号查看该条记录的全部字段。

如果文件被其他扩展打开，右键点击标签页，选择 **Reopen Editor With… → Parquet Viewer**。

## 三种视图

| 视图 | 用途 |
| --- | --- |
| **Data** | 每页查看 25、50 或 100 行，按行号跳转，最多同时显示 32 列。 |
| **Records** | 查看一条记录的全部字段和嵌入图片，分段阅读和复制长文本。JSON、JSON Lines 和代码块按字段内容识别。 |
| **Schema** | 查看嵌套字段、类型、可空性和压缩格式。 |

**Records** 默认开启 **Render text**。关闭后可按原文查看字符串，保留换行和缩进。**Copy** 始终复制原文。

点击编辑器标题栏的搜索图标，或在 macOS 上按 **⌘F**、在 Windows 或 Linux 上按 **Ctrl+F**，即可打开 VS Code 自带的查找框。它在当前视图中查找，包括已加载的表格页、打开的记录或 Schema。

![浅色主题下的记录详情，包含字段名、类型和嵌套 JSON 值](media/preview-records.png)

## 浏览大文件

- 首次打开时，表格最多选取 12 个预估较小的列。可在 **Columns** 中加入更多字段，或到 **Records** 查看。
- 读取器先加载文件尾部，再按需读取行组或数据页。加载时间取决于所选的列与行组大小。
- 每条记录最多预览 12 张嵌入的 PNG、JPEG、GIF 或 WebP 图片，总大小上限为 12 MiB。
- BSON 和 INTERVAL 以十六进制显示。高精度小数可能在解码时被舍入。

## 从源码构建

使用 Node.js 22 或更高版本。

```sh
npm ci
npm run package
code --install-extension ./parquet-viewer.vsix --force
```

`npm run package` 会先运行测试，再生成 VSIX。单独运行测试用 `npm test`，清理构建产物用 `npm run clean`。

发布时，按 `package.json` 中的版本号创建 GitHub Release，并附上对应 [GitHub Actions 构建](https://github.com/wenxueru/parquet-viewer/actions/workflows/package.yml) 生成的 `parquet-viewer.vsix`。

## 许可证

[Apache 2.0 许可证](LICENSE) · [第三方声明](NOTICE)
