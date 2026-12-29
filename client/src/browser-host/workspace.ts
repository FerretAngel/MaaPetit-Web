/** Browser implementation of the original application data directory.
 * The Python filesystem keeps its original paths and account/UID selection.
 * There is exactly one workspace per origin, not a user-facing profile gate.
 */
export type FileMap = Record<string, Uint8Array>;
export interface WorkspaceLease {
  readonly files: FileMap;
  commit(changed: FileMap, deleted: string[]): Promise<void>;
  close(): Promise<void>;
}
export interface Workspace {
  begin(): Promise<WorkspaceLease>;
  read(path: string): Promise<Uint8Array | undefined>;
  list(prefix?: string): Promise<string[]>;
  replace(path: string, value: Uint8Array): Promise<void>;
  remove(path: string): Promise<void>;
  update(path: string, transform: (value?: Uint8Array) => Uint8Array): Promise<void>;
  transaction(paths: string[], transform: (files: FileMap) => FileMap): Promise<void>;
  legacyNames(): Promise<string[]>;
  importLegacy(name: string): Promise<void>;
}
const DB_NAME = 'MaaPetit-browser-workspace-v1';
const LEGACY_DB = 'MaaPetit-browser-state-v1';
const LOCK = DB_NAME + ':runtime';
const FILES = 'files';
const META = 'meta';
// These are data directories, never the original bundled application resources.
const BUNDLED = new Set(['src', 'resource', 'tasks', 'options', 'client', 'build', 'ai']);
const textEncoder = new TextEncoder();
interface StoredFile { bytes: Uint8Array; version: number }
interface OldProfile { files?: Record<string, unknown> }

