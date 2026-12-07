import { basename } from "node:path";
import { asyncBufferFromFile, parquetMetadataAsync, parquetRead, parquetSchema } from "hyparquet";
import type { ParquetParsers, SchemaElement, SchemaTree } from "hyparquet";
import { compressors } from "hyparquet-compressors";
import { dottedPathReader } from "./dottedPathReader";
import type {
  Cell, ColumnSchema, FieldImages, FileInfo, HostWorkerReply, HostWorkerRequest, ImagePreview, RecordField,
} from "./protocol";
import { textPageSize } from "./protocol";

const tableTextLimit = 160;
const hoverTextLimit = 8 * 1024;
const hoverNestedTextLimit = 2 * 1024;
const hoverNestedBinaryLimit = 48;
const rowTextBudget = 512 * 1024;
const recordTextCacheLimit = 8 * 1024 * 1024;
const imagePreviewLimit = 12;
const imageByteBudget = 12 * 1024 * 1024;

class Timestamp {
  constructor(readonly ticks: bigint, readonly precision: number) {}

  format(): string {
    const ticksPerSecond = 10n ** BigInt(this.precision);
    const fraction = (this.ticks % ticksPerSecond + ticksPerSecond) % ticksPerSecond;
    const seconds = (this.ticks - fraction) / ticksPerSecond;
    const date = new Date(Number(seconds) * 1000);
    if (!Number.isFinite(date.getTime())) return `${this.ticks} × 10^−${this.precision} s since epoch`;
    const fractionText = fraction.toString().padStart(this.precision, "0");
    return date.toISOString().slice(0, -5) + "." + fractionText;
  }
}

const jsonDecoder = new TextDecoder("utf-8", { ignoreBOM: true });
const parsers: Partial<ParquetParsers> = {
  timestampFromMilliseconds: ticks => new Timestamp(ticks, 3),
  timestampFromMicroseconds: ticks => new Timestamp(ticks, 6),
  timestampFromNanoseconds: ticks => new Timestamp(ticks, 9),
  jsonFromBytes: bytes => bytes && jsonDecoder.decode(bytes),
};

function decodeSchemaElement(element: SchemaElement): SchemaElement {
  const logical = element.logical_type;
  if (logical?.type === "JSON" || logical?.type === "DATE") {
    return { ...element, converted_type: logical.type };
  }
  if (logical?.type === "DECIMAL") {
    return { ...element, converted_type: "DECIMAL", scale: logical.scale, precision: logical.precision };
  }
  if (logical?.type === "ENUM" || element.converted_type === "ENUM") {
    return { ...element, converted_type: "UTF8" };
  }
  // Hyparquet can return the bytes for these annotations when treated as their physical types.
  if (element.converted_type === "BSON" || element.converted_type === "INTERVAL") {
    return { ...element, converted_type: undefined };
  }
  return element;
}

function typeLabel(element: SchemaElement): string {
  const logical = element.logical_type;
  switch (logical?.type) {
    case "DECIMAL":
      return `DECIMAL(${logical.precision}, ${logical.scale})`;
    case "INTEGER":
      return `${logical.isSigned ? "INT" : "UINT"}${logical.bitWidth}`;
    case "TIME":
    case "TIMESTAMP":
      return `${logical.type}(${logical.unit}${logical.isAdjustedToUTC ? ", UTC" : ""})`;
  }
  if (element.converted_type === "DECIMAL") {
    return `DECIMAL(${element.precision}, ${element.scale ?? 0})`;
  }
  if (element.converted_type === "UTF8") return "STRING";
  return logical?.type ?? element.converted_type ?? element.type ?? "STRUCT";
}

function columnSchema({ element, children }: SchemaTree): ColumnSchema {
  const column: ColumnSchema = {
    name: element.name,
    type: typeLabel(element),
    nullable: element.repetition_type === "OPTIONAL",
  };
  if (children.length) column.children = children.map(columnSchema);
  return column;
}

function mayContainBinary({ element, children }: SchemaTree): boolean {
  if (element.type === "BYTE_ARRAY" || element.type === "FIXED_LEN_BYTE_ARRAY") {
    return typeLabel(element) !== "STRING";
  }
  return children.some(mayContainBinary);
}

function mimeType(bytes: Uint8Array): ImagePreview["mime"] | undefined {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length < 6) return undefined;
  const header = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 12)).toString("latin1");
  if (header.startsWith("GIF87a") || header.startsWith("GIF89a")) return "image/gif";
  if (header.length === 12 && header.startsWith("RIFF") && header.endsWith("WEBP")) return "image/webp";
  return undefined;
}

function* embeddedImages(value: unknown): Generator<{ bytes: Uint8Array; mime: ImagePreview["mime"] }> {
  if (value instanceof Uint8Array) {
    const mime = mimeType(value);
    if (mime) yield { bytes: value, mime };
    return;
  }
  if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) return;
  for (const key in value as Record<string, unknown>) {
    if (Object.hasOwn(value, key)) yield* embeddedImages((value as Record<string, unknown>)[key]);
  }
}

