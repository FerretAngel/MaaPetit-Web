import {spawnSync} from 'node:child_process';
import {cp,mkdir,readFile,readdir,writeFile,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dest=path.resolve(repo,'client',process.env.MAAPETIT_BUILD_DIR??'dist-browser');
const pyodide=process.env.MAAPETIT_PYODIDE_DIR??path.join(repo,'.local/pyodide');
const digestFile=process.env.MAAPETIT_PYODIDE_SHA256??path.join(repo,'port/runtime/pyodide.sha256');
const pythonHashes=(await readFile(digestFile,'utf8')).trim().split('\n').map(line=>line.split(/\s+/));
for(const [sha,name] of pythonHashes){
 const data=await readFile(path.join(pyodide,name));
 if(createHash('sha256').update(data).digest('hex')!==sha)throw Error('Pyodide dependency mismatch: '+name);
}
const build=spawnSync('pnpm',['exec','vite','build','--mode','browser-local','--outDir',dest,'--emptyOutDir'],{cwd:path.join(repo,'client'),stdio:'inherit'});
if(build.status!==0)process.exit(build.status??1);
async function copy(source,target){
 await mkdir(path.dirname(path.join(dest,target)),{recursive:true});
 await cp(path.resolve(repo,source),path.join(dest,target),{recursive:true,dereference:true});
}
for(const name of ['interface.json','tasks','options','resource','README.md','README.en.md','CHANGELOG.md','LICENSE','THIRD_PARTY_NOTICES.md','licenses']){
 await copy(name,'maapetit-project/'+name);
}
for(const name of ['manifest.json','python.zip'])await copy('port/runtime/assets/'+name,'runtime-assets/'+name);
for(const [,name]of pythonHashes)await copy(path.join(pyodide,name),'runtime-assets/pyodide/'+name);
for(const name of ['engine.js','engine.wasm'])await copy('port/engine/wasm/'+name,'runtime-assets/engine/'+name);
for(const name of ['index.mjs','model-host.mjs','ort-bridge'])await copy('port/engine/src/'+name,'runtime-assets/engine/src/'+name);
for(const name of ['index.mjs','python.mjs','worker.js'])await copy('port/runtime/'+name,'runtime-assets/runtime/'+name);
for(const name of ['audio-host.mjs','pcm-worklet.js'])await copy('port/audio/'+name,'runtime-assets/audio/'+name);
for(const name of ['ort.wasm.min.mjs','ort-wasm-simd-threaded.mjs','ort-wasm-simd-threaded.wasm']){
 await copy('port/engine/node_modules/onnxruntime-web/dist/'+name,'runtime-assets/engine/node_modules/onnxruntime-web/dist/'+name);
}
await cp(path.join(repo,'web-adapters/remote-io/vendor/crossdesk'),path.join(dest,'crossdesk-client'),{recursive:true,filter:p=>!['tests','scripts','.git'].includes(path.basename(p))});
const files=[];
async function list(dir){for(const name of await readdir(path.join(dest,dir))){const rel=path.join(dir,name);if((await stat(path.join(dest,rel))).isDirectory())await list(rel);else files.push(rel);}}
await list('');
const hashes=[];
for(const name of files.sort())hashes.push(createHash('sha256').update(await readFile(path.join(dest,name))).digest('hex')+'  '+name);
await writeFile(path.join(dest,'BUILD-SHA256.txt'),hashes.join('\n')+'\n');
console.log('Browser local production assets:',files.length,dest);
