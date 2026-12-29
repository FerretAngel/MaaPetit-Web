import {createAudioHost,prepareAudio} from '../audio-host.mjs';
const result=document.querySelector('#result'),button=document.querySelector('#run');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(test,step)=>{let end=Date.now()+15000;while(!test()){if(Date.now()>end)throw Error('Timeout: '+step);await sleep(25);}};
async function loadPython(){
 const base=new URLSearchParams(location.search).get('pyodide')??'/runtime-assets/pyodide/';
 const url=new URL(base,location.origin);
 if(url.origin!==location.origin)throw Error('Fixture must use local Pyodide');
 await new Promise((resolve,reject)=>{const tag=document.createElement('script');tag.src=new URL('pyodide.js',url);tag.onload=resolve;tag.onerror=reject;document.head.append(tag);});
 const py=await window.loadPyodide({indexURL:url.href});await py.loadPackage('numpy');
 py.FS.mkdirTree('/app/maapetit/agent');
 for(const f of ['maapetit/__init__.py','maapetit/agent/__init__.py','maapetit/agent/fishing_audio.py','maapetit/agent/game_audio.py']){
  const response=await fetch('/src/'+f);if(!response.ok)throw Error('Original source missing '+f);py.FS.writeFile('/app/'+f,await response.text());
 }
 const helper=await fetch('/tests/test_fishing_audio.py');if(!helper.ok)throw Error('Original tests missing');py.FS.writeFile('/original_test.py',await helper.text());
 py.runPython(`
import sys, ast, numpy as np, json, base64
sys.path.insert(0,'/app')
from maapetit.agent import fishing_audio as fa
tree=ast.parse(open('/original_test.py').read())
exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in ('_band_noise','_knock_signal')],type_ignores=[]),'original-test','exec'))
wave=(np.random.default_rng(1).standard_normal(48000*3)*.001).astype(np.float32)
knock=_knock_signal(48000);wave[48000:48000+len(knock)]+=knock
detector=fa.KnockDetector(48000)
expected=[]
for i in range(0,len(wave),960): expected += detector.feed(wave[i:i+960])
open('/wave.f32','wb').write(wave.tobytes())
 `);
 return py;
}
button.onclick=async()=>{
 button.disabled=true;let stage='gesture unlock';let tx,rx,host,sender,track,baseline,source,receiver;
 const unlock=prepareAudio();sender=new AudioContext({sampleRate:48000});const sr=sender.resume();
 try{
  await Promise.all([unlock,sr]);stage='load actual original Python';result.textContent=stage;
  const py=await loadPython();
  const bytes=py.FS.readFile('/wave.f32');const waveform=new Float32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4);
  stage='actual local RTC audio handshake';result.textContent=stage;
  const destination=sender.createMediaStreamDestination();
  // Continuous low-amplitude warm-up only in the destination graph.
  baseline=sender.createOscillator();baseline.frequency.value=250;const gain=sender.createGain();gain.gain.value=.001;baseline.connect(gain).connect(destination);baseline.start();
  tx=new RTCPeerConnection({iceServers:[]});rx=new RTCPeerConnection({iceServers:[]});tx.addTrack(destination.stream.getAudioTracks()[0],destination.stream);
  const tc=[],rc=[];
  tx.onicecandidate=e=>{if(e.candidate){if(rx.remoteDescription)void rx.addIceCandidate(e.candidate);else tc.push(e.candidate);}};
  rx.onicecandidate=e=>{if(e.candidate){if(tx.remoteDescription)void tx.addIceCandidate(e.candidate);else rc.push(e.candidate);}};
  rx.ontrack=e=>track=e.track;
  await tx.setLocalDescription(await tx.createOffer());await rx.setRemoteDescription(tx.localDescription);for(const c of tc)await rx.addIceCandidate(c);
  await rx.setLocalDescription(await rx.createAnswer());await tx.setRemoteDescription(rx.localDescription);for(const c of rc)await tx.addIceCandidate(c);
  await until(()=>track&&track.readyState==='live'&&!track.muted&&rx.connectionState==='connected','receiver audio');
  // Match CrossDesk's media element. Chrome can otherwise feed silent PCM to Web Audio.
  receiver=new Audio();
  receiver.muted=true;
  receiver.srcObject=new MediaStream([track]);
  await receiver.play();
  const remote={getState:()=>({connected:rx.connectionState==='connected'}),getAudioTrack:()=>track,subscribe:()=>()=>{}};
  host=createAudioHost({remote});stage='open actual audio host';result.textContent=stage;
  const response=await host.rpc({op:'audioStart'});if(!response.ok)throw Error(response.reason);
  const blocks=[];
  async function collect(ms){const end=performance.now()+ms;while(performance.now()<end){const packet=await host.rpc({op:'audioDrain'});if(!packet.ok)throw Error(packet.reason);blocks.push(...packet.blocks);await sleep(50);}}
  await collect(650);
  const countBefore=blocks.length;
  const buffer=sender.createBuffer(1,waveform.length,48000);buffer.getChannelData(0).set(waveform);source=sender.createBufferSource();source.buffer=buffer;source.connect(destination);source.start();
  stage='stream synthetic waveform over local RTC';result.textContent=stage;await collect(4000);
  stage='original actual detector';result.textContent=stage;
  py.FS.writeFile('/blocks.json',JSON.stringify(blocks));
  const detection=JSON.parse(py.runPython(`
blocks=json.load(open('/blocks.json'))
stream_detector=fa.KnockDetector(48000)
received=[]
for b in blocks:
    samples=np.frombuffer(base64.b64decode(b['pcm']),dtype='<f4')
    received+=stream_detector.feed(samples)
json.dumps({'expectedSyntheticSource':expected,'receivedRTC':received,'pcmBlocks':len(blocks)})
  `));
  track.stop();
  const lost=await host.rpc({op:'audioDrain'});
  if(lost.ok)throw Error('Stopped receiver remained available');
  result.textContent=JSON.stringify({pass:detection.receivedRTC.length>0,scope:'actual local WebRTC + AudioWorklet + original browser Pyodide KnockDetector; synthetic original test waveform; codec may alter signal',...detection,initialBlocks:countBefore,lossFallback:!lost.ok},null,2);
 }catch(e){result.textContent=JSON.stringify({pass:false,stage,error:String(e),sender:tx?.connectionState,receiver:rx?.connectionState,track:track?.readyState},null,2);}
 finally{if(receiver){receiver.pause();receiver.srcObject=null;}await host?.dispose();try{source?.stop();baseline?.stop();}catch(_){}rx?.close();tx?.close();await sender?.close();result.dataset.done='true';}
};
