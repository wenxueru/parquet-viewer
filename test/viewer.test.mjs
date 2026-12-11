import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { JSDOM, VirtualConsole } from "jsdom";

const require = createRequire(import.meta.url);
const htmlSource = fileURLToPath(new URL("../src/webviewHtml.ts", import.meta.url));
const webviewModule = { exports: {} };
// Render the production HTML with only the VS Code URI adapter stubbed.
const { outputFiles: [htmlBundle] } = buildSync({
  entryPoints: [htmlSource],
  bundle: true,
  platform: "node",
  external: ["vscode"],
  write: false,
});
new Function("require", "module", htmlBundle.text)(name => name === "vscode" ? {
  Uri: { joinPath: (...segments) => segments.join("/") },
} : require(name), webviewModule);
const html = webviewModule.exports.viewerHtml({
  cspSource: "https://example.test",
  asWebviewUri: uri => uri,
}, "https://example.test");
const client = readFileSync(new URL("../dist/webview.js", import.meta.url), "utf8");

const unsafe = "<img src=x onerror=alert(1)>";
const columns = [
  { name: "id", type: "INT64", nullable: false },
  { name: unsafe, type: "STRING", nullable: true },
  { name: "payload", type: "STRUCT", nullable: true, children: [
    { name: "status", type: "STRING", nullable: false },
  ] },
];

function createViewer(t, initialState) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", error => errors.push(error));
  const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true, virtualConsole });
  t.after(() => {
    dom.window.close();
    assert.deepEqual(errors, []);
  });
  const { window } = dom;
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const { document } = window;
  const messages = [];
  let totalRows;
  let savedState = structuredClone(initialState);
  window.acquireVsCodeApi = () => ({
    postMessage: message => messages.push(structuredClone(message)),
    getState: () => structuredClone(savedState),
    setState: state => { savedState = structuredClone(state); },
  });
  window.eval(client);

  function deliver(data) {
    window.dispatchEvent(new window.MessageEvent("message", { data }));
  }

  const byId = name => document.getElementById(name);
  const click = name => byId(name).click();
  const last = () => messages.at(-1);
  function open(overrides = {}) {
    assert.deepEqual(last(), { type: "ready" });
    const file = {
      name: unsafe + ".parquet", rows: 125, bytes: 7400, rowGroups: 4, columns,
      codecs: ["SNAPPY", "GZIP"], ...overrides,
    };
    totalRows = file.rows;
    deliver({ type: "metadata", file });
    return last();
  }

  function page(message, label = unsafe) {
    const values = Array.from({ length: Math.min(totalRows - message.start, message.limit) }, (_, offset) => [
      { kind: "number", text: String(message.start + offset + 1) },
      { kind: "text", text: label },
      { kind: "nested", text: "{…}", truncated: true },
    ]);
    deliver({ type: "page", requestId: message.requestId, start: message.start,
      columns: message.columns, rows: values.map(row => message.columns.map(index => row[index])) });
  }

  const requests = type => messages.filter(message => message.type === type);
  return { window, document, open, deliver, byId, click, last, page, requests, savedState: () => savedState };
}

test("navigates table pages and ignores stale data replies", t => {
  const view = createViewer(t);
  const initial = view.open();
  assert.equal(initial.type, "page");
  assert.equal(view.byId("record-tab").hidden, false);
  assert.equal(view.byId("data-tab").getAttribute("aria-selected"), "true");
  assert.equal(initial.start, 0);
  assert.equal(initial.limit, 50);
  assert.deepEqual(initial.columns, [0, 1, 2]);
  view.page(initial);
  assert.equal(view.byId("file-name").textContent, unsafe + ".parquet");
  assert.equal(view.byId("previous-page").disabled, true);
  assert.equal(view.byId("data-table").hidden, false);
  assert.match(view.byId("data-body").textContent, /img src=/);
  assert.equal(view.document.querySelector('img[src="x"]'), null);

  view.click("next-page");
  const next = view.last();
  assert.equal(next.type, "page");
  assert.equal(next.start, 50);
  assert.notEqual(next.requestId, initial.requestId);
  view.deliver({ type: "error", operation: "page", requestId: next.requestId, message: "Could not read this row group." });
  assert.match(view.byId("page-status").textContent, /51–100 unavailable.*Showing 1–50/);
  view.click("data-retry");
  const retry = view.last();
  assert.equal(retry.start, next.start);
  assert.notEqual(retry.requestId, next.requestId);
  view.page(retry, "latest page");
  view.page(next, "outdated attempt");
  view.page(initial, "outdated page");
  assert.match(view.byId("data-body").textContent, /latest page/);
  assert.doesNotMatch(view.byId("data-body").textContent, /outdated/);

  view.byId("jump-row").value = "125";
  view.byId("jump-form").dispatchEvent(new view.window.Event("submit", { bubbles: true, cancelable: true }));
  const tail = view.last();
  assert.equal(tail.type, "page");
  assert.equal(tail.start, 100);
  view.page(tail);
  assert.equal(view.byId("next-page").disabled, true);
  assert.equal(view.document.activeElement.id, "show-row-124");
});

