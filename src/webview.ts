import {
  defaultPageSize, maxVisibleColumns, pageSizes,
  type Cell, type ColumnSchema, type FileInfo, type ViewerReply, type ViewerRequest,
} from "./protocol";
import { createCellHover } from "./cellHover";
import { createRecordView } from "./recordView";

type Mode = "data" | "records" | "schema";
type DataPhase = "ready" | "loading" | "error";

type ViewerState = {
  columns: number[];
  pageSize: number;
  start: number;
  mode: Mode;
  record?: number;
};

declare function acquireVsCodeApi(): {
  postMessage(message: ViewerRequest): void;
  getState(): ViewerState | undefined;
  setState(state: ViewerState): void;
};

const vscode = acquireVsCodeApi();
const count = new Intl.NumberFormat();

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const ui = {
  filename: byId("file-name"),
  summary: byId("summary"),
  toolbar: byId("toolbar"),
  recordTab: byId<HTMLButtonElement>("record-tab"),
  recordPanel: byId("record-panel"),
  recordList: byId("record-list"),
  recordContent: byId("record-content"),
  dataTab: byId<HTMLButtonElement>("data-tab"),
  schemaTab: byId<HTMLButtonElement>("schema-tab"),
  dataActions: byId("data-actions"),
  dataPanel: byId("data-panel"),
  dataScroll: byId("data-scroll"),
  dataMessage: byId("data-message"),
  dataTitle: byId("data-title"),
  dataDescription: byId("data-description"),
  dataSpinner: byId("data-spinner"),
  dataRetry: byId<HTMLButtonElement>("data-retry"),
  dataTable: byId("data-table"),
  dataHead: byId("data-head"),
  dataBody: byId<HTMLTableSectionElement>("data-body"),
  schemaPanel: byId("schema-panel"),
  schemaSummary: byId("schema-summary"),
  schemaBody: byId("schema-body"),
  columnsButton: byId<HTMLButtonElement>("columns-button"),
  columnCount: byId("column-count"),
  columnPopover: byId("columns-popover"),
  columnSearch: byId<HTMLInputElement>("column-search"),
  columnsAll: byId<HTMLButtonElement>("columns-all"),
  columnsNone: byId<HTMLButtonElement>("columns-none"),
  columnOptions: byId("column-options"),
  columnsEmpty: byId("columns-empty"),
  columnLimit: byId("column-limit"),
  columnsApply: byId<HTMLButtonElement>("columns-apply"),
  pagination: byId("pagination"),
  pageStatus: byId("page-status"),
  pageSize: byId<HTMLSelectElement>("page-size"),
  previousPage: byId<HTMLButtonElement>("previous-page"),
  nextPage: byId<HTMLButtonElement>("next-page"),
  jumpForm: byId<HTMLFormElement>("jump-form"),
  jumpRow: byId<HTMLInputElement>("jump-row"),
};

const tabs = [
  { mode: "data", button: ui.dataTab, panel: ui.dataPanel },
  { mode: "records", button: ui.recordTab, panel: ui.recordPanel },
  { mode: "schema", button: ui.schemaTab, panel: ui.schemaPanel },
] as const;
const recordView = createRecordView(ui.recordContent, text => vscode.postMessage({ type: "copy", text }), requestText);
const textRequests = new Map<number, number>();

let file: FileInfo | undefined;
let mode: Mode = "data";
let schemaRendered = false;
let selected = new Set<number>();
let draft = new Set<number>();
let start = 0;
let pageSize = defaultPageSize;
let nextRequestId = 0;
let dataRequestId = 0;
let dataStart: number | undefined;
let dataPhase: DataPhase = "ready";
let visibleData: { start: number; length: number } | undefined;
let recordStart: number | undefined;
let rowRequestId = 0;
let imageRequestId = 0;
let openedRecord: number | undefined;
let scrollToRow: number | undefined;

