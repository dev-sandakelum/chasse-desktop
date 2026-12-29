import * as esbuild from "esbuild-wasm";
import wasmURL from "esbuild-wasm/esbuild.wasm?url";
const ready = esbuild.initialize({ wasmURL, worker: false });
async function sha(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest, 0, 8), v => v.toString(16).padStart(2, "0")).join("");
}
const BARE_ALLOWED = new Set([
  "react",
  "react/jsx-runtime",
  "react-dom/client",
  "stagesmith",
  "lucide-react",
]);

const COMPILABLE_EXT = [".tsx", ".ts", ".jsx", ".js"];
const IMAGE_EXT = [".png", ".jpg", ".jpeg", ".svg", ".webp", ".gif", ".avif"];

function detectSteps(src: string): number {
  let max = 1;
  for (const m of src.matchAll(/useStep\(\s*(\d+)\s*\)/g)) {
    max = Math.max(max, parseInt(m[1], 10));
  }
  for (const m of src.matchAll(/<Step\s+at=\{?\s*(\d+)\s*\}?/g)) {
    max = Math.max(max, parseInt(m[1], 10) + 1);
  }
  return max;
}

export interface VirtualCompileResult {
  ok: boolean;
  /** self-contained ESM bundle (internal deps inlined, bare imports external) */
  js: string;
  error?: string;
  steps: number;
  /** sha of the output — used as the module version key */
  ver: string;
  /** every project file that took part in the bundle (entry first) — the
   *  client caches the module until one of THESE changes, so an edit in
   *  slide 7 never recompiles slide 8 */
  deps: string[];
}

/** posix-style helpers — deck paths are always forward-slash relative */
function vDirname(p: string): string {
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
}
function vNormalize(p: string): string {
  const out: string[] = [];
  for (const part of p.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

const TEXT_EXT = new Set([".tsx", ".ts", ".jsx", ".js", ".json", ".css", ".md", ".txt", ".gitkeep", ""]);

function resolveInMap(base: string, files: Record<string, string>): string | null {
  const tries = [
    base,
    `${base}.tsx`,
    `${base}.ts`,
    `${base}.jsx`,
    `${base}.js`,
    `${base}/index.tsx`,
    `${base}/index.ts`,
    `${base}/index.jsx`,
    `${base}/index.js`,
  ];
  for (const t of tries) if (Object.hasOwn(files, t)) return t;
  return null;
}

/**
 * Compile an entry file from a file index with optional lazy loading (also
 * works on read-only/serverless deployments). Internal imports are INLINED
 * into the bundle; bare allow-list imports stay external and are resolved by
 * the runtime import map, so the result is a single self-contained module.
 */
export async function compileVirtual(
  files: Record<string, string>,
  entry: string,
  load: (path: string) => Promise<string> = async (path) => files[path],

): Promise<VirtualCompileResult> {
  const errOut = (error: string): VirtualCompileResult => ({
    ok: false,
    js: "",
    error,
    steps: 1,
    ver: "err",
    deps: entry ? [entry] : [],
  });
  if (!entry || !Object.hasOwn(files, entry)) {
    return errOut(`Entry file not found: ${entry || "(none)"}`);
  }

  let entrySource = "";
  const deps = new Set<string>([entry]);
  const virtual = {
      resolve(args: esbuild.OnResolveArgs): esbuild.OnResolveResult {
        const p = args.path;
        if (BARE_ALLOWED.has(p)) return { path: p, external: true };
        if (p === "react-dom") {
          return { errors: [{ text: `Import "react-dom" is not allowed — use "react-dom/client".` }] };
        }
        let candidate: string | null = null;
        if (p.startsWith("@/")) {
          candidate = p.slice(2);
        } else if (p.startsWith("./") || p.startsWith("../")) {
          const importerDir = args.importer ? vDirname(args.importer) : "";
          candidate = vNormalize(`${importerDir}/${p}`);
        } else if (args.kind === "entry-point") {
          candidate = vNormalize(p);
        } else {
          return {
            errors: [
              {
                text: `Import "${p}" is not allowed. Allowed: react, react-dom/client, stagesmith, lucide-react, @/… (deck files) and relative paths.`,
              },
            ],
          };
        }
        const resolved = resolveInMap(candidate, files);
        if (!resolved) {
          return { errors: [{ text: `Cannot resolve "${p}" — no such file in the project.` }] };
        }
        return { path: resolved, namespace: "ss-virtual" };
      },
      async load(args: esbuild.OnLoadArgs): Promise<esbuild.OnLoadResult> {
        deps.add(args.path);
        const ext = args.path.match(/\.[^./]+$/)?.[0] ?? "";
        if (IMAGE_EXT.includes(ext)) {
          return {
            errors: [
              { text: `Importing images is not supported — use <Img name='${args.path}' /> from 'stagesmith' instead.` },
            ],
          };
        }
        if (ext === ".css") return { contents: "export default {}", loader: "js" };
        const loader = (ext.replace(/^\./, "") || "js") as "tsx" | "ts" | "jsx" | "js";
        const contents = await load(args.path);
        if (args.path === entry) entrySource = contents;
        return { contents, loader: TEXT_EXT.has(ext) ? loader : "js" };
      },
  };

  try {
    await ready;
    const result = await esbuild.build({
      entryPoints: [entry], bundle: true, write: false, format: "esm", jsx: "automatic",
      target: "es2020", logLevel: "silent", plugins: [{
        name: "local", setup(api) {
          api.onResolve({ filter: /.*/ }, virtual.resolve);
          api.onLoad({ filter: /.*/, namespace: "ss-virtual" }, virtual.load);
        }
      }]
    });
    const js = result.outputFiles?.[0]?.text ?? "";
    return {
      ok: true,
      js,
      steps: detectSteps(entrySource),
      ver: await sha(js),
      deps: [...deps],
    };
  } catch (e: unknown) {
    const err = e as {
      errors?: Array<{ text?: string; location?: { file?: string; line?: number; column?: number } }>;
    };
    const error =
      err.errors && err.errors.length
        ? err.errors
            .map((er) =>
              er.location
                ? `${(er.location.file || entry).split("/").pop()}:${er.location.line}:${er.location.column} — ${er.text}`
                : er.text || "Compile error",
            )
            .join("\n")
        : String((e as Error)?.message || e);
    return errOut(error);
  }
}
self.onmessage = async ({data: {id, files, entry}}) => {
  try { self.postMessage({id, result: await compileVirtual(files, entry)}); }
  catch (error) { self.postMessage({id, error: String(error)}); }
};
