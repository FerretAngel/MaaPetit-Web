// Real local Chrome transport (host is a generated color chart, NOT CrossDesk Windows).
import {RemoteController} from '../controller';
import type {Packet, PeerSnapshot, RemotePeer} from '../types';
const video=document.getElementById('video') as HTMLVideoElement;
const result=document.getElementById('result')!;
const control=(window as any).CrossDeskControl;
const messages:Packet[]=[];
const canvas=document.createElement('canvas');canvas.width=1280;canvas.height=720;
const ctx=canvas.getContext('2d')!;
let networkAvailable=true, running=true, frameSeq=0,frameAt:number|null=null, active=false, stopped=false;
let sender:RTCPeerConnection|null=null, receiver:RTCPeerConnection|null=null, channel:RTCDataChannel|null=null;
let track:MediaStreamTrack|null=null, localStream:MediaStream|null=null, paintTimer:number|undefined;
let stage='startup';
const diagnostics:Record<string,unknown>={senderIceCandidates:0,receiverIceCandidates:0,trackEvents:0,channelEvents:0,paintCount:0};
function state(){return {stage,diagnostics,senderIce:sender?.iceConnectionState,senderConnection:sender?.connectionState,receiverIce:receiver?.iceConnectionState,receiverConnection:receiver?.connectionState,channel:channel?.readyState,video:{readyState:video.readyState,paused:video.paused,width:video.videoWidth,height:video.videoHeight,frameSeq},track:track?.readyState,packets:messages.length};}
const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
const until=async(pred:()=>unknown,ms=10000)=>{const deadline=Date.now()+ms;while(!pred()){if(Date.now()>deadline)throw Error('fixture timeout: '+stage);await sleep(25);}};
const assert=(v:unknown,message:string)=>{if(!v)throw Error(message);};
function paint(){if(!running)return;diagnostics.paintCount=Number(diagnostics.paintCount)+1;ctx.fillStyle='#18ac54';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='#b82c40';ctx.fillRect(0,0,canvas.width/2,canvas.height);ctx.fillStyle='#ffff00';ctx.fillRect(frameSeq%32,0,8,8);}
function videoFrame(){if(stopped)return;frameSeq++;frameAt=Date.now();video.requestVideoFrameCallback(videoFrame);}
const fixture:RemotePeer={
 async start(){
  active=true;sender=new RTCPeerConnection({iceServers:[]});receiver=new RTCPeerConnection({iceServers:[]});
  const tx=sender.createDataChannel('data-stream',{ordered:true});
  tx.onmessage=e=>messages.push(JSON.parse(e.data));
  receiver.ondatachannel=e=>{diagnostics.channelEvents=Number(diagnostics.channelEvents)+1;channel=e.channel;control.setDataChannel(channel);};
  receiver.ontrack=e=>{diagnostics.trackEvents=Number(diagnostics.trackEvents)+1;track=e.track;video.srcObject=new MediaStream([track]);void video.play().catch(e=>{diagnostics.videoPlayError=String(e);});video.requestVideoFrameCallback(videoFrame);};
  paint();paintTimer=window.setInterval(paint,40);localStream=canvas.captureStream(25);
  // The coordinate assertions need deterministic decoded dimensions, even
  // when Chrome would otherwise downscale a camera stream under load.
  const source=localStream.getVideoTracks()[0];
  source.contentHint='detail';
  const videoSender=sender.addTrack(source,localStream);
  const parameters=videoSender.getParameters();
  parameters.degradationPreference='maintain-resolution';
  await videoSender.setParameters(parameters);
  const candidatesS:RTCIceCandidate[]=[];const candidatesR:RTCIceCandidate[]=[];
  sender.onicecandidate=e=>{if(e.candidate){diagnostics.senderIceCandidates=Number(diagnostics.senderIceCandidates)+1;if(receiver?.remoteDescription)void receiver.addIceCandidate(e.candidate);else candidatesS.push(e.candidate);}};
  receiver.onicecandidate=e=>{if(e.candidate){diagnostics.receiverIceCandidates=Number(diagnostics.receiverIceCandidates)+1;if(sender?.remoteDescription)void sender.addIceCandidate(e.candidate);else candidatesR.push(e.candidate);}};
  stage='RTC offer';await sender.setLocalDescription(await sender.createOffer());await receiver.setRemoteDescription(sender.localDescription!);
  for(const c of candidatesS)await receiver.addIceCandidate(c);
  stage='RTC answer';await receiver.setLocalDescription(await receiver.createAnswer());await sender.setRemoteDescription(receiver.localDescription!);
  for(const c of candidatesR)await sender.addIceCandidate(c);
  stage='RTC channel, decoded video and frame';await until(()=>channel?.readyState==='open'&&receiver?.connectionState==='connected'&&video.videoWidth>0&&frameSeq>0);
 },
 snapshot():PeerSnapshot{const connected=active&&channel?.readyState==='open'&&receiver?.connectionState==='connected';return {active,connected,networkReady:connected&&networkAvailable,channel,peer:receiver,track,displayId:0,physicalDisplay:null,relative:null,ice:receiver?.iceConnectionState??null,width:video.videoWidth,height:video.videoHeight,sequence:frameSeq,frameAt,video,audioTrack:null};},
 onBeforeChange(){},
 send(packet,c){return channel===c&&control.send(packet)===true;},
 stop(){active=false;stopped=true;window.clearInterval(paintTimer);control.setDataChannel(null);localStream?.getTracks().forEach(t=>t.stop());receiver?.close();sender?.close();video.srcObject=null;},
};
const ctl=new RemoteController(()=>fixture);
async function run(){
 await ctl.connect({deviceId:'local synthetic fixture',password:''});
 stage='initial raw capture';const a=await ctl.capture();
 assert(a.width===1280&&a.height===720,'actual decoded initial dimensions');
 const i=(Math.floor(a.height/2)*a.width+Math.floor(a.width/4))*4;
 assert(a.rgba[i]>a.rgba[i+1],'actual decoded synthetic chart pixels');
 assert(ctl.click(351,197).ok,'ordinary click locally enqueued');
 stage='first click received';await until(()=>messages.length===2);
 assert(messages[0].type===0&&messages[0].mouse.flag===1&&messages[0].mouse.x===351.5/1280,'actual standard wire');
 canvas.width=1600;canvas.height=900;paint();
 stage='decoded resize';await until(()=>video.videoWidth===1600&&video.videoHeight===900);
 assert(ctl.click(351,197).ok,'same-track resize kept connection');
 stage='second click received';await until(()=>messages.length===4);
 assert(messages[2].type===0&&messages[2].mouse.x===351.5/1280,'old capture basis normalized once');
 stage='new raw capture';const b=await ctl.capture();assert(b.width===1600&&b.height===900,'new frame decoded after resize');
 assert(ctl.click(415,233).ok,'new basis click');
 assert(ctl.keyDown(65).ok&&ctl.releaseAll().ok,'key held and released');
 stage='remaining key/click packets';await until(()=>messages.length===8);
 assert(messages[4].type===0&&messages[4].mouse.x===415.5/1600,'new frame normalized once');
 assert(messages[6].type===1&&messages[6].keyboard.flag===0&&messages[7].type===1&&messages[7].keyboard.flag===1,'actual key edges');
 stage='short frame pause';running=false;await sleep(2300);
 assert(ctl.getState().connected,'short video gap retained validated connection');
 stage='network pause during capture';
 networkAvailable=false;
 const pending=ctl.capture();
 await sleep(10500);
 stage='frame resume';
 networkAvailable=true;running=true;paint();
 const c=await pending;
 assert(c.width===1600&&c.sequence>b.sequence,'capture resumes on the recovered stream');
 result.textContent=JSON.stringify({pass:true,fixture:'local generated canvas + actual browser WebRTC + official ControlManager',initial:[a.width,a.height],resized:[b.width,b.height],packets:messages.length},null,2);
}
run().catch(e=>{result.textContent=JSON.stringify({pass:false,error:String(e),...state()},null,2);}).finally(()=>{ctl.disconnect();result.dataset.done='true';});
