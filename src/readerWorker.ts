import { parentPort, workerData } from "node:worker_threads";
import { openParquet } from "./reader";
import type { HostWorkerReply, HostWorkerRequest } from "./protocol";

if (!parentPort) throw new Error("Parquet reader requires a worker thread.");
const port = parentPort;

function post(message: HostWorkerReply): void {
  port.postMessage(message);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function start(path: string): Promise<void> {
  try {
    const file = await openParquet(path);
    port.on("message", async (request: HostWorkerRequest) => {
      try {
        post(await file.handle(request));
      } catch (error) {
        post({
          type: "error",
          message: errorMessage(error),
          requestId: request.requestId,
          operation: request.type,
        });
      }
    });
    post({ type: "metadata", file: file.info });
  } catch (error) {
    post({ type: "error", message: errorMessage(error) });
    port.close();
  }
}

void start((workerData as { path: string }).path);
