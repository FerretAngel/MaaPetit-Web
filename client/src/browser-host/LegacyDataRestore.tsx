import { useEffect, useState } from 'react';
import { importLegacyProfile, legacyProfileNames } from './host';

export function LegacyDataRestore(){
  const [names,setNames]=useState<string[]>([]);
  const [selected,setSelected]=useState('');
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  useEffect(()=>{void legacyProfileNames().then(n=>{setNames(n);setSelected(n[0]??'');}).catch(()=>{});},[]);
  if(names.length<2)return null;
  return <div className="space-y-2 rounded-lg border border-border p-3">
    <div className="text-sm font-medium">恢复旧浏览器本地记录（可选）</div>
    <p className="text-xs text-text-muted">原项目根据画面识别的 UID 自动区分游戏账号，不需要选择档案。旧版本的多份档案仍完整保留。若尚无新记录，可恢复其中一份，不覆盖或合并有冲突的已有记录。</p>
    <select className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-bg-tertiary" value={selected} onChange={e=>setSelected(e.target.value)} disabled={busy}>{names.map(name=><option key={name}>{name}</option>)}</select>
    <button className="px-3 py-1.5 rounded-lg border border-border hover:bg-bg-hover disabled:opacity-60" type="button" disabled={busy||!selected} onClick={async()=>{setBusy(true);setMessage('');try{await importLegacyProfile(selected);setMessage('所选旧记录已恢复，旧档案仍保留。');}catch(error){setMessage(error instanceof Error?error.message:String(error));}finally{setBusy(false);}}}>恢复所选记录</button>
    {message&&<div role="status" className="text-xs">{message}</div>}
  </div>;
}