const cellHover = createCellHover(ui.dataBody, byId("cell-hover"), (index, column) => {
  const requestId = ++nextRequestId;
  vscode.postMessage({ type: "cell", requestId, index, column });
  return requestId;
}, requestId => vscode.postMessage({ type: "cancelCell", requestId }));

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function formatBytes(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return `${unit ? bytes.toLocaleString(undefined, {maximumFractionDigits: 1}) : count.format(bytes)} ${units[unit]}`;
}

function rowLabel(index: number): string {
  return count.format(index + 1);
}

function updateColumnCount(): void {
  if (file) ui.columnCount.textContent = `${count.format(selected.size)}/${count.format(file.columns.length)}`;
}

function updatePagination(): void {
  if (!file || mode === "schema") return;
  const rows = file.rows;
  const shown = mode === "data" ? visibleData : undefined;
  const phase = mode === "data" ? dataPhase : "ready";
  const requested = rowLabel(start) + "–" + count.format(Math.min(start + pageSize, rows));
  const shownRange = shown && (rowLabel(shown.start) + "–" + count.format(shown.start + shown.length));
  const retained = shownRange ? ` · Showing ${shownRange}` : "";
  if (!rows) ui.pageStatus.textContent = "0 rows";
  else if (phase === "loading") {
    ui.pageStatus.textContent = `Loading rows ${requested}…` + retained;
  } else if (phase === "error") ui.pageStatus.textContent = `Rows ${requested} unavailable` + retained;
  else ui.pageStatus.textContent = `Rows ${shownRange ?? requested} of ${count.format(rows)}`;
  ui.previousPage.disabled = start === 0;
  ui.nextPage.disabled = start + pageSize >= rows;
  ui.jumpRow.disabled = rows === 0;
  ui.jumpRow.max = String(rows);
  ui.jumpForm.querySelector("button")!.disabled = rows === 0;
}

function showDataMessage(title: string, description = "", state?: "loading" | "error", retry = false, retainTable = false): void {
  ui.dataTable.hidden = !retainTable;
  ui.dataMessage.hidden = false;
  ui.dataMessage.classList.toggle("page-notice", retainTable);
  ui.dataMessage.dataset.error = String(state === "error");
  ui.dataTitle.textContent = title;
  ui.dataDescription.textContent = description;
  ui.dataSpinner.hidden = state !== "loading";
  ui.dataRetry.hidden = !retry;
  ui.dataScroll.setAttribute("aria-busy", String(state === "loading"));
}

function saveState(): void {
  if (file) vscode.setState({ columns: [...selected], pageSize, start, mode, record: openedRecord });
}

function pageStart(index: number): number {
  return Math.floor(index / pageSize) * pageSize;
}

function clampPage(rows: number, newStart: number): number {
  return Math.min(Math.max(0, newStart), pageStart(Math.max(0, rows - 1)));
}

function navigate(index: number, jump = false): void {
  if (!file || mode === "schema") return;
  start = clampPage(file.rows, pageStart(index));
  if (mode === "records") {
    renderRecordPage(index, jump);
    updatePagination();
  } else requestDataPage(jump ? index : undefined);
  saveState();
}

function requestDataPage(jump?: number): void {
  if (!file) return;
  cellHover.dismiss();
  dataStart = start;
  dataRequestId = ++nextRequestId;
  dataPhase = "ready";
  scrollToRow = jump;
  const columns = [...selected].sort((a, b) => a - b);
  if (!file.rows || !file.columns.length) {
    const message = file.rows ? "This file has no columns." : "This file has no rows.";
    visibleData = undefined;
    showDataMessage(message, "Open Schema to inspect its fields.");
  } else if (!columns.length) {
    visibleData = undefined;
    showDataMessage("No columns selected.", "Choose the fields to read from Columns.");
  } else {
    dataPhase = "loading";
    if (ui.dataTable.hidden) showDataMessage("Reading rows…", "", "loading");
    else {
      ui.dataMessage.hidden = true;
      ui.dataScroll.setAttribute("aria-busy", "true");
    }
    vscode.postMessage({ type: "page", requestId: dataRequestId, start, limit: pageSize, columns });
  }
  updatePagination();
}

