import { defineConfig } from "vite";
import tailwind from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { copyFileSync, mkdirSync } from "node:fs";
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  esbuild: { jsx: "automatic" },
  build: {
    target: "chrome120",
    rollupOptions: {
      onwarn(warning, report) {
        if (warning.code === "MODULE_LEVEL_DIRECTIVE" && warning.message.includes("use client")) return;
        report(warning);
      }
    }
  },
  worker: { format: "es" },
  plugins: [tailwind(), {
    name: "stage-fonts",
    closeBundle() {
      mkdirSync("dist/fonts", { recursive: true });
      for (const name of ["space-grotesk","instrument-sans","jetbrains-mono","fraunces"]) {
        const style = name === "fraunces" ? "italic" : "normal";
        copyFileSync("node_modules/@fontsource-variable/"+name+"/files/"+name+"-latin-wght-"+style+".woff2", "dist/fonts/"+name+".woff2");
      }
    }
  }],
});
