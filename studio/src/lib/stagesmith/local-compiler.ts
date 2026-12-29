// Keep the wasm compiler warm across slide changes, outside the render thread.
let worker: Worker | undefined;
let sequence = 0;
const pending = new Map<number, { done: (value: unknown) => void; fail: (e: Error) => void; timer: number }>();
function reset(reason: string) {
  worker?.terminate();
  worker = undefined;
  for (const item of pending.values()) {
    clearTimeout(item.timer);
    item.fail(new Error(reason));
  }
  pending.clear();
}

export function compilePost<T>(input: { files: Record<string,string>; entry: string }): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL("./compile.ts", import.meta.url), {type:"module"});
    worker.onerror = e => reset(e.message || "Local compiler failed");
    worker.onmessage = ({data}) => {
      const item = pending.get(data.id);
      if (!item) return;
      pending.delete(data.id);
      clearTimeout(item.timer);
      if (data.error) item.fail(new Error(data.error));
      else item.done(data.result);
    };
  }
  return new Promise<T>((resolve, reject) => {
    const id = ++sequence;
    const timer = window.setTimeout(() => reset("Local compiler timed out"), 30000);
    pending.set(id, { done: value => resolve(value as T), fail: reject, timer });
    worker!.postMessage({id, ...input});
  });
}