function cellText(cell: Cell): HTMLElement {
  const label = cell.kind === "null" ? "NULL" : cell.kind === "text" && !cell.text ? '""' : cell.text;
  const node = element("span", label + (cell.truncated ? "…" : ""), "cell-text");
  node.dataset.kind = cell.kind;
  return node;
}

function rowButton(index: number): HTMLButtonElement | undefined {
  return (document.getElementById("show-row-" + index) as HTMLButtonElement | null) ?? undefined;
}

function showPage(message: Extract<ViewerReply, {type: "page"}>): void {
  if (!file || message.requestId !== dataRequestId) return;
  cellHover.dismiss();
  dataPhase = "ready";
  visibleData = message.rows.length ? { start: message.start, length: message.rows.length } : undefined;
  updatePagination();
  if (!message.rows.length) {
    showDataMessage("No rows on this page.");
    return;
  }

  const headings = element("tr");
  const rowHeading = element("th", "#", "row-number");
  rowHeading.scope = "col";
  rowHeading.setAttribute("aria-label", "Row number");
  headings.append(rowHeading);
  for (const columnIndex of message.columns) {
    const column = file.columns[columnIndex];
    const title = element("th");
    title.scope = "col";
    title.title = `${column.name} · ${column.type}`;
    title.append(element("span", column.name, "column-name"), element("span", column.type, "column-type"));
    headings.append(title);
  }
  ui.dataHead.replaceChildren(headings);

  const body = document.createDocumentFragment();
  for (const [offset, values] of message.rows.entries()) {
    const index = message.start + offset;
    const row = element("tr");
    const number = element("th", undefined, "row-number");
    number.scope = "row";
    const open = element("button", rowLabel(index), "row-open");
    open.id = "show-row-" + index;
    open.type = "button";
    open.setAttribute("aria-label", "Inspect row " + rowLabel(index));
    open.title = "Inspect row " + rowLabel(index);
    open.addEventListener("click", () => {
      start = pageStart(index);
      setMode("records", false, index);
    });
    number.append(open);
    row.append(number);
    for (const [position, value] of values.entries()) {
      const td = element("td");
      const column = message.columns[position];
      cellHover.bind(td, { index, column, label: file.columns[column].name, row: rowLabel(index), value });
      td.append(cellText(value));
      row.append(td);
    }
    body.append(row);
  }
  ui.dataBody.replaceChildren(body);
  ui.dataMessage.hidden = true;
  ui.dataTable.hidden = false;
  ui.dataScroll.setAttribute("aria-busy", "false");
  ui.dataScroll.scrollTop = 0;
  if (scrollToRow !== undefined && mode === "data") {
    const target = rowButton(scrollToRow);
    target?.scrollIntoView({block: "nearest"});
    target?.focus({preventScroll: true});
  }
  scrollToRow = undefined;
}

function recordButton(index: number): HTMLButtonElement | undefined {
  return (document.getElementById("record-row-" + index) as HTMLButtonElement | null) ?? undefined;
}

function openRecord(index: number, focus = false): void {
  if (openedRecord !== undefined) {
    const previous = recordButton(openedRecord);
    previous?.removeAttribute("aria-current");
    if (previous) previous.tabIndex = -1;
  }
  const button = recordButton(index);
  if (button) {
    button.setAttribute("aria-current", "true");
    button.tabIndex = 0;
    button.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (focus) button.focus({ preventScroll: true });
  }
  if (openedRecord === index && rowRequestId) return;

  openedRecord = index;
  rowRequestId = ++nextRequestId;
  imageRequestId = 0;
  textRequests.clear();
  recordView.showLoading(index);
  saveState();
  vscode.postMessage({ type: "row", requestId: rowRequestId, index });
}