test("previews table cells and ignores replies for a previous hover", async t => {
  const view = createViewer(t, { columns: [0, 2], pageSize: 25, start: 0, mode: "data" });
  view.page(view.open());
  const popup = view.byId("cell-hover");
  const [scalar, nested, , otherNested] = view.document.querySelectorAll("#data-body td");
  const pointAt = target => target.dispatchEvent(new view.window.MouseEvent("pointerover", { bubbles: true }));

  pointAt(scalar.firstElementChild);
  await wait(400);
  assert.equal(popup.hidden, false);
  assert.equal(popup.querySelector("pre").textContent, "1");
  assert.deepEqual(view.requests("cell"), []);

  pointAt(nested);
  await wait(400);
  const first = view.last();
  assert.deepEqual(first, { type: "cell", requestId: first.requestId, index: 0, column: 2 });
  const anchor = new view.window.DOMRect(20, 400, 160, 30);
  otherNested.getBoundingClientRect = () => anchor;
  Object.defineProperty(popup, "offsetHeight", {
    get: () => popup.querySelector("p").textContent === "Loading cell…" ? 50 : 350,
  });
  const attachedEdge = () => popup.style.bottom
    ? view.window.innerHeight - Number.parseFloat(popup.style.bottom)
    : Number.parseFloat(popup.style.top);
  pointAt(otherNested);
  assert.deepEqual(view.last(), { type: "cancelCell", requestId: first.requestId });
  view.deliver({ type: "cell", requestId: first.requestId, value: { kind: "nested", text: '{"stale": true}' } });
  assert.equal(popup.hidden, true);

  await wait(400);
  const second = view.last();
  assert.deepEqual(second, { type: "cell", requestId: second.requestId, index: 1, column: 2 });
  const loadingEdge = attachedEdge();
  assert.ok([anchor.top, anchor.bottom].includes(loadingEdge), "moving from the cell to the preview has no gap");
  const detail = '{"content":"<b>literal text</b>"}';
  view.deliver({ type: "cell", requestId: second.requestId, value: { kind: "nested", text: detail, truncated: true } });
  assert.equal(attachedEdge(), loadingEdge, "the details remain on the same side of the cell");
  assert.equal(popup.querySelector("pre").textContent, detail);
  assert.equal(popup.querySelector("b"), null);
  assert.match(popup.querySelector("p").textContent, /full record/);
  view.document.dispatchEvent(new view.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(popup.hidden, true);
});

test("applies a column projection and shows the complete schema on demand", t => {
  const view = createViewer(t);
  view.page(view.open());
  view.click("columns-button");
  view.click("columns-none");
  const filter = view.byId("column-search");
  filter.value = "PAYLOAD";
  filter.dispatchEvent(new view.window.Event("input", { bubbles: true }));

  const checkbox = [...view.byId("column-options").querySelectorAll("input[type=checkbox]")]
    .find(input => input.closest("label").textContent.includes("payload"));
  assert.ok(checkbox, "filter finds the payload column");
  checkbox.click();
  view.click("columns-apply");
  const projection = view.last();
  assert.equal(projection.type, "page");
  assert.deepEqual(projection.columns, [2]);
  view.byId("jump-row").value = "30";
  view.byId("jump-form").dispatchEvent(new view.window.Event("submit", { bubbles: true, cancelable: true }));
  assert.equal(view.last(), projection, "the pending page already covers the requested row");
  view.page(projection);
  assert.match(view.byId("data-head").textContent, /payload/);
  assert.doesNotMatch(view.byId("data-head").textContent, /img src=/);
  assert.equal(view.document.activeElement.id, "show-row-29");

  view.click("schema-tab");
  assert.equal(view.byId("data-panel").hidden, true);
  assert.equal(view.byId("schema-panel").hidden, false);
  assert.match(view.byId("schema-body").textContent, /INT64/);
  assert.match(view.byId("schema-body").textContent, /status/);
  assert.match(view.byId("schema-body").textContent, /img src=/);
  assert.equal(view.document.querySelector('img[src="x"]'), null);
});

test("can replace a full custom projection with the first 32 columns", t => {
  const view = createViewer(t);
  view.open({
    columns: Array.from({ length: 33 }, (_, index) => ({ name: "column" + index, type: "INT64", nullable: false })),
  });
  view.click("columns-button");
  view.click("columns-all");
  const options = view.byId("column-options").querySelectorAll("input");
  options[0].click();
  options[32].click();
  assert.equal(view.byId("columns-all").disabled, false);
  view.click("columns-all");
  view.click("columns-apply");
  assert.deepEqual(view.last().columns, Array.from({ length: 32 }, (_, index) => index));
});

test("preserves pagination and column selection when VS Code recreates the webview", t => {
  const view = createViewer(t);
  view.page(view.open());
  const size = view.byId("page-size");
  size.value = "25";
  size.dispatchEvent(new view.window.Event("change", { bubbles: true }));
  view.page(view.last());
  view.click("next-page");
  view.page(view.last());

  view.click("columns-button");
  view.byId("column-options").querySelector("input").click();
  view.click("columns-apply");

  const reopened = createViewer(t, view.savedState());
  const request = reopened.open();
  assert.equal(request.type, "page");
  assert.equal(request.start, 25);
  assert.equal(request.limit, 25);
  assert.deepEqual(request.columns, [1, 2]);
});

function recordField(view, column) {
  const field = view.byId("record-content").querySelector('[data-column="' + column + '"]');
  assert.ok(field, "record displays column " + column);
  return field;
}

function clickFieldButton(field, label) {
  const button = [...field.querySelectorAll("button")].find(candidate =>
    (candidate.getAttribute("aria-label") ?? candidate.textContent) === label);
  assert.ok(button, label + " action is available");
  button.click();
}

function replyRow(view, request, fields) {
  view.deliver({ type: "row", requestId: request.requestId, index: request.index, fields });
}

test("opens Records from a table row and copies an exact scalar value", t => {
  const view = createViewer(t);
  view.page(view.open());
  view.click("show-row-39");
  const row = view.last();
  assert.equal(row.type, "row");
  assert.equal(row.index, 39);
  assert.equal(view.byId("record-tab").getAttribute("aria-selected"), "true");
  assert.equal(view.byId("data-panel").hidden, true);

  const exact = "9007199254740993";
  const prose = "\n【Notes】\n# Sample\n\tKeep this indentation.  \n" + unsafe + "\n";
  replyRow(view, row, [
    { value: { kind: "number", text: exact } },
    { value: { kind: "text", text: prose } },
    { value: { kind: "nested", text: '{ "status": "ready" }' } },
  ]);
  const size = view.byId("page-size");
  size.value = "25";
  size.dispatchEvent(new view.window.Event("change", { bubbles: true }));
  assert.equal(view.byId("record-row-39")?.getAttribute("aria-current"), "true");
  assert.equal(view.byId("record-row-24"), null);
  assert.equal(view.requests("row").length, 1, "changing page size keeps the current record");
  assert.match(recordField(view, 0).textContent, /9007199254740993/);
  const plain = recordField(view, 1).querySelector("pre.record-plain");
  assert.equal(plain.textContent, prose);
  assert.equal(plain.childElementCount, 0);
  clickFieldButton(recordField(view, 1), "Copy " + unsafe);
  assert.deepEqual(view.last(), { type: "copy", text: prose });
  assert.match(recordField(view, 2).textContent, /ready/);
  assert.equal(view.document.querySelector('img[src="x"]'), null);
  clickFieldButton(recordField(view, 0), "Copy id");
  assert.deepEqual(view.last(), { type: "copy", text: exact });
});

test("browses generic Records lazily and previews each value by content", t => {
  const view = createViewer(t);
  const fields = [
    { name: "serial", type: "INT64", nullable: false, averageBytes: 8 },
    { name: "remarks", type: "STRING", nullable: false, averageBytes: 32 },
    { name: "packet", type: "STRING", nullable: false, averageBytes: 70_000 },
    { name: "artifact", type: "BYTE_ARRAY", nullable: false, averageBytes: 10_000 },
    { name: "trace", type: "STRING", nullable: false, averageBytes: 50 },
    { name: "journal", type: "STRING", nullable: false, averageBytes: 90_000 },
    { name: "appendix", type: "STRING", nullable: false, averageBytes: 5_000 },
  ];
  const pngBytes = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ncAAAAASUVORK5CYII=";
  const initialPage = view.open({ rows: 54, columns: fields });
  assert.equal(view.byId("data-tab").getAttribute("aria-selected"), "true");
  assert.deepEqual(initialPage.columns, [0, 1, 4], "the default table skips heavy values regardless of their names");

  view.click("record-tab");
  assert.equal(view.byId("record-panel").hidden, false);
  assert.equal(view.last().index, 0);
  view.click("next-page");
  const earlier = view.requests("row").at(-1);
  assert.equal(earlier.index, 50);
  view.click("record-row-51");
  const previous = view.requests("row").at(-1);
  assert.equal(previous.index, 51);
  assert.equal(view.requests("page").length, 1, "record rail navigation does not fetch table data");

  const recordContent = view.byId("record-content");
  const binary = { value: { kind: "binary", text: "89 50 4e 47" }, imageCount: 1 };
  replyRow(view, earlier, [{ value: { kind: "text", text: "stale record" } }, binary]);
  assert.doesNotMatch(recordContent.textContent, /stale record/);
  assert.equal(view.requests("images").length, 0, "stale replies do not trigger image reads");

  replyRow(view, previous, [
    { value: { kind: "number", text: "52" } },
    { value: { kind: "text", text: "previous record" } },
    { value: { kind: "null", text: "" } },
    binary,
    { value: { kind: "null", text: "" } },
    { value: { kind: "null", text: "" } },
    { value: { kind: "null", text: "" } },
  ]);
  const previousImages = view.requests("images").at(-1);
  assert.equal(previousImages.index, 51);
  view.click("record-row-52");
  const current = view.requests("row").at(-1);
  assert.equal(current.index, 52);

  function replyImages(request) {
    view.deliver({
      type: "images", requestId: request.requestId, index: request.index,
      fields: [{ column: 3, omitted: 0, previews: [{ mime: "image/png", base64: pngBytes }] }],
    });
  }

  replyImages(previousImages);
  assert.equal(recordContent.querySelector("img[src]"), null);

  const fencedBody = '{"status":"ready","attempt":2}';
  const remarks = [
    "Inspect the `status` field.", "", "```json", fencedBody, "```", "", unsafe,
  ].join("\n");
  const firstPacket = '{"source":"first packet part",\n'.padEnd(32_768, " ");
  const lastPacket = '"score":9007199254740993,"message":"second packet part"}';
  const journal = "Unrelated first journal part\n".padEnd(32_768, "z");
  const journalContinuation = 'Journal part 2\n\n~~~json\n{"state":true}\n~~~';
  const trace = '{"kind":"demo","score":1}\n{"kind":"demo","score":2}\n';
  const fullAppendix = '\n            {"notes":"Exact appendix","line":"Second line."}\n';
  replyRow(view, current, [
    { value: { kind: "number", text: "53" } },
    { value: { kind: "text", text: remarks } },
    { value: { kind: "text", text: firstPacket, truncated: true }, textLength: firstPacket.length + lastPacket.length },
    binary,
    { value: { kind: "text", text: trace } },
    { value: { kind: "text", text: journal, truncated: true }, textLength: journal.length + journalContinuation.length },
    { value: { kind: "text", text: fullAppendix.slice(0, 8), truncated: true }, textLength: fullAppendix.length },
  ]);
  const renderText = recordContent.querySelector(".record-render-toggle");
  assert.equal(renderText.getAttribute("aria-pressed"), "true");
  const code = recordField(view, 1);
  assert.equal(code.querySelector("code.record-inline-code").textContent, "status");
  const fence = code.querySelector("pre.record-code-block > code");
  assert.equal(fence.textContent.trimEnd(), fencedBody);
  assert.equal(fence.querySelector(".json-key").textContent, '"status"');
  assert.match(code.textContent, /img src=/);
  assert.equal(recordContent.querySelector("img[src]"), null, "stored HTML remains inert");
  clickFieldButton(code, "Copy remarks");
  assert.deepEqual(view.last(), { type: "copy", text: remarks });

  const lines = recordField(view, 4).querySelector(".record-json");
  assert.equal(lines.textContent, trace);
  assert.deepEqual([...lines.querySelectorAll(".json-number")].map(token => token.textContent), ["1", "2"]);

  const currentImages = view.requests("images").at(-1);
  assert.equal(currentImages.index, 52);
  replyImages(currentImages);
  const images = [...recordContent.querySelectorAll("img[src]")];
  assert.equal(images.length, 1);
  assert.equal(images[0].closest("[data-column]").dataset.column, "3");
  assert.equal(images[0].getAttribute("src"), "data:image/png;base64," + pngBytes);

  clickFieldButton(recordField(view, 2), "Next part");
  const packetRequest = view.requests("text").at(-1);
  assert.equal(packetRequest.index, 52);
  assert.equal(packetRequest.column, 2);
  assert.equal(packetRequest.page, 1);
  clickFieldButton(recordField(view, 5), "Next part");
  const journalRequest = view.requests("text").at(-1);
  assert.equal(journalRequest.column, 5);
  assert.equal(journalRequest.page, 1);
  view.deliver({
    type: "text", requestId: packetRequest.requestId, index: 52, column: 2, page: 1, text: lastPacket,
  });
  const continuation = recordField(view, 2).querySelector(".record-json");
  assert.equal(continuation.textContent, lastPacket);
  assert.equal(continuation.querySelector(".json-key").textContent, '"score"');
  assert.equal(continuation.querySelector(".json-number").textContent, "9007199254740993");
  assert.match(recordField(view, 5).textContent, /Unrelated first journal part/);
  view.deliver({
    type: "text", requestId: journalRequest.requestId, index: 52, column: 5, page: 1, text: journalContinuation,
  });
  assert.equal(recordField(view, 5).querySelector(".record-code-block .json-literal").textContent, "true");
  clickFieldButton(recordField(view, 5), "Copy this part");
  assert.deepEqual(view.last(), { type: "copy", text: journalContinuation });
  assert.equal(continuation.textContent, lastPacket, "the other field keeps its own page");
  clickFieldButton(recordField(view, 2), "Copy this part");
  assert.deepEqual(view.last(), { type: "copy", text: lastPacket });

  renderText.click();
  assert.equal(renderText.getAttribute("aria-pressed"), "false");
  const rawRemarks = code.querySelector("pre.record-plain");
  assert.equal(rawRemarks.textContent, remarks);
  assert.equal(rawRemarks.childElementCount, 0);
  assert.equal(recordField(view, 2).querySelector("pre.record-plain").textContent, lastPacket);
  assert.equal(recordField(view, 2).querySelector("input").value, "2");
  assert.equal(view.requests("text").length, 2, "switching format does not fetch text again");
  clickFieldButton(code, "Copy remarks");
  assert.deepEqual(view.last(), { type: "copy", text: remarks });

  const appendix = recordField(view, 6);
  assert.doesNotMatch(appendix.textContent, /Second line/);
  const openAppendix = [...appendix.querySelectorAll("button")].find(button => button.textContent === "Open full text");
  openAppendix.focus();
  clickFieldButton(appendix, "Open full text");
  assert.equal(view.document.activeElement, openAppendix);
  const appendixRequest = view.requests("text").at(-1);
  assert.equal(appendixRequest.column, 6);
  assert.equal(appendixRequest.page, 0);
  view.deliver({
    type: "text", requestId: appendixRequest.requestId, index: 52, column: 6, page: 0, text: fullAppendix,
  });
  assert.equal(appendix.querySelector("pre.record-plain").textContent, fullAppendix);
  assert.equal(view.document.activeElement.getAttribute("aria-label"), "Copy this part");
  renderText.click();
  assert.equal(renderText.getAttribute("aria-pressed"), "true");
  assert.equal(recordField(view, 2).querySelector(".record-json").textContent, lastPacket);
  assert.equal(appendix.querySelector(".record-json").textContent, fullAppendix);
  assert.equal(appendix.querySelector(".json-key").textContent, '"notes"');
  assert.equal(view.document.activeElement.getAttribute("aria-label"), "Copy this part");
  clickFieldButton(appendix, "Copy this part");
  assert.deepEqual(view.last(), { type: "copy", text: fullAppendix });
});
