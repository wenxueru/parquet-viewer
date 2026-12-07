import type { Cell } from "./protocol";
import { highlightJson, looksLikeJson } from "./valueFormatting";

type TableCell = {
  index: number;
  column: number;
  label: string;
  row: string;
  value: Cell;
  detail?: Cell;
};

const showDelay = 350;
const leaveDelay = 160;
const edge = 8;

export function createCellHover(
  table: HTMLTableSectionElement,
  popup: HTMLElement,
  request: (index: number, column: number) => number,
  cancel: (requestId: number) => void,
) {
  const cells = new WeakMap<HTMLTableCellElement, TableCell>();
  const heading = popup.querySelector("strong")!;
  const row = popup.querySelector("span")!;
  const contents = popup.querySelector("pre")!;
  const status = popup.querySelector("p")!;
  let active: { anchor: HTMLTableCellElement; cell: TableCell; requestId?: number } | undefined;
  let showTimer: number | undefined;
  let leaveTimer: number | undefined;

  function dismiss(): void {
    window.clearTimeout(showTimer);
    window.clearTimeout(leaveTimer);
    if (active?.requestId !== undefined) cancel(active.requestId);
    active?.anchor.removeAttribute("aria-describedby");
    active = undefined;
    popup.hidden = true;
  }

  function place(): void {
    if (!active) return;
    const anchor = active.anchor.getBoundingClientRect();
    const above = anchor.top - edge;
    const below = window.innerHeight - anchor.bottom - edge;
    // Keep the popup attached to the same edge while the preview loads.
    const placeAbove = above > below;
    popup.style.top = placeAbove ? "" : anchor.bottom + "px";
    popup.style.bottom = placeAbove ? window.innerHeight - anchor.top + "px" : "";
    popup.style.maxHeight = Math.max(above, below) + "px";
    const width = popup.offsetWidth;
    popup.style.left = Math.max(edge, Math.min(anchor.left, window.innerWidth - width - edge)) + "px";
  }

  function render(value: Cell, message = value.truncated ? "Preview · See the full record via its row number." : ""): void {
    const text = value.kind === "null" ? "NULL" : value.kind === "text" && !value.text ? '""' : value.text;
    if (value.kind === "nested" || (value.kind === "text" && looksLikeJson(text))) highlightJson(contents, text);
    else contents.textContent = text;
    contents.scrollTop = 0;
    status.textContent = message;
    status.hidden = !message;
    place();
  }

  function show(): void {
    if (!active?.anchor.isConnected) return;
    const { anchor, cell } = active;
    heading.textContent = cell.label;
    heading.title = cell.label;
    row.textContent = "Row " + cell.row;
    popup.hidden = false;
    anchor.setAttribute("aria-describedby", popup.id);
    if (!cell.detail && (cell.value.truncated || cell.value.kind === "nested")) {
      render(cell.value, "Loading cell…");
      active.requestId = request(cell.index, cell.column);
    } else {
      render(cell.detail ?? cell.value);
    }
  }

  function cellAt(target: EventTarget | null): HTMLTableCellElement | null {
    return target instanceof Element ? target.closest("td") : null;
  }

  function leave(): void {
    if (popup.hidden) dismiss();
    else {
      window.clearTimeout(leaveTimer);
      leaveTimer = window.setTimeout(dismiss, leaveDelay);
    }
  }

  table.addEventListener("pointerover", event => {
    if (event.pointerType === "touch") return;
    const anchor = cellAt(event.target);
    if (!anchor || anchor === cellAt(event.relatedTarget)) return;
    const cell = cells.get(anchor);
    if (!cell) return;
    if (active?.anchor === anchor) {
      window.clearTimeout(leaveTimer);
      return;
    }
    dismiss();
    active = { anchor, cell };
    showTimer = window.setTimeout(show, showDelay);
  });
  table.addEventListener("pointerout", event => {
    const anchor = cellAt(event.target);
    if (active && anchor === active.anchor && anchor !== cellAt(event.relatedTarget)) leave();
  });
  popup.addEventListener("pointerenter", () => window.clearTimeout(leaveTimer));
  popup.addEventListener("pointerleave", leave);

  return {
    bind(anchor: HTMLTableCellElement, cell: TableCell): void { cells.set(anchor, cell); },
    dismiss,
    showDetail(requestId: number, value: Cell): void {
      if (active?.requestId !== requestId) return;
      active.requestId = undefined;
      active.cell.detail = value;
      render(value);
    },
    showError(requestId: number): void {
      if (active?.requestId !== requestId) return;
      active.requestId = undefined;
      render(active.cell.value, "Cell detail unavailable. Open the record via its row number.");
    },
  };
}