function renderRecordPage(target?: number, focus = false): void {
  if (!file) return;
  if (!file.rows) {
    ui.recordList.replaceChildren();
    recordView.showEmpty("This file has no rows.");
    return;
  }
  const end = Math.min(start + pageSize, file.rows);
  if (recordStart !== start) {
    recordStart = start;
    const list = document.createDocumentFragment();
    for (let index = start; index < end; index++) {
      const button = element("button", "Row " + rowLabel(index), "record-row");
      button.type = "button";
      button.id = "record-row-" + index;
      button.tabIndex = -1;
      button.addEventListener("click", () => openRecord(index));
      list.append(button);
    }
    ui.recordList.replaceChildren(list);
    ui.recordList.scrollTop = 0;
    ui.recordList.scrollLeft = 0;
  }
  const record = target ?? openedRecord;
  const index = record !== undefined && record >= start && record < end ? record : start;
  openRecord(index, focus);
}

function requestText(column: number, page: number): void {
  if (openedRecord === undefined) return;
  const requestId = ++nextRequestId;
  textRequests.set(column, requestId);
  vscode.postMessage({ type: "text", requestId, index: openedRecord, column, page });
}

function showRecord(message: Extract<ViewerReply, {type: "row"}>): void {
  if (!file || message.requestId !== rowRequestId || message.index !== openedRecord) return;
  recordView.showRecord(message.index, file.columns, message.fields);
  if (message.fields.some(field => (field.imageCount ?? 0) > 0)) {
    imageRequestId = ++nextRequestId;
    vscode.postMessage({ type: "images", requestId: imageRequestId, index: message.index });
  }
}

function setMode(next: Mode, focus = false, recordTarget?: number): void {
  cellHover.dismiss();
  mode = next;
  for (const tab of tabs) {
    const active = tab.mode === next;
    tab.button.setAttribute("aria-selected", String(active));
    tab.button.tabIndex = active ? 0 : -1;
    tab.panel.hidden = !active;
    if (focus && active) tab.button.focus();
  }
  ui.dataActions.hidden = next !== "data";
  ui.pagination.hidden = next === "schema" || !file;
  closeColumns();
  switch (next) {
    case "schema": renderSchema(); break;
    case "records": renderRecordPage(recordTarget, recordTarget !== undefined); break;
    case "data": if (dataStart !== start) requestDataPage(); break;
  }
  updatePagination();
  saveState();
}

function renderSchema(): void {
  if (!file || schemaRendered) return;
  schemaRendered = true;
  ui.schemaSummary.textContent = file.codecs.length ? "Compression: " + file.codecs.join(", ") : "";
  const rows = document.createDocumentFragment();

  function appendFields(fields: ColumnSchema[], depth: number): void {
    for (const field of fields) {
      const row = element("tr");
      const label = element("td");
      if (depth) {
        const indent = element("span", "\u00a0\u00a0".repeat(depth) + "↳ ");
        indent.setAttribute("aria-hidden", "true");
        label.append(indent);
      }
      label.append(field.name);
      row.append(label, element("td", field.type), element("td", field.nullable ? "Yes" : "No"));
      rows.append(row);
      if (field.children) appendFields(field.children, depth + 1);
    }
  }

  appendFields(file.columns, 0);
  ui.schemaBody.replaceChildren(rows);
}

function openColumns(): void {
  if (!file) return;
  cellHover.dismiss();
  draft = new Set(selected);
  ui.columnPopover.hidden = false;
  ui.columnsButton.setAttribute("aria-expanded", "true");
  ui.columnSearch.value = "";
  renderColumnOptions();
  ui.columnSearch.focus();
}

function closeColumns(returnFocus = false): void {
  if (ui.columnPopover.hidden) return;
  ui.columnPopover.hidden = true;
  ui.columnsButton.setAttribute("aria-expanded", "false");
  if (returnFocus) ui.columnsButton.focus();
}

function updateColumnOptions(): void {
  if (!file) return;
  const limit = Math.min(file.columns.length, maxVisibleColumns);
  const atLimit = draft.size >= limit;
  for (const checkbox of ui.columnOptions.querySelectorAll<HTMLInputElement>("input")) {
    checkbox.disabled = atLimit && !checkbox.checked;
  }
  ui.columnsAll.disabled = atLimit && [...draft].every(index => index < limit);
  ui.columnsNone.disabled = !draft.size;
  ui.columnLimit.textContent = limit < file.columns.length
    ? `${draft.size} of ${limit} display slots`
    : `${draft.size} selected`;
}

