/** Device credentials are stored only locally, encrypted with a non-exportable
 * browser-origin key. This protects stored bytes, not a compromised live origin.
 */
type Saved = {deviceId:string; iv:Uint8Array; ciphertext:ArrayBuffer};
function db():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{const r=indexedDB.open('MaaPetit-CrossDesk-local-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('credentials');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
}
async function get<T>(key:string):Promise<T|undefined>{
  const d=await db();try{return await new Promise<T|undefined>((resolve,reject)=>{const r=d.transaction('credentials').objectStore('credentials').get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}finally{d.close();}
}
async function put(key:string,value:unknown){
  const d=await db();try{await new Promise<void>((resolve,reject)=>{const t=d.transaction('credentials','readwrite');if(value===undefined)t.objectStore('credentials').delete(key);else t.objectStore('credentials').put(value,key);t.oncomplete=()=>resolve();t.onerror=()=>reject(t.error);t.onabort=()=>reject(t.error);});}finally{d.close();}
}
async function key():Promise<CryptoKey>{
  return navigator.locks.request('MaaPetit-CrossDesk-credential-key',async()=>{
    const existing=await get<CryptoKey>('key');if(existing)return existing;
    const fresh=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);await put('key',fresh);return fresh;
  });
}
export async function readSavedConnection():Promise<{deviceId:string;password:string;remember:boolean}>{
  const deviceId=await get<string>('deviceId')??'';
  const saved=await get<Saved>('saved');
  if(!saved||saved.deviceId!==deviceId)return {deviceId,password:'',remember:false};
  const encryptionKey=await get<CryptoKey>('key');
  if(!encryptionKey)return {deviceId,password:'',remember:false};
  const buffer=await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(saved.iv),additionalData:new TextEncoder().encode(deviceId)},encryptionKey,saved.ciphertext);
  return {deviceId,password:new TextDecoder().decode(buffer),remember:true};
}
export async function saveConnection(deviceId:string,password:string,remember:boolean){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  if(remember){
    const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(deviceId)},await key(),new TextEncoder().encode(password));await put('saved',{deviceId,iv,ciphertext} satisfies Saved);
  }else await put('saved',undefined);
  await put('deviceId',deviceId);
}
/**
 * 同一事务中移除本地连接信息。保留 QQ 配置共用的加密密钥。
 * @param {boolean} [includeDevice] 是否同时忘记设备编号。
 * @returns {Promise<void>} 凭据存储提交后完成。
 */
export async function forgetConnection(includeDevice = false): Promise<void> {
  const database = await db();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('credentials', 'readwrite');
      const store = transaction.objectStore('credentials');
      store.delete('saved');
      if (includeDevice) store.delete('deviceId');
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

/** Protect QQ secrets at rest with the same non-exportable origin key. */
export async function transformQQ(config:import('@/types/config').MxuConfig,mode:'save'|'load'){
  const copy=structuredClone(config);
  for(const item of copy.settings.externalNotification?.configs??[]){
    if(item.type!=='qqBot'||!item.appSecret)continue;
    const prefix='qq-aes-v1:';
    const additionalData=new TextEncoder().encode(JSON.stringify(['qq',item.id,item.appId,item.userOpenid]));
    if(mode==='save'){
      const iv=crypto.getRandomValues(new Uint8Array(12));
      const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},await key(),new TextEncoder().encode(item.appSecret));
      item.appSecret=prefix+btoa(String.fromCharCode(...iv,...new Uint8Array(data)));
    }else if(item.appSecret.startsWith(prefix)){
      const bytes=Uint8Array.from(atob(item.appSecret.slice(prefix.length)),c=>c.charCodeAt(0));
      const data=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData},await key(),bytes.slice(12));
      item.appSecret=new TextDecoder().decode(data);
    }
  }
  return copy;
}
