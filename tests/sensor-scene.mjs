// Exercise the same browser GLB exporter and photo assets used by the scene editor.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { build } from 'esbuild';

const out = process.argv[2], profile = await mkdtemp(path.join(tmpdir(), 'jsb-sensor-scene-'));
const entry = `
import {newSceneDocument} from './client/src/sim/sceneDocument';
import {exportSensorScene} from './client/src/sim/sceneVisual';
(async () => {
  const doc = newSceneDocument();
  doc.georeference = { latitude:0, longitude:0, altitude:0 };
  doc.objects = doc.objects.filter(o => ['runway','hangar','apron'].includes(o.builtin));
  doc.objects[0].position = [0,.025,-50];
  doc.objects[1].position = [15,0,-35];
  doc.objects[2].position = [-26,.03,-38];
  const scene = await exportSensorScene(doc,new Map());
  await fetch('/scene.collision',{method:'POST',body:scene.collision});
  await fetch('/'+scene.visualName,{method:'POST',body:scene.visual});
})().catch(e => fetch('/error',{method:'POST',body:String(e?.stack || e)}));`;
const bundle = await build({ stdin:{contents:entry,resolveDir:process.cwd()}, bundle:true, write:false,
  platform:'browser', define:{'import.meta.env.BASE_URL':'"/"'},logLevel:'silent' });
let finish, fail, collision;
const finished = new Promise((resolve,reject)=>{finish=resolve;fail=reject;});
const server = createServer(async(req,res) => {
  try {
    const file = req.url.slice(1);
    if (req.method==='POST') {
      const parts=[]; for await (const part of req) parts.push(part);
      const bytes=Buffer.concat(parts);
      if(file==='error') throw new Error(bytes.toString());
      if(file==='scene.collision') collision=bytes;
      else {
        const words=collision.toString().trim().split(/\s+/);
        const revision=Number(words[1]).toString(16).padStart(8,'0');
        assert.equal(file,revision+'.glb'); assert.equal(bytes.toString('ascii',0,4),'glTF');
        const data=JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)));
        assert.equal(data.scenes[data.scene].name,'JSBScene_'+revision);
        assert(data.images.length>=5 && data.images.every(image=>image.bufferView!==undefined));
        assert(data.nodes.some(node=>node.name==='JSBSimCameraSky'));
        if(out){await mkdir(out,{recursive:true});await writeFile(path.join(out,file),bytes);await writeFile(path.join(out,'scene.collision'),collision);}
        finish({ file,bytes:bytes.length,collisionTriangles:Number(words[6]),images:data.images.length });
      }
      res.end(); return;
    }
    if(file==='bundle.js') {res.setHeader('Content-Type','text/javascript');res.end(bundle.outputFiles[0].contents);}
    else if(/^scenery\/(polyhaven|airfield)\/[A-Za-z_]+\.(jpg|webp)$/.test(file)) res.end(await readFile(path.join('client/public',file)));
    else if(!file) res.end('<script src="/bundle.js"></script>');
    else {res.statusCode=404;res.end();}
  } catch(e){res.statusCode=500;res.end();fail(e);}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const chrome=spawn(process.env.CHROME_BIN || '/usr/bin/google-chrome-stable',
  ['--headless=new','--no-sandbox','--no-first-run','--disable-gpu','--disable-dev-shm-usage','--user-data-dir='+profile,
   'http://127.0.0.1:'+server.address().port],{stdio:'ignore'});
chrome.on('error',fail);
const timeout=setTimeout(()=>fail(new Error('sensor export timed out')),60000);
try {console.log('Sensor scene export',await finished);}
finally {clearTimeout(timeout);const closed=new Promise(r=>chrome.once('close',r));chrome.kill();await closed;server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
