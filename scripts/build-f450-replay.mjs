// A self-contained offline copy of the actual workshop / flight-scene component.
import {build} from 'esbuild';
import {writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const result=await build({
  stdin:{loader:'tsx',resolveDir:root,contents:`
    import {createRoot} from "react-dom/client";
    import GraspScene from "./client/src/workshop/f450/GraspScene";
    createRoot(document.getElementById("root")).render(<GraspScene playback/>);
  `},
  loader:{'.gz':'dataurl'}, jsx:'automatic', bundle:true,write:false,
  outfile:'f450.js',minify:true,define:{'process.env.NODE_ENV':'"production"'}
});
const file=ext=>result.outputFiles.find(f=>f.path.endsWith(ext)).text;
await writeFile(path.resolve(process.argv[2] ?? 'F450_PX4.html'),`<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>F450_PX4 · PX4 闭环抓取与释放</title><style>body{margin:0}${file('.css')}</style>
<div id="root"></div><script>${file('.js').replace(/<\/script/gi,'<\\/script')}</script></html>`);