function imagePreviews(row: unknown[], columns: number[]): FieldImages[] {
  let remaining = imageByteBudget;
  let count = 0;
  const fields: FieldImages[] = [];
  row.forEach((value, position) => {
    const previews: ImagePreview[] = [];
    let omitted = 0;
    for (const { bytes, mime } of embeddedImages(value)) {
      if (count >= imagePreviewLimit || bytes.byteLength > remaining) {
        omitted++;
        continue;
      }
      previews.push({ mime, base64: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64") });
      remaining -= bytes.byteLength;
      count++;
    }
    if (previews.length || omitted) fields.push({ column: columns[position], previews, omitted });
  });
  return fields;
}

function textBoundary(text: string, index: number): number {
  const current = text.charCodeAt(index);
  const previous = text.charCodeAt(index - 1);
  // Keep a split surrogate pair together in the following segment.
  return current >= 0xdc00 && current <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff
    ? index - 1
    : index;
}

function scalarCell(value: unknown, limit: number): Cell | undefined {
  if (value == null) return { kind: "null", text: "null" };
  if (typeof value === "string") {
    return value.length > limit
      ? { kind: "text", text: value.slice(0, textBoundary(value, limit)), truncated: true }
      : { kind: "text", text: value };
  }
  if (typeof value === "number" || typeof value === "bigint") {
    return { kind: "number", text: Object.is(value, -0) ? "-0" : String(value) };
  }
  if (typeof value === "boolean") return { kind: "boolean", text: String(value) };
  if (value instanceof Timestamp) return { kind: "date", text: value.format() };
  if (value instanceof Date) {
    const text = Number.isFinite(value.getTime()) ? value.toISOString().split("T")[0] : "Invalid date";
    return { kind: "date", text };
  }
  if (value instanceof Uint8Array) {
    const byteLimit = Math.max(0, Math.floor((limit - 2) / 2));
    const text = "0x" + Buffer.from(value.subarray(0, byteLimit)).toString("hex");
    return value.length > byteLimit ? { kind: "binary", text, truncated: true } : { kind: "binary", text };
  }
  return undefined;
}

function formatNested(value: unknown, limit: number, fieldLimit = limit, binaryLimit = fieldLimit): Cell {
  const parts: string[] = [];
  let remaining = limit;
  let truncated = false;

  function append(text: string): void {
    if (text.length > remaining) {
      truncated = true;
      parts.push(text.slice(0, textBoundary(text, remaining)));
      remaining = 0;
    } else {
      parts.push(text);
      remaining -= text.length;
    }
  }

  function write(value: unknown, depth: number): void {
    const limit = value instanceof Uint8Array ? binaryLimit : fieldLimit;
    const scalar = scalarCell(value, Math.min(limit, remaining));
    if (scalar) {
      truncated ||= scalar.truncated === true;
      const literal = scalar.kind === "null" || scalar.kind === "boolean"
        || (scalar.kind === "number" && Number.isFinite(Number(scalar.text)));
      append(literal ? scalar.text : JSON.stringify(scalar.text));
      return;
    }
    if (depth === 32) {
      truncated = true;
      append('"…"');
      return;
    }
    const array = Array.isArray(value);
    append(array ? "[" : "{");
    let index = 0;
    for (const key in value as Record<string, unknown>) {
      if (!Object.hasOwn(value as object, key)) continue;
      if (!remaining) {
        truncated = true;
        break;
      }
      append((index++ ? ",\n" : "\n") + "  ".repeat(depth + 1));
      if (!array) {
        if (key.length > remaining) truncated = true;
        append(JSON.stringify(key.slice(0, remaining)) + ": ");
      }
      if (remaining) write((value as Record<string, unknown>)[key], depth + 1);
    }
    if (index && remaining) append("\n" + "  ".repeat(depth));
    append(array ? "]" : "}");
  }

  write(value, 0);
  const text = parts.join("");
  return truncated ? { kind: "nested", text, truncated } : { kind: "nested", text };
}

function cell(value: unknown, detailLimit?: number): Cell {
  const scalar = scalarCell(value, detailLimit ?? tableTextLimit);
  if (scalar) return scalar;
  if (detailLimit !== undefined) return formatNested(value, detailLimit);
  return {
    kind: "nested",
    text: Array.isArray(value) ? `[${value.length} items]` : "{…}",
  };
}

export async function openParquet(path: string) {
  const file = await asyncBufferFromFile(path);
  if (file.byteLength < 12) throw new Error("The file is too short to contain Parquet data.");
  const metadata = await parquetMetadataAsync(file, { parsers });
  const rows = Number(metadata.num_rows);
  if (!Number.isSafeInteger(rows) || rows < 0) throw new Error("The Parquet row count is out of range.");
  const schema = parquetSchema(metadata).children;
  const columns = schema.map(columnSchema);
  const codecs = new Set<string>();
  const sizes = new Map<string, bigint>();
  for (const group of metadata.row_groups) {
    for (const column of group.columns) {
      const leaf = column.meta_data;
      if (!leaf) continue;
      codecs.add(leaf.codec);
      const name = leaf.path_in_schema[0];
      sizes.set(name, (sizes.get(name) ?? 0n) + leaf.total_uncompressed_size);
    }
  }
  if (rows) {
    for (const column of columns) {
      const size = sizes.get(column.name);
      if (size !== undefined) column.averageBytes = Number((size + metadata.num_rows - 1n) / metadata.num_rows);
    }
  }
  const info: FileInfo = {
    name: basename(path),
    rows,
    bytes: file.byteLength,
    rowGroups: metadata.row_groups.length,
    columns,
    codecs: [...codecs].sort(),
  };
  const names = columns.map(column => column.name);
  const binaryColumns = schema.flatMap((column, index) => mayContainBinary(column) ? [index] : []);
  const readMetadata = { ...metadata, schema: metadata.schema.map(decodeSchemaElement) };
  const readDottedPaths = dottedPathReader(readMetadata);
  let currentRecord: {
    index: number;
    texts: Map<number, string>;
    textUnits: number;
    imageColumns?: number[];
  } | undefined;

  async function read(start: number, end: number, selection: string[]): Promise<unknown[][]> {
    if (!selection.length) return Array.from({ length: end - start }, () => []);
    const options = {
      file,
      compressors,
      parsers,
      columns: selection,
      rowStart: start,
      rowEnd: end,
      useOffsetIndex: true,
      utf8: false,
    };
    let output: unknown[][] = [];
    if (readDottedPaths) output = await readDottedPaths(options);
    else {
      await parquetRead({
        ...options,
        metadata: readMetadata,
        rowFormat: "array",
        onComplete: rows => { output = rows; },
      });
    }
    if (output.length !== end - start) {
      throw new Error("The Parquet reader did not return the requested rows.");
    }
    return output;
  }

  function recordMemo(index: number) {
    if (currentRecord?.index !== index) currentRecord = { index, texts: new Map(), textUnits: 0 };
    return currentRecord;
  }

  function rememberText(memo: ReturnType<typeof recordMemo>, column: number, text: string): void {
    if (memo.texts.has(column) || text.length > recordTextCacheLimit) return;
    if (memo.textUnits + text.length > recordTextCacheLimit) {
      memo.texts.clear();
      memo.textUnits = 0;
    }
    memo.texts.set(column, text);
    memo.textUnits += text.length;
  }

  async function handle(request: HostWorkerRequest): Promise<HostWorkerReply> {
    const { requestId } = request;
    if (request.type === "page") {
      const { start, columns, limit } = request;
      const end = Math.min(start + limit, rows);
      const data = end > start ? await read(start, end, columns.map(index => names[index])) : [];
      return { type: "page", requestId, start, columns, rows: data.map(row => row.map(value => cell(value))) };
    }
    const { index } = request;
    if (request.type === "cell") {
      const [[value]] = await read(index, index + 1, [names[request.column]]);
      const preview = scalarCell(value, hoverTextLimit)
        ?? formatNested(value, hoverTextLimit, hoverNestedTextLimit, hoverNestedBinaryLimit);
      return { type: "cell", requestId, value: preview };
    }
    const memo = recordMemo(index);
    if (request.type === "row") {
      const [row] = await read(index, index + 1, names);
      const detailLimit = Math.max(tableTextLimit, Math.min(textPageSize, Math.floor(rowTextBudget / row.length)));
      const imageColumns: number[] = [];
      const fields = row.map((value, column): RecordField => {
        const field: RecordField = { value: cell(value, detailLimit) };
        if (typeof value === "string" && field.value.truncated) {
          field.textLength = value.length;
          rememberText(memo, column, value);
        }
        let imageCount = 0;
        for (const _ of embeddedImages(value)) imageCount++;
        if (imageCount) {
          field.imageCount = imageCount;
          imageColumns.push(column);
        }
        return field;
      });
      memo.imageColumns = imageColumns;
      return { type: "row", requestId, index, fields };
    }
    if (request.type === "text") {
      const { column, page } = request;
      let text = memo.texts.get(column);
      if (text === undefined) {
        const [[value]] = await read(index, index + 1, [names[column]]);
        if (typeof value !== "string") throw new Error("This field does not contain text.");
        text = value;
        rememberText(memo, column, text);
      }
      const start = textBoundary(text, page * textPageSize);
      const end = textBoundary(text, (page + 1) * textPageSize);
      return { type: "text", requestId, index, column, page, text: text.slice(start, end) };
    }
    const columns = memo.imageColumns ?? binaryColumns;
    const [row] = await read(index, index + 1, columns.map(column => names[column]));
    return { type: "images", requestId, index, fields: imagePreviews(row, columns) };
  }

  return { info, handle };
}
