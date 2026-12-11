import { formatCode, highlightJson, looksLikeJson } from "./valueFormatting";
import { textPageSize, type Cell, type ColumnSchema, type FieldImages, type ImagePreview, type RecordField } from "./protocol";

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

type TextFormat = "plain" | "code" | "json";

function textFormat(cell: Cell): TextFormat {
  if (cell.kind !== "text" && cell.kind !== "nested") return "plain";
  if (looksLikeJson(cell.text)) return "json";
  return cell.kind === "text" && /[`~]/.test(cell.text) ? "code" : "plain";
}

function valueElement(cell: Cell, format: TextFormat): HTMLElement {
  const value = format === "json" ? element("pre", "record-value record-json")
    : cell.kind !== "text" ? element("div", "record-value record-structured")
    : format === "plain" ? element("pre", "record-value record-plain")
    : element("div", "record-value");
  if (cell.kind === "null" || !cell.text) {
    value.classList.add("record-empty-value");
    value.textContent = cell.kind === "null" ? "NULL" : "Empty";
  } else if (format === "json") highlightJson(value, cell.text);
  else if (format === "code") formatCode(value, cell.text);
  else value.textContent = cell.text;
  return value;
}

export function createRecordView(
  root: HTMLElement,
  copy: (text: string) => void,
  requestText: (column: number, page: number) => void,
) {
  const count = new Intl.NumberFormat();
  const media = new Map<number, { gallery: HTMLElement; status: HTMLElement }>();
  const pagers = new Map<number, ReturnType<typeof pagedField>>();
  const refreshTextViews: (() => void)[] = [];
  let renderText = true;
  let copyStatus: HTMLElement | undefined;
  let imageDialog: ReturnType<typeof createImageDialog> | undefined;

  function reset(...contents: HTMLElement[]): void {
    media.clear();
    pagers.clear();
    refreshTextViews.length = 0;
    copyStatus = undefined;
    imageDialog = undefined;
    root.replaceChildren(...contents);
    root.scrollTop = 0;
  }

  function textView(value: Cell, format: TextFormat) {
    let node = valueElement(value, renderText ? format : "plain");

    function render(): void {
      const replacement = valueElement(value, renderText ? format : "plain");
      node.replaceWith(replacement);
      node = replacement;
    }

    refreshTextViews.push(() => {
      if (format !== "plain") render();
    });
    return {
      get node() { return node; },
      get text() { return value.text; },
      show(next: Cell, nextFormat: TextFormat): void {
        value = next;
        format = nextFormat;
        render();
      },
    };
  }

  function showMessage(text: string, style: "loading" | "error" | "empty"): void {
    const state = element("div", "record-detail-state");
    state.setAttribute("role", style === "error" ? "alert" : "status");
    if (style === "loading") {
      const spinner = element("span", "spinner");
      spinner.setAttribute("aria-hidden", "true");
      state.append(spinner);
    }
    state.append(element("p", style === "error" ? "record-detail-error" : "", text));
    reset(state);
  }

  function copyButton(label: string, currentText: () => string, truncated = false): HTMLButtonElement {
    const button = element("button", "record-copy", "Copy");
    button.type = "button";
    button.setAttribute("aria-label", label);
    button.title = truncated ? "Copy the visible preview" : label;
    button.onclick = () => {
      if (copyStatus) copyStatus.textContent = "";
      copy(currentText());
    };
    return button;
  }

  function pagedField(
    section: HTMLElement,
    heading: HTMLElement,
    column: number,
    first: Cell,
    total: number,
    format: TextFormat,
    previewOnly: boolean,
  ) {
    const navigation = element("div", "record-text-nav");
    const controls = element("form", "record-text-controls");
    controls.setAttribute("aria-label", "Text parts");
    const previous = element("button", "control record-text-arrow", "‹");
    const next = element("button", "control record-text-arrow", "›");
    previous.type = next.type = "button";
    previous.setAttribute("aria-label", "Previous part");
    next.setAttribute("aria-label", "Next part");
    previous.title = "Previous part";
    next.title = "Next part";
    const label = element("label", "record-text-part", "Part");
    const input = element("input", "record-text-input");
    input.type = "number";
    input.min = "1";
    input.max = String(total);
    input.required = true;
    input.setAttribute("aria-label", "Text part");
    const go = element("button", "control record-text-go", "Go");
    go.type = "submit";
    label.append(input, element("span", "", "of " + count.format(total)));
    controls.append(previous, next, label, go);
    const status = element("p", "record-text-status");
    status.setAttribute("role", "status");
    const body = textView(first, format);
    let page: number | undefined = previewOnly ? undefined : 0;
    let jsonDocument = format === "json";
    let waiting = false;
    const actions = element("div", "record-text-actions");
    const open = element("button", "control", "Open full text");
    open.type = "button";
    const copyPart = copyButton("Copy this part", () => body.text);
    actions.append(open, copyPart);
    heading.append(actions);
    navigation.append(heading, controls, status);
    section.append(navigation, body.node);

    function updateControls(): void {
      const isPreview = page === undefined;
      open.hidden = !isPreview;
      open.setAttribute("aria-disabled", String(waiting));
      controls.hidden = isPreview || total === 1;
      controls.setAttribute("aria-disabled", String(waiting));
      input.value = String((page ?? 0) + 1);
      input.readOnly = copyPart.disabled = waiting;
      previous.disabled = !page;
      next.disabled = page === undefined || page + 1 === total;
      copyPart.textContent = isPreview ? "Copy preview" : "Copy this part";
      copyPart.setAttribute("aria-label", copyPart.textContent);
      copyPart.title = copyPart.textContent;
      section.setAttribute("aria-busy", String(waiting));
    }

    function request(target: number): void {
      if (waiting || !Number.isInteger(target) || target < 0 || target >= total || target === page) return;
      waiting = true;
      status.textContent = "Loading part " + count.format(target + 1) + "…";
      updateControls();
      requestText(column, target);
    }

    open.onclick = () => request(0);
    previous.onclick = () => request((page ?? 0) - 1);
    next.onclick = () => request((page ?? 0) + 1);
    controls.onsubmit = event => {
      event.preventDefault();
      request(input.valueAsNumber - 1);
    };
    updateControls();

    return {
      show(nextPage: number, nextText: string): void {
        const focused = document.activeElement;
        const headingBounds = navigation.getBoundingClientRect();
        const viewport = root.getBoundingClientRect();
        const headingVisible = headingBounds.height > 0 && headingBounds.bottom > viewport.top
          && headingBounds.top < viewport.bottom;
        page = nextPage;
        waiting = false;
        // Only the first page can identify a JSON document whose later parts start mid-object.
        if (nextPage === 0) jsonDocument = looksLikeJson(nextText);
        const value: Cell = { kind: "text", text: nextText };
        body.show(value, jsonDocument ? "json" : textFormat(value));
        status.textContent = "";
        updateControls();
        if (headingVisible) section.scrollIntoView({ block: "start" });
        if (focused === open || (focused === previous && previous.disabled) || (focused === next && next.disabled)) {
          (total === 1 ? copyPart : input).focus({ preventScroll: true });
        }
      },
      fail(message: string): void {
        waiting = false;
        status.textContent = message;
        updateControls();
      },
    };
  }

  function appendStoredValue(section: HTMLElement, name: string, value: Cell, format: TextFormat): void {
    const details = element("details", "record-stored-value");
    details.append(element("summary", "", "Stored value"));
    const actions = element("div", "record-stored-actions");
    if (value.text) actions.append(copyButton("Copy " + name, () => value.text, value.truncated));
    details.append(actions, valueElement(value, format));
    if (value.truncated) details.append(element("p", "record-truncated", "Showing a preview of this value."));
    section.append(details);
  }

  function renderField(column: number, schema: ColumnSchema, field: RecordField): HTMLElement {
    const name = schema.name || "(unnamed)";
    const section = element("section", "record-field");
    section.dataset.column = String(column);
    const heading = element("div", "record-field-heading");
    const label = element("div", "record-field-label");
    label.append(element("h3", "record-field-name", name), element("span", "record-field-type", schema.type));
    heading.append(label);

    const {value} = field;
    const format = textFormat(value);
    const textLength = field.textLength ?? 0;
    const parts = Math.ceil(textLength / textPageSize);
    // Part one can be one code unit shorter to keep a surrogate pair together.
    const previewOnly = value.text.length < Math.min(textLength, textPageSize) - Number(parts > 1);
    if (parts > 1 || previewOnly) {
      pagers.set(column, pagedField(section, heading, column, value, parts, format, previewOnly));
    } else if (field.imageCount) {
      const status = element("p", "record-image-status", "Loading images…");
      status.setAttribute("role", "status");
      const gallery = element("div", "record-image-list");
      heading.append(status);
      section.append(heading, gallery);
      appendStoredValue(section, name, value, format);
      media.set(column, {gallery, status});
    } else {
      if (format === "plain" && value.kind !== "nested" && value.text.length <= 100 && !/[\r\n]/.test(value.text)) {
        section.classList.add("record-field-compact");
      }
      if (value.kind !== "null" && value.text) heading.append(copyButton("Copy " + name, () => value.text, value.truncated));
      const body = value.kind === "text" ? textView(value, format).node : valueElement(value, format);
      section.append(heading, body);
      if (value.truncated) section.append(element("p", "record-truncated", "Showing a preview of this value."));
    }
    return section;
  }

  function showRecord(index: number, columns: ColumnSchema[], fields: RecordField[]): void {
    const content = element("article", "record-document");
    const heading = element("header", "record-heading");
    const status = element("p", "record-copy-status");
    status.setAttribute("role", "status");
    heading.append(element("h2", "", "Record " + count.format(index + 1)), status);
    if (fields.some(field => field.value.kind === "text")) {
      const toggle = element("button", "control record-render-toggle", "Render text");
      toggle.type = "button";
      toggle.setAttribute("aria-pressed", String(renderText));
      toggle.onclick = () => {
        renderText = !renderText;
        toggle.setAttribute("aria-pressed", String(renderText));
        for (const refresh of refreshTextViews) refresh();
      };
      heading.append(toggle);
    }
    content.append(heading);
    reset(content);
    copyStatus = status;
    columns.forEach((column, index) => { content.append(renderField(index, column, fields[index])); });
  }

  function createImageDialog() {
    const dialog = element("dialog", "record-image-dialog");
    const close = element("button", "control", "Close image");
    close.type = "button";
    close.onclick = () => dialog.close();
    const image = element("img", "record-expanded-image");
    dialog.append(close, image);
    dialog.addEventListener("close", () => image.removeAttribute("src"));
    dialog.addEventListener("click", event => {
      if (event.target === dialog) dialog.close();
    });
    root.append(dialog);
    return {
      show(label: string, source: string): void {
        image.alt = label;
        image.src = source;
        dialog.showModal();
      },
    };
  }

  function previewImage(preview: ImagePreview, index: number): HTMLButtonElement {
    const label = "Image " + count.format(index + 1);
    const source = "data:" + preview.mime + ";base64," + preview.base64;
    const button = element("button", "record-image-preview");
    button.type = "button";
    button.setAttribute("aria-label", "Enlarge " + label.toLowerCase());
    const image = element("img", "");
    image.alt = label;
    image.decoding = "async";
    image.loading = "lazy";
    image.src = source;
    image.addEventListener("error", () => {
      button.replaceChildren(element("span", "record-image-fallback", label + " could not be displayed."));
      button.disabled = true;
    }, { once: true });
    button.addEventListener("click", () => {
      imageDialog ??= createImageDialog();
      imageDialog.show(label, source);
    });
    button.append(image);
    return button;
  }

  function showImages(fields: FieldImages[]): void {
    const previews = new Map(fields.map(field => [field.column, field]));
    for (const [column, {gallery, status}] of media) {
      const field = previews.get(column);
      gallery.replaceChildren(...(field?.previews.map(previewImage) ?? []));
      if (field?.omitted) {
        const noun = field.omitted === 1 ? "image" : "images";
        status.textContent = count.format(field.omitted) + " " + noun + " unavailable.";
      } else {
        status.textContent = field?.previews.length ? "" : "No embedded images.";
      }
    }
  }

  return {
    showLoading(index: number): void { showMessage("Loading record " + count.format(index + 1) + "…", "loading"); },
    showRecord,
    showImages,
    showText(column: number, page: number, text: string): void { pagers.get(column)?.show(page, text); },
    showTextError(column: number, message: string): void { pagers.get(column)?.fail(message); },
    showError(message: string): void { showMessage(message, "error"); },
    showImageError(message: string): void {
      for (const {status} of media.values()) status.textContent = message;
    },
    showEmpty(message: string): void { showMessage(message, "empty"); },
    showCopied(message: string): void {
      if (copyStatus) copyStatus.textContent = message;
    },
  };
}
