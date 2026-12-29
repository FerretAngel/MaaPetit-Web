// Browser render-thread PCM framing only. No fishing detector, threshold or playback.
class MaaRemotePcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(960);
    this.used = 0;
    this.first = 0;
    this.previousEnd = null;
    this.sequence = 0;
    this.gap = true;
    this.stopped = sampleRate !== 48000;
    if (this.stopped) this.port.postMessage({type:"error",reason:"Expected actual 48000 Hz audio context"});
    this.port.onmessage = event => {
      if (event.data?.type === "stop") {
        this.stopped = true;
        this.used = 0;
      }
    };
  }
  process(inputs,outputs) {
    // The node is a silent sink. Never route or duplicate remote audio to speakers.
    for (const bus of outputs) for (const channel of bus) channel.fill(0);
    if (this.stopped) return false;
    const channels=inputs[0]??[], n=channels[0]?.length??0;
    if (!channels.length||!n||channels.some(ch=>ch.length!==n)) {
      this.used=0;this.previousEnd=null;this.gap=true;return true;
    }
    if(this.previousEnd!==null&&currentFrame!==this.previousEnd){this.used=0;this.gap=true;}
    this.previousEnd=currentFrame+n;
    for(let i=0;i<n;i++){
      let sum=0;
      for(const channel of channels)sum+=channel[i];
      if(!Number.isFinite(sum)){this.used=0;this.gap=true;continue;}
      if(!this.used)this.first=currentFrame+i;
      this.block[this.used++]=Math.max(-1,Math.min(1,sum/channels.length));
      if(this.used===960){
        const owned=this.block;
        this.port.postMessage({type:"pcm",sequence:++this.sequence,sampleRate:48000,position:this.first,gap:this.gap,samples:owned},[owned.buffer]);
        this.block=new Float32Array(960);this.used=0;this.gap=false;
      }
    }
    return true;
  }
}
registerProcessor("maa-remote-pcm",MaaRemotePcmProcessor);
