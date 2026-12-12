import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import solid from "vite-plugin-solid";
import vue from "@vitejs/plugin-vue";
// One build per (case, framework): FW and CASE pick the entry; each framework gets only its plugin.
const fw = process.env.FW, cs = process.env.CASE;
const plugins = { react: [react()], svelte: [svelte()], solid: [solid()], vue: [vue()], vanilla: [] }[fw];
export default defineConfig({
  root: `cases/${cs}/${fw}`, base: "./", plugins, logLevel: "warn",
  build: { outDir: `../../../dist/${cs}/${fw}`, emptyOutDir: true, minify: true, modulePreload: false },
});
