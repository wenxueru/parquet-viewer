import { join } from "node:path";
import { Worker } from "node:worker_threads";
import * as vscode from "vscode";
import { maxVisibleColumns, pageSizes } from "./protocol";
import type { FileInfo, HostWorkerReply, HostWorkerRequest, ViewerReply, ViewerRequest } from "./protocol";
import { viewerHtml } from "./webviewHtml";

const viewType = "xueruwen.parquetViewer";

export function activate(context: vscode.ExtensionContext): void {
  const provider: vscode.CustomReadonlyEditorProvider = {
    openCustomDocument(uri) {
      if (uri.scheme !== "file") throw new Error("Open a Parquet file from the local or Remote SSH filesystem.");
      return { uri, dispose() {} };
    },
    resolveCustomEditor(document, panel) {
      connectViewer(context, document.uri, panel);
    },
  };

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(viewType, provider, {
      webviewOptions: { enableFindWidget: true },
      supportsMultipleEditorsPerDocument: false,
    }),
    vscode.commands.registerCommand("parquetViewer.open", async (resource?: vscode.Uri) => {
      const uri = resource ?? (await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { "Parquet files": ["parquet"] },
        title: "Open a Parquet file",
      }))?.[0];
      if (uri) await vscode.commands.executeCommand("vscode.openWith", uri, viewType);
    }),
    vscode.commands.registerCommand("parquetViewer.find", () =>
      vscode.commands.executeCommand("editor.action.webvieweditor.showFind")),
  );
}

function connectViewer(context: vscode.ExtensionContext, uri: vscode.Uri, panel: vscode.WebviewPanel): void {
  const webview = panel.webview;
  webview.options = {
    enableScripts: true,
    localResourceRoots: ["dist", "media"].map(folder => vscode.Uri.joinPath(context.extensionUri, folder)),
  };

  let worker: Worker | undefined;
  let file: FileInfo | undefined;
  let failure: string | undefined;
  let disposed = false;
  let generation = 0;
  let active: { request: HostWorkerRequest; generation: number; cancelled?: boolean } | undefined;
  const pending = new Map<string, HostWorkerRequest>();

  function post(message: ViewerReply): void {
    if (!disposed && generation) void webview.postMessage(message);
  }

  function fail(message: string): void {
    failure = message;
    pending.clear();
    post({ type: "error", message });
  }

  function nextRead(): void {
    if (disposed || failure || active || !worker) return;
    // Hover reads yield to navigation and the open record.
    const key = pending.has("row") ? "row"
      : pending.has("page") ? "page"
      : [...pending.keys()].find(key => key.startsWith("text:")) ?? (pending.has("images") ? "images" : "cell");
    const request = pending.get(key);
    if (!request) return;
    pending.delete(key);
    active = { request, generation };
    worker.postMessage(request);
  }

  const messages = webview.onDidReceiveMessage((message: ViewerRequest) => {
    switch (message.type) {
      case "ready":
        generation++;
        pending.clear();
        if (failure) post({ type: "error", message: failure });
        else if (file) post({ type: "metadata", file });
        break;
      case "copy":
        if (typeof message.text === "string") {
          void vscode.env.clipboard.writeText(message.text).then(
            () => post({ type: "copied", message: "Copied to clipboard." }),
            () => post({ type: "copied", message: "Could not access the clipboard." }),
          );
        }
        break;
      case "cancelCell":
        if (pending.get("cell")?.requestId === message.requestId) pending.delete("cell");
        if (active?.request.type === "cell" && active.generation === generation && active.request.requestId === message.requestId) {
          active.cancelled = true;
        }
        break;
      case "page":
      case "cell":
      case "row":
      case "images":
      case "text":
        if (!file || failure) return;
        if (!validRequest(message, file)) {
          post({ type: "error", requestId: message.requestId, operation: message.type, message: "Invalid row or column selection." });
          return;
        }
        if (message.type === "row") {
          // A different record supersedes that record's queued media and text.
          for (const key of pending.keys()) {
            if (key === "images" || key.startsWith("text:")) pending.delete(key);
          }
        }
        const key = message.type === "text" ? "text:" + message.column : message.type;
        pending.set(key, message);
        nextRead();
        break;
    }
  });

  panel.onDidDispose(() => {
    disposed = true;
    messages.dispose();
    if (worker) void worker.terminate();
  });

  try {
    worker = new Worker(join(context.extensionPath, "dist", "parquet-worker.cjs"), { workerData: { path: uri.fsPath } });
    worker.on("message", (reply: HostWorkerReply) => {
      if (reply.type === "metadata") {
        file = reply.file;
        post(reply);
      } else if (reply.type === "error" && reply.requestId === undefined) {
        fail(reply.message);
      } else if (active && reply.requestId === active.request.requestId) {
        const current = active.generation === generation && !active.cancelled;
        active = undefined;
        if (current) post(reply);
        nextRead();
      }
    });
    worker.on("error", error => fail(error.message));
    worker.on("exit", () => {
      if (!disposed && !failure) fail("The Parquet reader stopped. Reopen the file to try again.");
    });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  webview.html = viewerHtml(webview, context.extensionUri);
}

function validRequest(request: HostWorkerRequest, file: FileInfo): boolean {
  if (request.type !== "page") {
    const validRow = Number.isSafeInteger(request.index) && request.index >= 0 && request.index < file.rows;
    if (request.type === "text" || request.type === "cell") {
      const validColumn = Number.isInteger(request.column) && request.column >= 0 && request.column < file.columns.length;
      return validRow && validColumn &&
        (request.type === "cell" || (Number.isSafeInteger(request.page) && request.page >= 0));
    }
    return validRow;
  }
  return Number.isSafeInteger(request.start) && request.start >= 0 && request.start < file.rows &&
    pageSizes.includes(request.limit) && Array.isArray(request.columns) &&
    request.columns.length > 0 && request.columns.length <= maxVisibleColumns &&
    new Set(request.columns).size === request.columns.length &&
    request.columns.every(index => Number.isInteger(index) && index >= 0 && index < file.columns.length);
}
