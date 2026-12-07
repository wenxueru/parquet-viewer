import { parquetSchema } from "hyparquet";
import type { FileMetaData, ParquetReadOptions, SchemaTree } from "hyparquet";
import { assembleAsync, asyncGroupToRows } from "hyparquet/src/rowgroup.js";
import { prepareParquetRead, readParquetPlan } from "hyparquet/src/scan.js";

type RowReadOptions = Pick<ParquetReadOptions, "file" | "compressors" | "parsers" | "useOffsetIndex" | "utf8"> & {
  columns: string[];
  rowStart: number;
  rowEnd: number;
};

function hasPathCollision(root: SchemaTree): boolean {
  const paths = new Set<string>();
  function visit(node: SchemaTree): boolean {
    if (node.children.length) return node.children.some(visit);
    const key = node.path.join(".");
    if (paths.has(key)) return true;
    paths.add(key);
    return false;
  }
  return visit(root);
}

// Hyparquet matches leaves by a dotted key within each top-level column.
// Escape the remaining segments without changing any names in the visible data.
function assemblyPath(path: string[]): string[] {
  return path.map((segment, index) => index ? segment.replaceAll("%", "%25").replaceAll(".", "%2E") : segment);
}

function assemblyTree(node: SchemaTree): SchemaTree {
  return { ...node, path: assemblyPath(node.path), children: node.children.map(assemblyTree) };
}

export function dottedPathReader(metadata: FileMetaData) {
  if (!metadata.schema.some(element => element.name.includes("."))) return;
  const schema = parquetSchema(metadata);
  if (!schema.children.some(hasPathCollision)) return;
  const tree = assemblyTree(schema);

  return async (options: RowReadOptions): Promise<unknown[][]> => {
    const { options: prepared, plan } = await prepareParquetRead({ ...options, metadata });
    const groups = readParquetPlan(prepared, plan);
    const results = await Promise.allSettled(groups.map(async group => {
      const assembled = assembleAsync({
        ...group,
        asyncColumns: group.asyncColumns.map(column => ({
          ...column, pathInSchema: assemblyPath(column.pathInSchema),
        })),
      }, tree, options.parsers);
      const start = assembled.selectStart ?? Math.max(options.rowStart - assembled.groupStart, 0);
      const end = assembled.selectEnd ?? Math.min(options.rowEnd - assembled.groupStart, assembled.groupRows);
      return asyncGroupToRows(assembled, start, end, options.columns, "array");
    }));
    const rows: unknown[][] = [];
    for (const group of results) {
      if (group.status === "rejected") throw group.reason;
      rows.push(...group.value);
    }
    return rows;
  };
}
