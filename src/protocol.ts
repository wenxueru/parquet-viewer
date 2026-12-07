export type ColumnSchema = {
  name: string;
  type: string;
  nullable: boolean;
  children?: ColumnSchema[];
  averageBytes?: number;
};

export type FileInfo = {
  name: string;
  rows: number;
  bytes: number;
  rowGroups: number;
  columns: ColumnSchema[];
  codecs: string[];
};

export type Cell = {
  kind: "null" | "text" | "number" | "boolean" | "date" | "nested" | "binary";
  text: string;
  truncated?: boolean;
};

export const pageSizes = [25, 50, 100];
export const defaultPageSize = 50;
export const maxVisibleColumns = 32;
export const textPageSize = 32_768;

export type ImagePreview = {
  mime: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  base64: string;
};

export type RecordField = {
  value: Cell;
  textLength?: number;
  imageCount?: number;
};

export type FieldImages = {
  column: number;
  previews: ImagePreview[];
  omitted: number;
};

export type HostWorkerRequest =
  | { type: "page"; requestId: number; start: number; limit: number; columns: number[] }
  | { type: "cell"; requestId: number; index: number; column: number }
  | { type: "row"; requestId: number; index: number }
  | { type: "images"; requestId: number; index: number }
  | { type: "text"; requestId: number; index: number; column: number; page: number };

export type HostWorkerReply =
  | { type: "metadata"; file: FileInfo }
  | { type: "page"; requestId: number; start: number; columns: number[]; rows: Cell[][] }
  | { type: "cell"; requestId: number; value: Cell }
  | { type: "row"; requestId: number; index: number; fields: RecordField[] }
  | { type: "images"; requestId: number; index: number; fields: FieldImages[] }
  | { type: "text"; requestId: number; index: number; column: number; page: number; text: string }
  | { type: "error"; message: string; requestId?: number; operation?: HostWorkerRequest["type"] };

export type ViewerRequest = HostWorkerRequest
  | { type: "ready" }
  | { type: "cancelCell"; requestId: number }
  | { type: "copy"; text: string };

export type ViewerReply = HostWorkerReply
  | { type: "copied"; message: string };