export function dataPath(path: string): string {
  if (typeof path !== 'string' || path.length === 0 || path.startsWith('/') || /[\\:\x00-\x1f\x7f]/.test(path)) throw new Error('Invalid application data path');
  const parts = path.split('/');
  if (parts.length < 2 || parts.some(p => !p || p === '.' || p === '..') || BUNDLED.has(parts[0])) throw new Error('Path is outside the application data directory');
  return path;
}
function bytes(value: Uint8Array): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new Error('A file must contain bytes');
  return new Uint8Array(value);
}
function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed')); });
}
function completed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error??new Error('IndexedDB transaction aborted'));tx.onerror=()=>{};});
}
async function open(factory: IDBFactory): Promise<IDBDatabase> {
  const r = factory.open(DB_NAME, 1);
  r.onupgradeneeded = () => {r.result.createObjectStore(FILES); r.result.createObjectStore(META);};
  return request(r);
}
// Read the old store only on explicit application startup. Never write it,
// and never create it accidentally (onupgradeneeded aborts a missing DB).
async function oldDatabase(factory: IDBFactory): Promise<IDBDatabase | undefined> {
  if (typeof factory.databases === 'function') {
    if (!(await factory.databases()).some(d => d.name === LEGACY_DB)) return undefined;
  }
  const r = factory.open(LEGACY_DB);
  let missing = false;
  r.onupgradeneeded = () => { missing = true; r.transaction?.abort(); };
  try { const db = await request(r); if (!db.objectStoreNames.contains('profiles')) {db.close(); return undefined;} return db; }
  catch (error) {if (missing) return undefined; throw error;}
}
async function oldKeys(factory: IDBFactory): Promise<string[]> {
  const db = await oldDatabase(factory); if (!db) return [];
  try { return (await request(db.transaction('profiles','readonly').objectStore('profiles').getAllKeys())).filter((k): k is string => typeof k === 'string'); }
  finally { db.close(); }
}
async function oldFiles(factory: IDBFactory, name: string): Promise<FileMap> {
  const db=await oldDatabase(factory); if (!db) throw new Error('旧本地数据不存在');
  try {
    const record=await request(db.transaction('profiles','readonly').objectStore('profiles').get(name)) as OldProfile|undefined;
    if(!record) throw new Error('指定的旧本地档案不存在');
    const result:FileMap=Object.create(null);
    for(const [path,value] of Object.entries(record.files??{})) {
      // Old device-scoped calibration keys cannot be safely interpreted as
      // original filenames without their original scope. Leave them intact
      // in the read-only old database rather than applying them incorrectly.
      if ((path.startsWith('config/calibration-scopes/') || path.startsWith('config/calibration_scopes/')) || path.startsWith('config/browser-calibration/')) continue;
      // The old runtime only stored state JSON. Do not import credentials or
      // the desktop UI's config; those were not runtime files and may be secret.
      if (/password|credential|secret|web-devices|mxu-?MaaPetit\.json|(?:^|\/)mxu\.json/i.test(path)) continue;
      let normalized:string; try {normalized=dataPath(path);} catch {continue;}
      if(typeof value==='string') result[normalized]=textEncoder.encode(value);
      else if(value instanceof Uint8Array) result[normalized]=bytes(value);
    }
    return result;
  } finally {db.close();}
}
export function createWorkspace(factory:IDBFactory=globalThis.indexedDB, locks:LockManager=globalThis.navigator?.locks): Workspace {
  if(!factory||!locks) throw new Error('此浏览器不支持安全的本地数据存储（IndexedDB / Web Locks）');
  const connection = open(factory);
  async function seedLegacy(name?:string):Promise<void> {
    const db=await connection;
    const candidates=await oldKeys(factory);
    const chosen=name??(candidates.length===1?candidates[0]:undefined);
    const source=chosen?await oldFiles(factory,chosen):Object.create(null) as FileMap;
    const tx=db.transaction([FILES,META],'readwrite');const done=completed(tx);const fs=tx.objectStore(FILES), meta=tx.objectStore(META);
    const marker=await request(meta.get('legacy-source'));
    const existing=(await request(fs.getAllKeys())).filter(k=>typeof k==='string'&&!k.startsWith('logs/')&&!k.startsWith('config/browser-')&&!k.startsWith('config/mxu-'));
    const count=existing.length;
    if (name && (count!==0||typeof marker==='string')) {tx.abort();await done.catch(()=>{});throw new Error('当前本地数据已存在；为避免混合不同账户记录，不会自动合并旧档案。');}
    if (marker===undefined || name) {
      if(count===0&&chosen) for (const [path,contents] of Object.entries(source)) fs.put({bytes:contents,version:1} satisfies StoredFile,path);
      meta.put(chosen??null,'legacy-source');
    }
    await done;
  }
  // Initialization is serialized across tabs, independent of runtime sessions.
  const ready = locks.request(DB_NAME+':init', {mode:'exclusive'}, async()=> {
    const db=await connection;
    const marker=await request(db.transaction(META,'readonly').objectStore(META).get('legacy-source'));
    if (marker===undefined) await seedLegacy();
  });
  async function snapshot():Promise<Map<string,StoredFile>> {
    await ready; const db=await connection;const store=db.transaction(FILES,'readonly').objectStore(FILES);
    const result=new Map<string,StoredFile>();
    await new Promise<void>((resolve,reject)=>{
      const r=store.openCursor(); r.onerror=()=>reject(r.error);r.onsuccess=()=>{const c=r.result;if(!c){resolve();return;}const value=c.value as StoredFile;result.set(String(c.key),{bytes:bytes(value.bytes),version:value.version});c.continue();};
    });return result;
  }
  async function modify(path:string, transform:(old?:Uint8Array)=>Uint8Array|undefined) {
    path=dataPath(path);await ready;const db=await connection;const tx=db.transaction(FILES,'readwrite');const done=completed(tx);const fs=tx.objectStore(FILES);
    try{const old=await request(fs.get(path)) as StoredFile|undefined;const content=transform(old?bytes(old.bytes):undefined);if(content===undefined)fs.delete(path);else fs.put({bytes:bytes(content),version:(old?.version??0)+1} satisfies StoredFile,path);}
    catch(error){tx.abort();await done.catch(()=>{});throw error;}await done;
  }
  return {
    async begin() {
      await ready;
      let resolveRelease!:()=>void; const release=new Promise<void>(resolve=>{resolveRelease=resolve;});
      let resolveLease!:(l:WorkspaceLease)=>void, rejectLease!:(e:unknown)=>void;
      const entered=new Promise<WorkspaceLease>((resolve,reject)=>{resolveLease=resolve;rejectLease=reject;});
      let closed=false;let pending=Promise.resolve();
      const lockPromise=locks.request(LOCK,{mode:'exclusive'},async()=>{
        const base=await snapshot(); const files:FileMap=Object.create(null);
        for(const [path,file] of base)files[path]=bytes(file.bytes);
        resolveLease({files,commit(changed,deleted){
          if(closed)return Promise.reject(new Error('Workspace already closed'));
          // Captured immutable delta, never overwrite unrelated UI edits.
          let writes:Map<string,Uint8Array>, removals:Set<string>;
          try{writes=new Map(Object.entries(changed).map(([p,b])=>[dataPath(p),bytes(b)]));removals=new Set(deleted.map(dataPath));for(const path of writes.keys())if(removals.has(path))throw new Error('Conflicting file operations');}catch(e){return Promise.reject(e);}
          const operation=pending.then(async()=>{
            const db=await connection, tx=db.transaction(FILES,'readwrite'), done=completed(tx), fs=tx.objectStore(FILES);const after=new Map<string,StoredFile>();
            try{
              for(const path of [...writes.keys(),...removals]){
                const current=await request(fs.get(path)) as StoredFile|undefined;
                if(current?.version!==base.get(path)?.version)throw new Error(`本地数据在任务期间已被修改: ${path}`);
                if(removals.has(path))fs.delete(path);else {const file={bytes:writes.get(path)!,version:(current?.version??0)+1};fs.put(file,path);after.set(path,file);}
              }
            }catch(e){tx.abort();await done.catch(()=>{});throw e;}await done;
            for(const path of removals)base.delete(path);for(const [path,file]of after)base.set(path,file);
          });pending=operation.catch(()=>{});return operation;
        },async close(){if(!closed){closed=true;await pending;resolveRelease();}await lockPromise;}});
        await release;
      });
      void lockPromise.catch(rejectLease);return entered;
    },
    async read(path){path=dataPath(path);await ready;const db=await connection;const file=await request(db.transaction(FILES,'readonly').objectStore(FILES).get(path)) as StoredFile|undefined;return file?bytes(file.bytes):undefined;},
    async list(prefix=''){return [...(await snapshot()).keys()].filter(p=>p.startsWith(prefix)).sort();},
    replace(path,value){const b=bytes(value);return modify(path,()=>b);},
    remove(path){return modify(path,()=>undefined);},
    update(path,transform){return modify(path,transform);},
    async transaction(paths,transform){
      await ready;const db=await connection;const tx=db.transaction(FILES,'readwrite'),done=completed(tx),fs=tx.objectStore(FILES);
      try{
        const current:FileMap=Object.create(null),versions=new Map<string,number>();
        for(const path0 of paths){const path=dataPath(path0);const old=await request(fs.get(path)) as StoredFile|undefined;if(old){current[path]=bytes(old.bytes);versions.set(path,old.version);}}
        const changed=transform(current);
        for(const [path0,value]of Object.entries(changed)){const path=dataPath(path0);if(!paths.includes(path))throw Error('Unexpected transaction path');fs.put({bytes:bytes(value),version:(versions.get(path)??0)+1} satisfies StoredFile,path);}
      }catch(error){tx.abort();await done.catch(()=>{});throw error;}await done;
    },
    legacyNames:()=>oldKeys(factory),
    async importLegacy(name){await ready;await locks.request(DB_NAME+':init',{mode:'exclusive'},()=>seedLegacy(name));}
  };
}