function renderColumnOptions(): void {
  if (!file) return;
  const query = ui.columnSearch.value.trim().toLowerCase();
  const list = document.createDocumentFragment();
  for (const [index, column] of file.columns.entries()) {
    if (query && !column.name.toLowerCase().includes(query)) continue;
    const option = element("label", undefined, "column-option");
    const check = element("input");
    check.type = "checkbox";
    check.checked = draft.has(index);
    check.addEventListener("change", () => {
      if (check.checked) draft.add(index);
      else draft.delete(index);
      updateColumnOptions();
    });
    const name = element("span", column.name, "option-name");
    name.title = column.name;
    option.append(check, name, element("span", column.type, "option-type"));
    list.append(option);
  }
  ui.columnsEmpty.hidden = !!list.childElementCount;
  ui.columnOptions.replaceChildren(list);
  updateColumnOptions();
}

function applyColumns(): void {
  const before = selected;
  selected = draft;
  updateColumnCount();
  closeColumns(true);
  if (before.size !== selected.size || [...before].some(index => !selected.has(index))) {
    requestDataPage();
    saveState();
  }
}

function initialize(info: FileInfo): void {
  file = info;
  const saved = vscode.getState();
  pageSize = saved && pageSizes.includes(saved.pageSize) ? saved.pageSize : defaultPageSize;
  ui.pageSize.value = String(pageSize);
  const restoredStart = saved && Number.isSafeInteger(saved.start) ? saved.start : 0;
  start = clampPage(info.rows, pageStart(restoredStart));
  dataStart = recordStart = undefined;
  dataRequestId = rowRequestId = imageRequestId = 0;
  textRequests.clear();
  visibleData = undefined;
  schemaRendered = false;
  openedRecord = typeof saved?.record === "number" && Number.isSafeInteger(saved.record) ? saved.record : undefined;
  const columns = Array.isArray(saved?.columns)
    ? saved.columns.filter(index => Number.isInteger(index) && index >= 0 && index < info.columns.length)
    : info.columns.flatMap((column, index) => (column.averageBytes ?? 0) <= 4096 ? [index] : []).slice(0, 12);
  selected = new Set([...new Set(columns)].slice(0, maxVisibleColumns));
  ui.filename.textContent = info.name;
  ui.filename.title = info.name;
  ui.summary.textContent = [
    `${count.format(info.rows)} ${info.rows === 1 ? "row" : "rows"}`,
    `${count.format(info.columns.length)} ${info.columns.length === 1 ? "column" : "columns"}`,
    `${count.format(info.rowGroups)} row ${info.rowGroups === 1 ? "group" : "groups"}`,
    formatBytes(info.bytes),
  ].join(" · ");
  ui.toolbar.hidden = false;
  const limit = Math.min(info.columns.length, maxVisibleColumns);
  ui.columnsAll.textContent = limit < info.columns.length ? "Select first " + limit : "Select all";
  updateColumnCount();
  setMode(saved?.mode === "schema" || saved?.mode === "records" ? saved.mode : "data");
}

