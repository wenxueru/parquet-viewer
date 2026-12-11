**English** · [简体中文](README.zh-CN.md)

<div align="center">
  <img src="media/icon.png" alt="Parquet Viewer logo" width="104" height="104">
  <h1>Parquet Viewer</h1>
  <p><strong>Browse Parquet files in VS Code, one page at a time.</strong></p>
  <p>A read-only table, record inspector, and schema browser for <code>.parquet</code> files.</p>
  <p>
    <img src="https://img.shields.io/badge/VS_Code-1.85%2B-1677C8" alt="VS Code 1.85 or later">
    <img src="https://img.shields.io/badge/License-Apache_2.0-22845E" alt="Apache License 2.0">
  </p>
  <p>
    <a href="https://github.com/wenxueru/parquet-viewer/releases/latest/download/parquet-viewer.vsix"><strong>Download VSIX</strong></a>
    · <a href="#quick-start">Quick start</a>
  </p>
  <img src="media/preview-data.png" alt="Dark-theme Parquet Viewer showing rows, column types, and page controls" width="900">
</div>

## Quick start

1. Download `parquet-viewer.vsix` from [GitHub Releases](https://github.com/wenxueru/parquet-viewer/releases). In VS Code, run **Extensions: Install from VSIX…** and **Developer: Reload Window**. For Remote SSH, run both commands in the connected window.
2. Open a `.parquet` file from the Explorer or run **Parquet Viewer: Open File**. Try the [sample file](examples/sample.parquet).
3. Use **Columns** to choose which fields appear in the table. Hover over a cell to preview its value, or click a row number to inspect the complete record.

If another extension opens the file, right-click the tab and choose **Reopen Editor With… → Parquet Viewer**.

## Choose a view

| View | Use it to |
| --- | --- |
| **Data** | Browse 25, 50, or 100 rows per page, jump to a row number, or display up to 32 columns. |
| **Records** | Inspect every field in a row, preview embedded images, and read or copy long text one part at a time. JSON, JSON Lines, and fenced code are recognized from their content. |
| **Schema** | Inspect nested fields, types, nullability, and compression codecs. |

**Render text** is on by default in Records. Turn it off to see strings as written, with their original line breaks and indentation. **Copy** uses the original text either way.

Click the search icon in the editor title bar, or press **⌘F** on macOS or **Ctrl+F** on Windows and Linux, to open VS Code's Find widget. It searches the loaded table page, the open record, or the schema, depending on the current view.

![Light-theme record inspector showing field names, types, and a nested JSON value](media/preview-records.png)

## Large files

- The first page selects up to 12 columns with small estimated values. Add larger fields with **Columns** or inspect them in **Records**.
- A worker reads the footer and loads the row groups or pages it needs for each request. Read time depends on the size of the selected columns and row groups.
- A record can show up to 12 embedded PNG, JPEG, GIF, or WebP images, with a total limit of 12 MiB.
- BSON and INTERVAL values appear as hexadecimal bytes. High-precision decimals may be rounded during decoding.

## Build from source

Use Node.js 22 or later.

```sh
npm ci
npm run package
code --install-extension ./parquet-viewer.vsix --force
```

`npm run package` runs the tests before building the VSIX. Use `npm test` to run the tests or `npm run clean` to remove the generated files.

To publish a release, attach `parquet-viewer.vsix` from the matching [GitHub Actions build](https://github.com/wenxueru/parquet-viewer/actions/workflows/package.yml) to a GitHub release for the version in `package.json`.

## License

[Apache License 2.0](LICENSE) · [Third-party notices](NOTICE)
