/** Browser implementation of the original Rust account-journal projection.
 * Reads the real original Python UTF-8 JSON records; no profile or task policy.
 */
import type { Workspace } from './workspace';
import { emitHostEvent } from './events';
import { projectRoot, runtimeRoot } from './mode';
type Files=Record<string,string>;
type Json=Record<string,unknown>;
const encoder=new TextEncoder(),decoder=new TextDecoder();
const object=(value:unknown):value is Json=>!!value&&typeof value==='object'&&!Array.isArray(value);
const account=(value:unknown):value is string=>typeof value==='string'&&(value==='default'||/^CN:[0-9]{6,32}$/.test(value));
function parse(files:Files,path:string):Json|null{const raw=files[path];if(raw===undefined)return null;const doc:unknown=JSON.parse(raw);if(!object(doc))throw Error('本地记录格式无效，未更改文件。');return doc;}
function accountPath(scope:string,key:string){if(!account(key))throw Error('账号 UID 无效。');return 'config/'+scope+'/'+(key==='default'?'default':key.replace('CN:','CN/'))+'.json';}
function keys(files:Files,...scopes:string[]){
 const result=new Set<string>();
 for(const name of Object.keys(files))for(const scope of scopes){
  const rest=name.startsWith('config/'+scope+'/')?name.slice(('config/'+scope+'/').length):'';
  if(rest==='default.json')result.add('default');
  else if(/^CN\/[0-9]{6,32}\.json$/.test(rest))result.add(rest.slice(0,-5).replace('CN/','CN:'));
 }
 return [...result].sort();
}
function activeAccount(files:Files){
 const index=parse(files,'config/accounts/index.json'),state=parse(files,'config/account_state.json');
 for(const value of [index?.active_game_account,state?.current_uid]){const key=typeof value==='string'?(/^\d{6,32}$/.test(value)?'CN:'+value:value):undefined;if(account(key)&&key!=='default')return key;}
 return null;
}
function choose(files:Files,requested:unknown,scopes:string[]){
 if(requested!==null&&requested!==undefined&&requested!==''&&!account(requested))throw Error('账号 UID 无效。');
 const active=activeAccount(files),known=keys(files,...scopes);
 return {active,known,selected:typeof requested==='string'&&requested?requested:(active??known[0]??'default')};
}
const harvestTotals=()=>({first_recorded_at:null,active_days:0,total_sessions:0,completed_sessions:0,total_catches:0,total_gold_rarity_catches:0,total_purple_catches:0,total_radiant_catches:0,total_new_catches:0,total_unidentified_catches:0,total_duration_secs:0,best_catches_per_hour:0,species:{}});
const fishingTotals=()=>({first_recorded_at:null,active_days:0,total_sessions:0,completed_sessions:0,total_casts:0,total_catches:0,total_gold_catches:0,total_purple_catches:0,total_gold_rarity_catches:0,total_radiant_catches:0,total_new_catches:0,total_unidentified_catches:0,total_eats:0,total_escaped:0,total_timeouts:0,total_duration_secs:0,best_catches_per_hour:0,fish:{},by_mode:{}});
function ledger(files:Files,scope:'fishing_stats'|'harvest_stats',key:string){
 const stored=parse(files,accountPath(scope,key));
 if(!stored)return scope==='fishing_stats'?{schema_version:1,scope,account_key:key,updated_at:null,migrations:['cleanup_v026_beta1_new_catches'],totals:fishingTotals(),days:{}}:{schema_version:1,scope,account_key:key,updated_at:null,kinds:{shore:{totals:harvestTotals(),days:{}},insect:{totals:harvestTotals(),days:{}}}};
 if(stored.schema_version!==1||(stored.scope!==undefined&&stored.scope!==scope)||(stored.account_key!==undefined&&stored.account_key!==key))throw Error('本地统计记录版本或账号不匹配。');
 if(scope==='fishing_stats'&&!object(stored.days))throw Error('本地钓鱼统计日记录格式无效。');
 if(scope==='harvest_stats'&&(!object(stored.kinds)||!object(stored.kinds.shore)||!object(stored.kinds.insect)))throw Error('本地收获统计格式无效。');
 return stored;
}
function countDays(value:unknown){if(!object(value)||!object(value.days))return 0;return Object.keys(value.days).length;}
export function statsFromFiles(files:Files,scope:'fishing_stats'|'harvest_stats',requested:unknown,multi=true){
 const {selected,active,known}=choose(files,requested,[scope]);
 const key=multi?selected:'default';
 const list=multi?[...new Set([...known,...(active?[active]:[])])]:['default'];
 return {selected_key:key,multi_account_enabled:multi,accounts:list.map(k=>{
  const doc=ledger(files,scope,k);
  const kinds=object(doc.kinds)?doc.kinds:{};
  const shore=countDays(kinds.shore),insect=countDays(kinds.insect);
  const union=new Set([...(object(kinds.shore)&&object(kinds.shore.days)?Object.keys(kinds.shore.days):[]),...(object(kinds.insect)&&object(kinds.insect.days)?Object.keys(kinds.insect.days):[])]).size;
  return {key:k,uid:k.startsWith('CN:')?k.slice(3):null,label:k.startsWith('CN:')?k.slice(3):'默认账号',days_count:scope==='fishing_stats'?countDays(doc):union,updated_at:typeof doc.updated_at==='string'?doc.updated_at:null,...(scope==='harvest_stats'?{shore_days_count:shore,insect_days_count:insect}:{})};
 }),stats:ledger(files,scope,key)};
}
function backpack(files:Files,key:string){
 const doc=parse(files,accountPath('backpack',key));if(!doc)return {sections:{},updated_at:null};
 if(doc.schema_version!==1||!object(doc.sections))throw Error('本地背包记录格式无效。');
 return {sections:doc.sections,updated_at:doc.updated_at??null};
}
export function backpackFromFiles(files:Files,requested:unknown){
 const {selected,active}=choose(files,requested,['accounts','backpack','cuisine']),data=backpack(files,selected);
 return {selected_key:selected,active_key:active,sections:Object.fromEntries(Object.entries(data.sections).filter(([key])=>key==='furniture'||key==='clothing'))};
}
export function cuisineFromFiles(files:Files,requested:unknown){
 const {selected,active,known}=choose(files,requested,['accounts','cuisine','backpack']);
 const own=parse(files,accountPath('cuisine',selected)),bag=backpack(files,selected);
 if(own&&(own.schema_version!==1||!object(own.recipes)))throw Error('本地料理记录格式无效。');
 const record:Json=own?{...own}:{schema_version:1,cooking_level:null,recipes:{},inventory:null,collected:null,collected_recipes:null,updated_at:null};
 if(bag.sections.ingredients!==undefined){if(!object(bag.sections.ingredients)||!object(bag.sections.ingredients.items))throw Error('本地食材库存格式无效。');record.inventory=bag.sections.ingredients;record.updated_at=[record.updated_at,bag.updated_at].filter((v):v is string=>typeof v==='string').sort().slice(-1)[0]??null;}
 return {selected_key:selected,active_key:active,accounts:[...new Set([...known,...(active?[active]:[]),selected])].map(key=>({key,uid:key.startsWith('CN:')?key.slice(3):null,is_active:key===active})),record};
}
// Original Rust cuisine/backpack storage semantics, including per-account and
// partial-scan carryover. These are host data projections, not task logic.
const validMaterial=(v:string)=>/^\d{1,10}$/.test(v);
const validRecipe=(v:string)=>v.length>0&&v.length<=64&&!/[\x00-\x1f\x7f]/.test(v);
const validCounts=(v:unknown):v is number[]=>Array.isArray(v)&&v.length>=1&&v.length<=3&&v.every(x=>typeof x==='number'&&Number.isInteger(x)&&x>=0&&x<=999999);
function requireRecord(v:unknown,message:string):Json{if(!object(v))throw Error(message);return v;}
function timestamp(){return new Date().toISOString();}
function writeSection(files:Files,key:string,name:string,value:unknown,stamp:string){
 const b=backpack(files,key);files[accountPath('backpack',key)]=JSON.stringify({schema_version:1,sections:{...b.sections,[name]:value},updated_at:stamp});
}
function patchCuisine(files:Files,body:unknown){
 const b=requireRecord(body,'料理记录修改格式无效。'),p=requireRecord(b.patch,'料理记录修改格式无效。');
 if(Object.keys(p).some(k=>!['cooking_level','recipes','inventory','collected','inventory_items','collected_recipes'].includes(k)))throw Error('料理记录修改格式无效。');
 const {selected_key:selected,record}=cuisineFromFiles(files,b.accountKey);const own=parse(files,accountPath('cuisine',selected)),moving=own?.inventory!=null;const stamp=timestamp();
 if('cooking_level'in p){if(p.cooking_level!==null&&(!Number.isInteger(p.cooking_level)||Number(p.cooking_level)<1||Number(p.cooking_level)>99))throw Error('烹饪等级无效。');record.cooking_level=p.cooking_level;}
 if('recipes'in p){
  const recipes=requireRecord(record.recipes,'料理记录格式无效。');
  for(const [id,change] of Object.entries(requireRecord(p.recipes,'料理记录修改格式无效。'))){
   if(!validRecipe(id))throw Error('菜谱编号无效。');if(change===null){delete recipes[id];continue;}
   const c=requireRecord(change,'菜谱状态无效。');const proficiency=c.proficiency??null;
   if(!['locked','unlocked'].includes(String(c.state))||proficiency!==null&&(c.state!=='unlocked'||!Number.isInteger(proficiency)||Number(proficiency)<0||Number(proficiency)>4))throw Error('菜谱状态无效。');
   recipes[id]={state:c.state,proficiency,source:c.source==='scan'?'scan':'manual',updated_at:stamp};
  }if(Object.keys(recipes).length>1024)throw Error('料理记录条目过多。');
 }
 if('inventory'in p){
  if(p.inventory===null)record.inventory=null;
  else{const inv=requireRecord(p.inventory,'库存格式无效。');const items=requireRecord(inv.items,'库存格式无效。');if(Object.keys(items).length>4096||Object.entries(items).some(([id,c])=>!validMaterial(id)||!validCounts(c)))throw Error('库存格式无效。');record.inventory={...inv,source:inv.source==='scan'?'scan':'manual',updated_at:typeof inv.updated_at==='string'?inv.updated_at:stamp};}
 }
 if('inventory_items'in p){
  const inv=record.inventory==null?{items:{}}:requireRecord(record.inventory,'料理记录格式无效。');const items=requireRecord(inv.items,'料理记录格式无效。');
  const edits=requireRecord(p.inventory_items,'库存修改格式无效。');
  for(const [id,value]of Object.entries(edits)){if(!validMaterial(id)||value!==null&&!validCounts(value))throw Error('库存数量无效。');if(value===null)delete items[id];else items[id]=value;}
  if(Object.keys(items).length>4096)throw Error('库存材料过多。');
  for(const field of ['carried','unread_levels'])if(object(inv[field])){for(const id of Object.keys(edits))delete inv[field][id];if(Object.keys(inv[field]).length===0){delete inv[field];if(field==='carried')delete inv.carried_at;}}
  if(Array.isArray(inv.unresolved)){const remaining=inv.unresolved.filter(v=>!object(v)||typeof v.material!=='string'||!(v.material in edits));if(remaining.length)inv.unresolved=remaining;else delete inv.unresolved;}
  inv.source='manual';inv.updated_at=stamp;record.inventory=inv;
 }
 if('collected'in p){
  if(p.collected===null)record.collected=null;else{
   const c=requireRecord(p.collected,'已收集食材格式无效。');if(!Array.isArray(c.items)||c.items.length>4096||c.items.some(v=>typeof v!=='string'||!validMaterial(v))||!Array.isArray(c.categories)||c.categories.some(v=>!['aquatic','coastal','crop','flower'].includes(String(v))))throw Error('已收集食材格式无效。');
   record.collected={items:[...new Set(c.items)].sort(),categories:[...new Set(c.categories)].sort(),source:c.source==='manual'?'manual':'album',updated_at:typeof c.updated_at==='string'?c.updated_at:stamp};
  }
 }
 if('collected_recipes'in p){
  const existing=object(record.collected_recipes)&&Array.isArray(record.collected_recipes.items)?record.collected_recipes.items:[];
  const ids=new Set(existing);for(const [id,collected]of Object.entries(requireRecord(p.collected_recipes,'图鉴收集修改格式无效。'))){if(!validRecipe(id)||typeof collected!=='boolean')throw Error('图鉴收集修改格式无效。');if(collected)ids.add(id);else ids.delete(id);}
  if(ids.size>1024)throw Error('料理记录条目过多。');record.collected_recipes={items:[...ids].sort(),updated_at:stamp};
 }
 record.updated_at=stamp;
 const inventoryOnly=(k:string)=>k==='inventory'||k==='inventory_items';
 if(moving||Object.keys(p).some(inventoryOnly))writeSection(files,selected,'ingredients',record.inventory,stamp);
 if(moving||!Object.keys(p).every(inventoryOnly)){const persisted={...record};delete persisted.inventory;files[accountPath('cuisine',selected)]=JSON.stringify(persisted);}
 return cuisineFromFiles(files,selected);
}
function patchBackpack(files:Files,body:unknown){
 const b=requireRecord(body,'背包扫描结果格式无效。');if(!account(b.accountKey))throw Error('背包扫描结果没有写明是哪个账号的。');
 const key=b.accountKey,stamp=timestamp(),scanned=requireRecord(b.sections,'背包扫描结果格式无效。'),before=backpack(files,key).sections;
 for(const [name,v]of Object.entries(scanned)){
  if(!['furniture','clothing'].includes(name))throw Error('背包扫描结果格式无效。');const scan=requireRecord(v,'背包扫描结果格式无效。'),items=requireRecord(scan.items,'背包扫描结果格式无效。');
  if(Object.keys(items).length>4096||Object.entries(items).some(([id,n])=>!validMaterial(id)||n!==null&&(!Number.isInteger(n)||Number(n)<1||Number(n)>999999))||!Number.isInteger(scan.unknown)||Number(scan.unknown)<0||Number(scan.unknown)>999999)throw Error('背包扫描结果格式无效。');
  const section:Json={items,unknown:scan.unknown,source:'scan',updated_at:stamp},previous=before[name];
  if(Number(scan.unknown)>0&&object(previous)){
   const kept:Json={};let oldest:string|undefined;
   for(const [field,time]of [['items','updated_at'],['carried','carried_at']]){const counts=previous[field],at=previous[time];if(!object(counts)||typeof at!=='string')continue;
    for(const [id,count]of Object.entries(counts).sort(([a],[b])=>a.localeCompare(b)))if(Object.keys(kept).length<4096&&!(id in items)&&!(id in kept)){kept[id]=count;oldest=oldest&&oldest<at?oldest:at;}
   }
   if(oldest){section.carried=kept;section.carried_at=oldest;}
  }
  writeSection(files,key,name,section,stamp);
 }
 return backpackFromFiles(files,key);
}
const wishPath=(key:string)=>accountPath('wishlist',key);
function cleanWish(v:unknown){if(!object(v)||Object.keys(v).some(k=>k!=='count'&&k!=='way')||!Number.isInteger(v.count)||Number(v.count)<1||Number(v.count)>999||v.way!=null&&!['craft','glenn'].includes(String(v.way)))throw Error('想要的件数或购买方式无效。');return {count:v.count,...(v.way==null?{}:{way:v.way})};}
function readWishes(files:Files,key:string){const doc=parse(files,wishPath(key));if(!doc)return null;if(doc.schema_version!==1||!object(doc.wishes))throw Error('愿望单文件格式无效。');return Object.fromEntries(Object.entries(doc.wishes).map(([id,v])=>{if(!/^\d{1,10}$/.test(id))throw Error('物品编号无效。');return [id,cleanWish(v)];}));}
export function wishlistFromFiles(files:Files){
 const key=activeAccount(files)??'default';return {account_key:key,wishes:readWishes(files,key)??(key==='default'?null:readWishes(files,'default'))??{}};
}
export function patchWishlist(files:Files,body:unknown){
 if(!object(body)||!account(body.accountKey)||!object(body.changes))throw Error('愿望单修改格式无效。');
 const key=body.accountKey==='default'?(activeAccount(files)??'default'):body.accountKey;
 const own=readWishes(files,key),moving=!own&&key!=='default'&&readWishes(files,'default')!==null;
 const wishes={...(own??(moving?readWishes(files,'default'):null)??{})};
 for(const [id,change] of Object.entries(body.changes)){if(!/^\d{1,10}$/.test(id))throw Error('物品编号无效。');if(change===null)delete wishes[id];else wishes[id]=cleanWish(change);}
 if(Object.keys(wishes).length>2048)throw Error('愿望单最多2048种物品。');
 if(moving)delete files[wishPath('default')];
 files[wishPath(key)]=JSON.stringify({schema_version:1,wishes,updated_at:new Date().toISOString()});
 return {account_key:key,wishes};
}
const GROUPS='config/cuisine/ingredient_groups.json';
function cleanGroup(id:string,value:unknown){
 if(!/^u-[a-z0-9-]{1,30}$/.test(id)||!object(value)||typeof value.name!=='string'||!value.name.trim()||[...value.name.trim()].length>24||/[\u0000-\u001f\u007f-\u009f]/.test(value.name)||!Array.isArray(value.items)||value.items.length>1024)throw Error('食材组名称或格式无效。');
 const seen=new Set<string>(),items=value.items.map((item:unknown)=>{
  if(!object(item)||Object.keys(item).some(k=>k!=='id'&&k!=='max_stars')||typeof item.id!=='string'||!/^\d{1,10}$/.test(item.id)||seen.has(item.id)||item.max_stars!=null&&(typeof item.max_stars!=='number'||![1,2,3].includes(item.max_stars)))throw Error('食材组食材无效。');
  seen.add(item.id);return {id:item.id,...(item.max_stars==null?{}:{max_stars:item.max_stars})};
 });
 return {id,name:value.name.trim(),items};
}
export function groupsFromFiles(files:Files){
 const doc=parse(files,GROUPS);if(!doc)return {groups:[]};
 if(doc.schema_version!==1||!Array.isArray(doc.groups))throw Error('食材组文件格式无效。');
 return {groups:doc.groups.map(g=>{if(!object(g)||typeof g.id!=='string')throw Error('食材组格式无效。');return cleanGroup(g.id,g);})};
}
export function patchGroups(files:Files,body:unknown){
 if(!object(body)||!object(body.groups))throw Error('食材组修改格式无效。');
 const groups=groupsFromFiles(files).groups;
 for(const [id,change] of Object.entries(body.groups)){const index=groups.findIndex(g=>g.id===id);if(change===null){if(index>=0)groups.splice(index,1);continue;}const next=cleanGroup(id,change);if(index>=0)groups[index]=next;else groups.push(next);}
 if(groups.length>50)throw Error('食材组最多50个。');
 files[GROUPS]=JSON.stringify({schema_version:1,groups,updated_at:new Date().toISOString()});return {groups};
}