for (const tab of tabs) tab.button.addEventListener("click", () => setMode(tab.mode));
ui.toolbar.querySelector('[role="tablist"]')!.addEventListener("keydown", event => {
  const key = (event as KeyboardEvent).key;
  const visible = tabs.filter(tab => !tab.button.hidden);
  const index = visible.findIndex(tab => tab.mode === mode);
  let target: number;
  if (key === "ArrowRight") target = (index + 1) % visible.length;
  else if (key === "ArrowLeft") target = (index + visible.length - 1) % visible.length;
  else if (key === "Home") target = 0;
  else if (key === "End") target = visible.length - 1;
  else return;
  event.preventDefault();
  setMode(visible[target].mode, true);
});
ui.recordList.addEventListener("keydown", event => {
  if (openedRecord === undefined || !(event.target instanceof HTMLButtonElement)) return;
  const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1
    : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
  if (step && recordButton(openedRecord + step)) {
    event.preventDefault();
    openRecord(openedRecord + step, true);
  }
});
ui.previousPage.addEventListener("click", () => navigate(start - pageSize));
ui.nextPage.addEventListener("click", () => navigate(start + pageSize));
ui.pageSize.addEventListener("change", () => {
  pageSize = Number(ui.pageSize.value);
  dataStart = recordStart = undefined;
  dataRequestId = 0;
  navigate(mode === "records" ? openedRecord ?? start : start);
});
ui.jumpForm.addEventListener("submit", event => {
  event.preventDefault();
  if (!file || !ui.jumpRow.validity.valid) return;
  const index = ui.jumpRow.valueAsNumber - 1;
  if (mode === "data" && pageStart(index) === start) {
    if (dataPhase === "loading") {
      scrollToRow = index;
      return;
    }
    const target = !ui.dataTable.hidden && rowButton(index);
    if (target) {
      target.scrollIntoView({ block: "nearest" });
      target.focus({ preventScroll: true });
      return;
    }
  }
  navigate(index, true);
});
ui.dataRetry.addEventListener("click", () => requestDataPage(scrollToRow));
ui.dataScroll.addEventListener("scroll", cellHover.dismiss);
window.addEventListener("blur", cellHover.dismiss);
window.addEventListener("resize", cellHover.dismiss);
ui.columnsButton.addEventListener("click", () => ui.columnPopover.hidden ? openColumns() : closeColumns(true));
ui.columnSearch.addEventListener("input", renderColumnOptions);
ui.columnsAll.addEventListener("click", () => {
  if (!file) return;
  draft = new Set(Array.from({length: Math.min(file.columns.length, maxVisibleColumns)}, (_, index) => index));
  renderColumnOptions();
});
ui.columnsNone.addEventListener("click", () => {
  draft.clear();
  renderColumnOptions();
});
ui.columnsApply.addEventListener("click", applyColumns);
document.addEventListener("click", event => {
  if (!(event.target instanceof Node) || ui.columnsButton.contains(event.target) || ui.columnPopover.contains(event.target)) return;
  closeColumns();
});
document.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  cellHover.dismiss();
  if (!ui.columnPopover.hidden) closeColumns(true);
});

window.addEventListener("message", (event: MessageEvent<ViewerReply>) => {
  const message = event.data;
  switch (message.type) {
    case "metadata":
      initialize(message.file);
      break;
    case "page":
      showPage(message);
      break;
    case "cell":
      cellHover.showDetail(message.requestId, message.value);
      break;
    case "row":
      showRecord(message);
      break;
    case "images":
      if (message.requestId === imageRequestId && message.index === openedRecord) {
        recordView.showImages(message.fields);
      }
      break;
    case "text":
      if (message.index === openedRecord && textRequests.get(message.column) === message.requestId) {
        textRequests.delete(message.column);
        recordView.showText(message.column, message.page, message.text);
      }
      break;
    case "copied":
      if (mode === "records") recordView.showCopied(message.message);
      break;
    case "error":
      if (message.requestId === undefined) {
        file = undefined;
        dataRequestId = rowRequestId = imageRequestId = 0;
        textRequests.clear();
        setMode("data");
        ui.toolbar.hidden = true;
        showDataMessage("Could not open file.", message.message, "error");
      } else if (message.operation === "cell") {
        cellHover.showError(message.requestId);
      } else if (message.operation === "page" && message.requestId === dataRequestId) {
        dataPhase = "error";
        showDataMessage("Could not read rows.", message.message, "error", true, !ui.dataTable.hidden);
        updatePagination();
      } else if (message.operation === "row" && message.requestId === rowRequestId) {
        rowRequestId = 0;
        recordView.showError(message.message);
      } else if (message.operation === "images" && message.requestId === imageRequestId) {
        recordView.showImageError(message.message);
      } else if (message.operation === "text") {
        for (const [column, requestId] of textRequests) {
          if (requestId !== message.requestId) continue;
          textRequests.delete(column);
          recordView.showTextError(column, message.message);
          break;
        }
      }
      break;
  }
});

vscode.postMessage({ type: "ready" });
