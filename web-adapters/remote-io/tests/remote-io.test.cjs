// No real signaling/remote device. The real pinned ControlManager.send() is
// exercised against a synthetic ordered local data channel in a VM, with
// generic desktop coordinates and standard keys, not business-specific actions.
const {test}=require('node:test'), assert=require('node:assert/strict'), vm=require('node:vm'), fs=require('node:fs'), path=require('node:path');
const {RemoteController}=require(process.env.IO_BUILD+'/controller.js');
const official=fs.readFileSync(path.join(__dirname,'../vendor/crossdesk/control.js'),'utf8');
function fakeChannel(messages){return {label:'data-stream',readyState:'open',ordered:true,maxPacketLifeTime:null,maxRetransmits:null,bufferedAmount:0,send(payload){messages.push(JSON.parse(payload))}}}
function fixture(){
 const surface=()=>({style:{},addEventListener(){},getBoundingClientRect(){return {left:0,top:0,right:1000,bottom:500,width:1000,height:500}},closest(){return null},contains(){return false}});
 const v=surface(),panel=surface(),document={...surface(),getElementById:n=>n==='video'?v:n==='connected-panel'?panel:null,querySelectorAll:()=>[]};
 const window={CROSSDESK_CONFIG:{thinEmbedded:true},matchMedia:()=>({matches:false}),PointerEvent:function(){}};
 vm.runInNewContext(official,{window,document,console,Date,setTimeout,clearTimeout});
 const control=window.CrossDeskControl,messages=[],channel=fakeChannel(messages);
 const snap={active:true,connected:true,networkReady:true,channel,peer:{},track:{readyState:'live',muted:false},displayId:0,physicalDisplay:null,relative:null,ice:'connected',width:1280,height:720,sequence:1,frameAt:Date.now(),video:{videoWidth:1280,videoHeight:720,readyState:2},audioTrack:null};
 control.setDataChannel(channel);
 let beforeChange;
 const peer={snapshot:()=>({...snap}),start:async()=>{},stop:()=>{beforeChange?.();snap.active=false;},onBeforeChange(fn){beforeChange=fn;},send(p,c){return control.dataChannel===c&&c.readyState==='open'&&control.send(p)===true;}};
 const ctl=new RemoteController(()=>peer);
 const replace=(fresh)=>{beforeChange();control.setDataChannel(fresh);snap.channel=fresh;};
 // Tests model capture shape only and not remote pixels; actual browser canvas requires browser integration.
 global.document={createElement:()=>({width:0,height:0,getContext:()=>({canvas:{},drawImage(){},getImageData(){return {data:new Uint8ClampedArray(snap.width*snap.height*4)}}})})};
 return {ctl,peer,channel,snap,messages,control,replace};
}
const connect=f=>f.ctl.connect({deviceId:'synthetic',password:'000000'});
test('actual official reliable wire uses all standard edges, native scroll, valid VK numbers',async()=>{
 const f=fixture();await connect(f);try{await f.ctl.capture();assert.equal(f.ctl.click(351,197).ok,true);assert.equal(f.ctl.touchDown(10,20).ok,true);assert.equal(f.ctl.touchMove(111,99).ok,true);assert.equal(f.ctl.touchUp().ok,true);
 for(const key of [8,9,13,16,17,18,27,32,37,38,39,40,65,90,113,114,116,160,161,162,163]){assert.equal(f.ctl.keyDown(key).ok,true);assert.equal(f.ctl.keyUp(key).ok,true);}
 assert.equal(f.ctl.scroll(120,-120).ok,true);
 const mouse=f.messages.filter(x=>x.type===0);assert.deepEqual(mouse.map(x=>x.mouse.flag),[1,2,1,0,2,7,8]);assert.deepEqual(mouse[3].mouse,mouse[4].mouse && {...mouse[4].mouse,flag:0});assert.equal(mouse[5].mouse.s,-1);assert.equal(mouse[6].mouse.s,1);}
 finally{f.ctl.disconnect();}
});
test('unknown relative capability never blocks absolute clicks; no blind relative coordinate; confirmed capability sends signed unscaled counts',async()=>{
 const f=fixture();await connect(f);try{await f.ctl.capture();assert.equal(f.ctl.relativeMove(-9,4).ok,false);assert.equal(f.messages.length,0);assert.equal(f.ctl.click(1,1).ok,true);f.snap.relative=true;assert.equal(f.ctl.relativeMove(-9,4).ok,true);assert.deepEqual(f.messages.at(-1),{type:0,mouse:{x:0,y:0,s:0,flag:0,relative:true,dx:-9,dy:4}});f.snap.relative=false;assert.equal(f.ctl.relativeMove(1,1).ok,false);}
 finally{f.ctl.disconnect();}
});
test('same-track decoder resize uses last raw capture coordinate basis once; temporary pause remains connected and capture waits',async()=>{
 const f=fixture();await connect(f);try{const old=await f.ctl.capture();assert.equal(old.width,1280);f.snap.width=1600;f.snap.height=900;f.snap.video.videoWidth=1600;f.snap.video.videoHeight=900;f.snap.sequence++;f.snap.frameAt=Date.now();assert.equal(f.ctl.click(351,197).ok,true);assert.equal(f.messages[0].mouse.x,351.5/1280);assert.equal((await f.ctl.capture()).width,1600);assert.equal(f.ctl.click(415,233).ok,true);assert.equal(f.messages[2].mouse.x,415.5/1600);f.snap.frameAt=Date.now()-5000;const promise=f.ctl.capture({timeoutMs:1000});assert.equal(f.ctl.getState().connected,true);assert.equal(f.ctl.getState().frameReady,false);setTimeout(()=>{f.snap.sequence++;f.snap.frameAt=Date.now();},80);assert.equal((await promise).width,1600);}
 finally{f.ctl.disconnect();}
});
test('normal stop releases last accepted key and drag position exactly once; no remote physical ACK required',async()=>{
 const f=fixture();await connect(f);try{await f.ctl.capture();f.ctl.touchDown(10,20);f.ctl.touchMove(50,60);f.ctl.keyDown(87);f.ctl.keyDown(160);assert.equal(f.ctl.releaseAll().ok,true);const n=f.messages.length;assert.equal(f.ctl.releaseAll().ok,true);assert.equal(f.messages.length,n);const ups=f.messages.slice(-3);assert.equal(ups[0].mouse.flag,2);assert.equal(ups[0].mouse.x,50.5/1280);assert.deepEqual(ups.slice(1).map(a=>a.keyboard),[{key_value:87,flag:1},{key_value:160,flag:1}]);assert.equal(f.ctl.getState().releaseUncertain,false);assert.equal(f.ctl.keyDown(65).ok,true);}
 finally{f.ctl.disconnect();}
});
test('channel replacement cleanup does not send release to new device; true failed release is explicit',async()=>{
 const f=fixture();await connect(f);try{await f.ctl.capture();f.ctl.keyDown(87);f.channel.readyState='closed';const second=[];f.replace(fakeChannel(second));assert.equal(f.ctl.getState().releaseUncertain,true);assert.equal(f.ctl.keyDown(65).ok,false);assert.equal(second.length,0);}
 finally{f.ctl.disconnect();}
});
test('unsupported text does not send partially; normal ASCII uses standard key events',async()=>{
 const f=fixture();await connect(f);try{assert.equal(f.ctl.inputText('a汉').ok,false);assert.equal(f.messages.length,0);assert.equal(f.ctl.inputText('A1').ok,true);assert.deepEqual(f.messages.map(x=>x.keyboard),[{key_value:160,flag:0},{key_value:65,flag:0},{key_value:65,flag:1},{key_value:160,flag:1},{key_value:49,flag:0},{key_value:49,flag:1}]);}
 finally{f.ctl.disconnect();}
});
test('explicit stop during async swipe cancels late movement and never sends extra release',async()=>{
 const f=fixture();await connect(f);try{await f.ctl.capture();const swipe=f.ctl.swipe(10,20,200,150,150);await new Promise(r=>setTimeout(r,30));assert.equal(f.ctl.releaseAll().ok,true);const n=f.messages.length;assert.equal((await swipe).ok,false);assert.equal(f.messages.length,n);assert.equal(f.messages.at(-1).mouse.flag,2);}
 finally{f.ctl.disconnect();}
});
test('invalid dual-axis scroll produces no partial input',async()=>{
 const f=fixture();await connect(f);try{await f.ctl.capture();f.ctl.move(10,20);const n=f.messages.length;assert.equal(f.ctl.scroll(1,120).ok,false);assert.equal(f.messages.length,n);}
 finally{f.ctl.disconnect();}
});
test('actual same-peer capability may arrive late or survive channel replacement, never transfers to another peer',async()=>{
 const f=fixture();await connect(f);try{await f.ctl.capture();const pending=f.ctl.waitForRelativeSupport({timeoutMs:300});setTimeout(()=>{f.snap.relative=true},30);assert.equal((await pending).ok,true);assert.equal(f.ctl.relativeMove(-5,7).ok,true);
 const next=[];f.snap.relative=null;f.replace(fakeChannel(next));assert.equal(await f.ctl.waitForRelativeSupport({timeoutMs:100}).then(r=>r.ok),true);assert.equal(f.ctl.relativeMove(5,7).ok,true);assert.equal(next.length,1);
 f.snap.relative=false;assert.match((await f.ctl.waitForRelativeSupport()).reason,/明确不支持/);assert.equal(f.ctl.relativeMove(1,2).ok,false);
 f.snap.relative=true;assert.equal((await f.ctl.waitForRelativeSupport()).ok,true);
 f.snap.relative=null;f.snap.peer={};assert.match((await f.ctl.waitForRelativeSupport({timeoutMs:50})).reason,/尚未收到/);assert.equal(f.ctl.relativeMove(1,2).ok,false);
 }
 finally{f.ctl.disconnect();}
});
test('hidden video uses the live track and rejects frames after disconnect',async()=>{
 const f=fixture();await connect(f);
 let closed=0;
 try{
  f.snap.frameAt=Date.now()-20000;
  global.ImageCapture=class{async grabFrame(){return {width:1280,height:720,close(){closed++}}}};
  assert.equal((await f.ctl.capture({timeoutMs:300})).width,1280);
  global.ImageCapture=class{async grabFrame(){f.ctl.disconnect();return {width:1280,height:720,close(){closed++}}}};
  await assert.rejects(f.ctl.capture({timeoutMs:300}),/取消/);
  assert.equal(closed,2);
 }finally{delete global.ImageCapture;f.ctl.disconnect()}
});
test('capture reuses canvas but owns its pixels and waits for the next decoded frame',async()=>{
 const f=fixture();await connect(f);
 let created=0;
 const create=global.document.createElement;
 global.document.createElement=()=>{created++;return create();};
 try{
  const first=await f.ctl.capture();
  first.rgba[0]=123;
  const next=f.ctl.capture({timeoutMs:300});
  setTimeout(()=>{f.snap.sequence++;f.snap.frameAt=Date.now();},25);
  const second=await next;
  assert.equal(second.sequence,first.sequence+1);
  assert.equal(second.rgba[0],0);
  assert.equal(created,1);
  const abort=new AbortController();
  const stale=f.ctl.capture({signal:abort.signal,timeoutMs:300});
  abort.abort();
  await assert.rejects(stale,/取消/);
 }finally{f.ctl.disconnect();}
});
test('a slow bitmap cannot replace coordinates from a more recent capture',async()=>{
 const f=fixture();await connect(f);
 let finish,closed=false;
 global.ImageCapture=class{grabFrame(){return new Promise(r=>{finish=r;});}};
 try{
  f.snap.frameAt=Date.now()-5000;
  const old=f.ctl.capture({timeoutMs:300});
  f.snap.sequence++;f.snap.frameAt=Date.now();
  const frame=await f.ctl.capture();
  finish({width:1280,height:720,close(){closed=true;}});
  await assert.rejects(old,/取消/);
  assert.equal(closed,true);
  assert.equal(frame.sequence,f.snap.sequence);
 }finally{delete global.ImageCapture;f.ctl.disconnect();}
});
test('ICE drop during grabFrame discards the stale bitmap and waits for live video',async()=>{
 const f=fixture();await connect(f);
 let closed=false;
 try{
  f.snap.frameAt=Date.now()-5000;
  global.ImageCapture=class{async grabFrame(){
   f.snap.networkReady=false;
   f.snap.track.muted=true;
   return {width:1280,height:720,close(){closed=true;}};
  }};
  const pending=f.ctl.capture({timeoutMs:Infinity});
  await new Promise(resolve=>setTimeout(resolve,80));
  assert.equal(closed,true);
  f.snap.networkReady=true;
  f.snap.track.muted=false;
  f.snap.sequence++;
  f.snap.frameAt=Date.now();
  assert.equal((await pending).sequence,2);
 }finally{delete global.ImageCapture;f.ctl.disconnect();}
});
test('offline task capture and input waits abort promptly or end on session closure',async()=>{
 const f=fixture();await connect(f);
 try{
  Object.assign(f.snap,{connected:false,networkReady:false,ice:'disconnected'});
  const controller=new AbortController();
  const capture=f.ctl.capture({signal:controller.signal,timeoutMs:Infinity});
  const input=f.ctl.waitForInput(controller.signal);
  assert.equal(f.ctl.getState().phase,'connecting');
  controller.abort();
  await Promise.all([assert.rejects(capture,/取消/),assert.rejects(input,/取消/)]);
  const pending=f.ctl.capture({timeoutMs:Infinity});
  f.snap.active=false;
  await assert.rejects(pending,/连接已结束/);
  assert.equal(f.ctl.getState().phase,'disconnected');
 }finally{f.ctl.disconnect();}
});
test('input resumes only after video catches up with the recovered connection',async()=>{
 const f=fixture();await connect(f);
 try{
  f.snap.networkReady=false;
  const pending=f.ctl.waitForInput();
  f.snap.networkReady=true;
  assert.equal(f.ctl.getState().frameReady,false);
  f.snap.sequence++;
  f.snap.frameAt=Date.now();
  await pending;
  assert.equal(f.ctl.keyDown(87).ok,true);
 }finally{f.ctl.disconnect();}
});
test('dynamic input accepts low resolution and other aspect ratios without waiting for video settings',async()=>{
 const f=fixture();await connect(f);
 try{
  f.snap.videoStatus='pending';
  for(const [width,height] of [[960,540],[320,180],[1920,1200],[1280,720]]){
   Object.assign(f.snap,{width,height,sequence:f.snap.sequence+1,frameAt:Date.now()});
   Object.assign(f.snap.video,{videoWidth:width,videoHeight:height});
   assert.equal(f.ctl.getState().frameReady,true);
   const frame=await f.ctl.capture({timeoutMs:300});
   assert.deepEqual([frame.width,frame.height],[width,height]);
   assert.equal(f.ctl.click(width-1,height-1).ok,true);
  }
 }finally{f.ctl.disconnect();}
});
test('embedded CrossDesk requests quality priority and rolls back rejected preference changes',()=>{
 const messages=[];
 const channel={readyState:'open',addEventListener(){}};
 const window={CROSSDESK_CONFIG:{thinEmbedded:true},CrossDeskControl:{
  dataChannel:channel,send(packet){messages.push(packet);return true;},
 }};
 const context=vm.createContext({window,document:{getElementById:()=>null,addEventListener(){}},console,setTimeout,clearTimeout});
 for(const file of ['web_client.js','thin-bridge.js']){
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../vendor/crossdesk',file),'utf8'),context);
 }
 const settings=vm.runInContext('pc={};pc.crossdeskVideoSettings=new BrowserVideoSettings(pc)',context);
 settings.bind(channel);
 try{
  settings.receive({type:3,host_info:{supports_video_settings:true}});
  const acknowledge=accepted=>settings.receive({type:12,video_settings:{...messages.at(-1).video_settings,accepted}});
  assert.deepEqual(JSON.parse(JSON.stringify(messages)),[{type:11,video_settings:{quality:2,frame_rate:30,preference:1,request_id:1}}]);
  acknowledge(true);
  for(const preference of [2,0,1]){
   assert.equal(window.ThinCrossDeskPeer.requestVideoPreference(preference),true);
   assert.equal(messages.at(-1).video_settings.preference,preference);
   acknowledge(true);
   assert.equal(settings.state.selection.preference,preference);
  }
  window.ThinCrossDeskPeer.requestVideoPreference(0);
  acknowledge(false);
  assert.equal(settings.state.selection.preference,1);
  assert.equal(window.ThinCrossDeskPeer.requestVideoPreference(3),false);
  settings.receive({type:3,host_info:{}});
  assert.equal(window.ThinCrossDeskPeer.requestVideoPreference(2),false);
 }finally{settings.close();}
});