async function readData(storage:Workspace):Promise<Files>{
 const files:Files={};for(const path of await storage.list('config/')){
   if(!path.endsWith('.json')||path.startsWith('config/browser-')||path.includes('mxu-')) continue;
   const bytes=await storage.read(path);if(bytes)files[path]=decoder.decode(bytes);
 }return files;
}
async function mutate<T>(storage:Workspace,mutation:(files:Files)=>T):Promise<T>{
 const lease=await storage.begin();
 try{
   const files:Files={};for(const [path,b] of Object.entries(lease.files))if(path.startsWith('config/')&&path.endsWith('.json'))files[path]=decoder.decode(b);
   const before={...files};const result=mutation(files);
   const changed=Object.fromEntries(Object.entries(files).filter(([path,v])=>before[path]!==v).map(([path,v])=>[path,encoder.encode(v)]));
   await lease.commit(changed,Object.keys(before).filter(path=>!(path in files)));
   return result;
 }finally{await lease.close();}
}
async function accountState(files:Files){
 const index=parse(files,'config/accounts/index.json'),key=index?.active_game_account;
 const selected=account(key)&&key!=='default'?key:null;
 const role=selected?parse(files,accountPath('accounts',selected)):null;
 if(selected&&(!role||role.schema_version!==3||role.uid!==selected.slice(3)||role.region!=='CN'))throw Error('当前 UID 的账号存档缺失或无效，请恢复对应 JSON。');
 const source=role??parse(files,'config/account_state.json');
 const blessing=object(source?.blessing)?source.blessing:{inventory:parse(files,'config/blessing/inventory.json'),last_scan:parse(files,'config/blessing/last_scan.json')};
 const latest=[blessing.inventory,blessing.last_scan].filter(object).sort((a,b)=>String(object(b.record)?b.record.updated_at:'').localeCompare(String(object(a.record)?a.record.updated_at:'')))[0];
 const summary=latest?Object.fromEntries(Object.entries(latest).filter(([key])=>!['organization','excluded_items','unresolved','items'].includes(key))):null;
 const wardrobe=object(source?.wardrobe)?structuredClone(source.wardrobe):{};
 for(const name of ['inventory','last_scan'])if(object(wardrobe[name])&&object(wardrobe[name].parts))for(const item of Object.values(wardrobe[name].parts))if(object(item))delete item.items;
 const catalog=await fetch(runtimeRoot + '/manifest.json').then(r=>{if(!r.ok)throw Error('原项目资源清单不可用');return r.json() as Promise<{files:string[]}>;});
 const load=async(name:string)=>{const filename='resource/data/'+name+'.json';if(!catalog.files.includes(filename))return null;const response=await fetch(projectRoot+'/'+filename);if(!response.ok)throw Error('原项目资源不可用: '+name);return response.json();};
 return {account_key:selected,uid:role?.uid??null,tasks:source?.tasks??{},observations:source?.observations??{},blessing:summary,wardrobe,catalog:await load('blessing_catalog'),rotation:await load('xinghai_rotation')};
}
// The original redemption catalog endpoint is public; normal offline views use
// the actual browser cache or the bundled original catalog. Explicit refresh
// may attempt this URL without account data, and reports CORS/network failure.
const catalogUrl='https://petiti-planet.holyfox.net/api/codes';
const catalogPath='config/redeem_codes_cache.json';
function parseCatalog(value:unknown){
 const codes=Array.isArray(value)?value:object(value)&&Array.isArray(value.codes)?value.codes:[];
 const seen=new Set<string>(),parsed:{code:string;reward:string;all_rewards:string;expires_at:string}[]=[];
 for(const raw of codes){const entry=typeof raw==='string'?{code:raw}:object(raw)?raw:{};const code=typeof entry.code==='string'?entry.code.trim():'';
  if(!code||seen.has(code))continue;seen.add(code);parsed.push({code,reward:typeof entry.reward==='string'?entry.reward.trim():'',all_rewards:typeof entry.all_rewards==='string'?entry.all_rewards.trim():'',expires_at:typeof entry.expires_at==='string'?entry.expires_at.trim():''});}
 return {author:object(value)&&typeof value.author==='string'?value.author.trim():'',codes:parsed};
}
function expired(text:string){const value=text.trim().replaceAll('/','-');if(!value)return false;const normalized=/^\d{4}-\d{2}-\d{2}$/.test(value)?value+'T23:59:59+08:00':/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/.test(value)?value.replace(' ','T')+'+08:00':value;
 const parsed=Date.parse(normalized);return Number.isFinite(parsed)&&Date.now()>parsed;
}
function normalizeAccount(raw:string){const key=raw.trim();return /^[0-9]{6,32}$/.test(key)?'CN:'+key:account(key)?key:'default';}
function bucketRecords(value:unknown){
 const bucket=object(value)?value:{},rows:Record<string,{status:'redeemed'|'invalid';updated_at:string|null;message:string}>={};
 if(Array.isArray(bucket.redeemed_codes))for(const raw of bucket.redeemed_codes){if(typeof raw==='string'&&raw.trim())rows[raw.trim()]={status:'redeemed',updated_at:null,message:''};}
 if(object(bucket.redeemed_records))for(const [raw,record]of Object.entries(bucket.redeemed_records)){if(!raw.trim()||!object(record))continue;rows[raw.trim()]={status:record.status==='invalid'?'invalid':'redeemed',updated_at:typeof record.updated_at==='string'?record.updated_at:null,message:typeof record.message==='string'?record.message.trim():''};}
 return rows;
}
async function redeemView(storage:Workspace,files:Files,requested:unknown,force:boolean){
 let cached=parse(files,catalogPath),source:'cache'|'builtin'|'remote'='cache',error:string|null=null;
 if(force){try{const response=await fetch(catalogUrl,{credentials:'omit',signal:AbortSignal.timeout(10000)});if(!response.ok)throw Error('HTTP '+response.status);const catalog=parseCatalog(await response.json());if(!catalog.codes.length)throw Error('兑换码目录为空');cached={schema_version:1,source_url:catalogUrl,...catalog,fetched_at:timestamp()};await storage.replace(catalogPath,encoder.encode(JSON.stringify(cached)));source='remote';}catch(e){error='远程兑换码目录不可用，使用本地目录。'+String(e);}}
 if(!cached||!parseCatalog(cached).codes.length){const r=await fetch(projectRoot+'/resource/data/redeem_codes.json');if(!r.ok)throw Error('原项目兑换码目录不可用');cached=await r.json() as Json;source='builtin';}
 const catalog=parseCatalog(cached),legacy=parse(files,'config/account_state.json'),accounts=object(legacy?.accounts)?legacy.accounts:{};
 const active=activeAccount(files),known=keys(files,'accounts','fishing_stats'),records:Record<string,ReturnType<typeof bucketRecords>>={},updated:Record<string,string|null>={};
 for(const [raw,bucket]of Object.entries(accounts)){const k=normalizeAccount(raw);records[k]={...records[k],...bucketRecords(bucket)};
  if(object(bucket)){const stamp=[bucket.redeem_updated_at,bucket.last_seen_at,bucket.updated_at].find(v=>typeof v==='string');if(typeof stamp==='string'&&(!updated[k]||updated[k]!<stamp))updated[k]=stamp;}}
 const list=[...new Set([...known,...Object.keys(records).filter(k=>k!=='default'||Object.keys(records[k]).length),...(active?[active]:[])])];
 if(!list.length)list.push('default');
 list.sort((a,b)=>Number(a==='default')-Number(b==='default')||Number(b===active)-Number(a===active)||String(updated[b]??'').localeCompare(String(updated[a]??''))||a.localeCompare(b));
 const selected=typeof requested==='string'&&account(requested)?requested:(active??list[0]??'default');if(!list.includes(selected))list.push(selected);
 const own=records[selected]??{},activeCodes=catalog.codes.filter(e=>!expired(e.expires_at));
 const codes=catalog.codes.map(e=>{const record=own[e.code],is_expired=expired(e.expires_at);return {...e,is_expired,status:record?.status??(is_expired?'expired':'available'),redeemed_at:record?.updated_at??null,record_message:record?.message??''};});
 const order=['available','redeemed','invalid','expired'];codes.sort((a,b)=>order.indexOf(a.status)-order.indexOf(b.status));
 const summary=Object.fromEntries(order.map(k=>[k,codes.filter(c=>c.status===k).length]));
 return {selected_key:selected,active_key:active,accounts:list.map(key=>({key,uid:key.startsWith('CN:')?key.slice(3):null,label:key.startsWith('CN:')?'UID '+key.slice(3):'默认记录',redeemed_count:activeCodes.filter(c=>records[key]?.[c.code]).length,total_active_count:activeCodes.length,updated_at:updated[key]??null,is_active:key===active})),catalog:{author:catalog.author,source,fetched_at:cached.fetched_at??cached.updated_at??null,stale:source==='builtin'||error!==null,error},summary:{...summary,activeTotal:activeCodes.length,total:codes.length},codes,custom_redeemed:Object.entries(own).filter(([code])=>!codes.some(c=>c.code===code)).map(([code,v])=>({code,status:v.status,redeemed_at:v.updated_at,record_message:v.message}))};
}
function patchRedeem(files:Files,body:unknown){
 const b=requireRecord(body,'兑换码格式无效。'),code=typeof b.code==='string'?b.code.trim():'',key=b.accountKey??'default';
 if(!code||code.length>64||/[\x00-\x1f\x7f]/.test(code)||!account(key)||typeof b.redeemed!=='boolean')throw Error('兑换码或账号格式无效。');
 const path='config/account_state.json',state=parse(files,path)??{current_uid:null,accounts:{}},accounts=object(state.accounts)?state.accounts:{};state.accounts=accounts;
 const bucket=object(accounts[key])?accounts[key]:{};accounts[key]=bucket;
 const owned=bucketRecords(bucket);
 if(key!=='default'&&object(accounts[key.slice(3)])){const legacy=accounts[key.slice(3)] as Json;for(const [c,rec]of Object.entries(bucketRecords(legacy)))if(!(c in owned))owned[c]=rec;for(const field of ['redeemed_codes','redeemed_records','redeem_updated_at'])delete legacy[field];if(!Object.keys(legacy).length)delete accounts[key.slice(3)];}
 const now=timestamp();if(b.redeemed)owned[code]={status:'redeemed',message:'手动标记已兑换',updated_at:now};else delete owned[code];
 bucket.redeemed_codes=Object.keys(owned);bucket.redeemed_records=owned;bucket.redeem_updated_at=now;files[path]=JSON.stringify(state);return key;
}
export async function requestAccountData(storage:Workspace,method:string,url:URL,body:unknown,multi:boolean){
 const path=url.pathname.slice(4),requested=url.searchParams.get('accountKey')??url.searchParams.get('account_key');
 if(method==='GET'){
  const files=await readData(storage);
  switch(path){
   case '/account-state':return accountState(files);
   case '/redeem-codes':return redeemView(storage,files,requested,url.searchParams.get('forceRefresh')==='true');
   case '/fishing-stats':return statsFromFiles(files,'fishing_stats',requested,multi);
   case '/harvest-stats':return statsFromFiles(files,'harvest_stats',requested,multi);
   case '/backpack':return backpackFromFiles(files,requested);
   case '/cuisine-record':return cuisineFromFiles(files,requested);
   case '/wishlist':return wishlistFromFiles(files);
   case '/ingredient-groups':return groupsFromFiles(files);
  }
 }
 if(method==='POST'&&(path==='/fishing-stats/clear'||path==='/harvest-stats/clear')){
  const scope=path.includes('fishing')?'fishing_stats':'harvest_stats';
  const result=await mutate(storage,files=>{
   const key=multi?choose(files,requested,[scope]).selected:'default';
   const previous=ledger(files,scope,key);
   const blank=ledger({},scope,key);
   const kind=url.searchParams.get('kind');
   if(scope==='harvest_stats'&&kind){
    if(kind!=='shore'&&kind!=='insect')throw Error('无效的收获统计分类。');
    if(!object(previous.kinds)||!object(blank.kinds))throw Error('原收获统计格式无效。');
    previous.kinds[kind]=blank.kinds[kind];previous.updated_at=new Date().toISOString();files[accountPath(scope,key)]=JSON.stringify(previous);
   }else files[accountPath(scope,key)]=JSON.stringify(blank);
   return statsFromFiles(files,scope,key,multi);
  });emitHostEvent({type:scope==='fishing_stats'?'fishing-stats-changed':'harvest-stats-changed'});return result;
 }
 if(method==='POST'&&path==='/stats-accounts/delete'){
  if(!object(body)||!account(body.accountKey)||body.accountKey==='default')throw Error('仅支持移除指定 UID 统计');
  const key=body.accountKey,uid=key.slice(3);
  const result=await mutate(storage,files=>{
   delete files[accountPath('fishing_stats',key)];delete files[accountPath('harvest_stats',key)];
   const legacy=parse(files,'config/account_state.json');
   if(legacy){if(legacy.current_uid===key||legacy.current_uid===uid)legacy.current_uid=null;
    if(object(legacy.accounts))for(const candidate of [key,uid]){const a=legacy.accounts[candidate];if(object(a)){delete a.fishing_footprints_scheduled_claim;if(Object.keys(a).every(k=>k==='last_seen_at'))delete legacy.accounts[candidate];}}
    files['config/account_state.json']=JSON.stringify(legacy);}
   return {fishing:statsFromFiles(files,'fishing_stats',null,multi),harvest:statsFromFiles(files,'harvest_stats',null,multi)};
  });emitHostEvent({type:'fishing-stats-changed'});emitHostEvent({type:'harvest-stats-changed'});return result;
 }
 if(method==='POST'&&path==='/redeem-codes/status'){const key=await mutate(storage,f=>patchRedeem(f,body));emitHostEvent({type:'redeem-codes-changed'});return redeemView(storage,await readData(storage),key,false);}
 if(method==='POST'&&path==='/cuisine-record'){const result=await mutate(storage,f=>patchCuisine(f,body));emitHostEvent({type:'cuisine-record-changed'});return result;}
 if(method==='POST'&&path==='/backpack/scan'){const result=await mutate(storage,f=>patchBackpack(f,body));emitHostEvent({type:'cuisine-record-changed'});return result;}
 if(method==='POST'&&path==='/wishlist'){const result=await mutate(storage,f=>patchWishlist(f,body));emitHostEvent({type:'wishlist-changed'});return result;}
 if(method==='POST'&&path==='/ingredient-groups'){const result=await mutate(storage,f=>patchGroups(f,body));emitHostEvent({type:'cuisine-record-changed'});return result;}
 throw Object.assign(Error('该原生数据操作尚未接通。原文件未改动。'),{status:501});
}
