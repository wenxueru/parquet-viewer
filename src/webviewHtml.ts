import { randomBytes } from "node:crypto";
import { Uri, type Webview } from "vscode";
import { defaultPageSize, pageSizes } from "./protocol";

export function viewerHtml(webview: Webview, extensionUri: Uri): string {
  const nonce = randomBytes(16).toString("hex");
  const stylesheet = webview.asWebviewUri(Uri.joinPath(extensionUri, "media", "viewer.css"));
  const recordsStylesheet = webview.asWebviewUri(Uri.joinPath(extensionUri, "media", "records.css"));
  const script = webview.asWebviewUri(Uri.joinPath(extensionUri, "dist", "webview.js"));
  const pageOptions = pageSizes.map(size => `<option${size === defaultPageSize ? " selected" : ""}>${size}</option>`).join("");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; img-src data:; script-src 'nonce-${nonce}';">
  <title>Parquet Viewer</title>
  <link rel="stylesheet" href="${stylesheet}">
  <link rel="stylesheet" href="${recordsStylesheet}">
</head>
<body>
  <header class="header">
    <div class="file-heading">
      <span class="file-mark" aria-hidden="true"><i></i><i></i><i></i></span>
      <div class="file-label">
        <h1 id="file-name">Parquet Viewer</h1>
        <div id="summary" class="summary" aria-live="polite"></div>
      </div>
    </div>
    <div class="toolbar" id="toolbar" hidden>
      <div class="tabs" role="tablist" aria-label="Viewer mode">
        <button type="button" id="data-tab" role="tab" aria-selected="true" aria-controls="data-panel">Data</button>
        <button type="button" id="record-tab" role="tab" aria-selected="false" aria-controls="record-panel" tabindex="-1">Records</button>
        <button type="button" id="schema-tab" role="tab" aria-selected="false" aria-controls="schema-panel" tabindex="-1">Schema</button>
      </div>
      <div class="actions" id="data-actions">
        <div class="columns-control">
          <button type="button" id="columns-button" class="control" aria-expanded="false" aria-controls="columns-popover">Columns <span id="column-count"></span><span class="down" aria-hidden="true"></span></button>
          <section id="columns-popover" class="column-popover" aria-label="Choose columns" hidden>
            <div class="column-tools">
              <input type="search" id="column-search" placeholder="Find a column" aria-label="Find a column" autocomplete="off">
              <div class="column-shortcuts">
                <button type="button" id="columns-all" class="text-button">Select all</button>
                <button type="button" id="columns-none" class="text-button">Clear</button>
              </div>
            </div>
            <div id="column-options" class="column-options"></div>
            <div id="columns-empty" class="column-empty" hidden>No matching columns.</div>
            <div class="column-footer">
              <span id="column-limit" class="column-limit" role="status"></span>
              <button type="button" id="columns-apply" class="control primary">Apply</button>
            </div>
          </section>
        </div>
      </div>
    </div>
  </header>
  <main class="workspace">
    <section id="data-panel" class="data-panel" role="tabpanel" aria-labelledby="data-tab">
      <div id="data-scroll" class="data-scroll" role="region" aria-label="Parquet rows" tabindex="0">
        <div id="data-message" class="state" aria-live="polite">
          <span id="data-spinner" class="spinner" aria-hidden="true"></span>
          <strong id="data-title">Opening Parquet file…</strong>
          <span id="data-description" class="muted"></span>
          <button type="button" id="data-retry" class="control" hidden>Retry</button>
        </div>
        <table id="data-table" class="data-table" aria-label="Parquet data" hidden>
          <thead id="data-head"></thead>
          <tbody id="data-body"></tbody>
        </table>
      </div>
      <aside id="cell-hover" class="cell-hover" role="tooltip" hidden>
        <div class="cell-hover-heading"><strong></strong><span></span></div>
        <pre></pre>
        <p hidden></p>
      </aside>
    </section>
    <section id="record-panel" class="record-panel" role="tabpanel" aria-labelledby="record-tab" hidden>
      <nav class="record-rail" aria-label="Records on this page">
        <div id="record-list" class="record-list"></div>
      </nav>
      <div id="record-content"></div>
    </section>
    <section id="schema-panel" class="schema-panel" role="tabpanel" aria-labelledby="schema-tab" tabindex="0" hidden>
      <div class="schema-heading">
        <h2>File schema</h2>
        <p id="schema-summary" class="muted"></p>
      </div>
      <table class="schema-table" aria-label="Parquet schema">
        <thead><tr><th scope="col">Field</th><th scope="col">Type</th><th scope="col">Nullable</th></tr></thead>
        <tbody id="schema-body"></tbody>
      </table>
    </section>
  </main>
  <footer id="pagination" class="footer" hidden>
    <span id="page-status" class="page-status" role="status"></span>
    <div class="pagination">
      <label class="page-size">Rows per page
        <select id="page-size">${pageOptions}</select>
      </label>
      <div class="page-controls" role="group" aria-label="Page navigation">
        <button type="button" id="previous-page" class="icon-button" aria-label="Previous page" title="Previous page"><span class="chevron previous" aria-hidden="true"></span></button>
        <button type="button" id="next-page" class="icon-button" aria-label="Next page" title="Next page"><span class="chevron" aria-hidden="true"></span></button>
      </div>
      <form id="jump-form" class="jump-form">
        <label for="jump-row">Row</label>
        <input id="jump-row" type="number" min="1" step="1" required placeholder="1" aria-label="Go to row number">
        <button type="submit" class="control">Go</button>
      </form>
    </div>
  </footer>
  <script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}
