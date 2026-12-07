export function looksLikeJson(text: string): boolean {
  const start = text.trimStart();
  if (/^\{\s*(?:"|\}(?:\s|$))/.test(start)) return true;
  return /^\[\s*(?:[\[{"]|\](?:\s|$)|(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)(?=\s*(?:[,\]]|$)))/.test(start);
}

export function highlightJson(target: HTMLElement, text: string): void {
  const document = target.ownerDocument;
  const output = document.createDocumentFragment();
  // Text pages may end in the middle of a quoted string.
  const tokens = /"(?:[^"\\\r\n]|\\[^\r\n])*"?|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b/g;
  let end = 0;
  for (const match of text.matchAll(tokens)) {
    const index = match.index;
    const value = match[0];
    if (index > end) output.append(text.slice(end, index));
    end = index + value.length;

    const span = document.createElement("span");
    if (value[0] === '"') {
      let next = end;
      while (next < text.length && /[ \t\r\n]/.test(text[next])) next++;
      span.className = text[next] === ":" ? "json-key" : "json-string";
    } else {
      span.className = /^[tfn]/.test(value) ? "json-literal" : "json-number";
    }
    span.textContent = value;
    output.append(span);
  }
  if (end < text.length) output.append(text.slice(end));
  target.replaceChildren(output);
}

export function formatCode(target: HTMLElement, text: string): void {
  const document = target.ownerDocument;
  const output = document.createDocumentFragment();

  function appendProse(prose: string): void {
    const inlineCode = /(?<![`\\])`([^`\r\n]+)`(?!`)/g;
    let end = 0;
    for (const match of prose.matchAll(inlineCode)) {
      if (match.index > end) output.append(prose.slice(end, match.index));
      const code = document.createElement("code");
      code.className = "record-inline-code";
      code.textContent = match[1];
      output.append(code);
      end = match.index + match[0].length;
    }
    if (end < prose.length) output.append(prose.slice(end));
  }

  function appendBlock(content: string, language: string): void {
    const block = document.createElement("pre");
    block.className = "record-code-block";
    const code = document.createElement("code");
    if (language === "json" || language === "jsonl" || language === "ndjson" || (!language && looksLikeJson(content))) {
      highlightJson(code, content);
    } else {
      code.textContent = content;
    }
    block.append(code);
    output.append(block);
  }

  const fences = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\r\n]*)(?:\r\n|\r|\n|$)/gm;
  let open: { mark: string; info: string; start: number; bodyStart: number } | undefined;
  let end = 0;
  for (const match of text.matchAll(fences)) {
    const [line, mark, rawInfo] = match;
    const info = rawInfo.trim();
    if (!open) {
      if (mark[0] === "`" && info.includes("`")) continue;
      open = {
        mark,
        info: (info.match(/^[\w+#.-]{1,32}(?=\s|$)/)?.[0] ?? "").toLowerCase(),
        start: match.index,
        bodyStart: match.index + line.length,
      };
    } else if (!info && mark[0] === open.mark[0] && mark.length >= open.mark.length) {
      appendProse(text.slice(end, open.start));
      appendBlock(text.slice(open.bodyStart, match.index), open.info);
      end = match.index + line.length;
      open = undefined;
    }
  }
  if (open) {
    appendProse(text.slice(end, open.start));
    appendBlock(text.slice(open.bodyStart), open.info);
  } else {
    appendProse(text.slice(end));
  }
  target.replaceChildren(output);
}
