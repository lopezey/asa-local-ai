import {rms} from "../audio.ts";
import type {Config} from "./config.ts";

export const MS = 20;
export const DISCORD = 48000;
export const SAMPLES = DISCORD / 50;
export const MONO_BYTES = SAMPLES * 2;

// All DSP sees exactly 20 ms mono PCM16LE. Reassemble partial WebSocket
// messages and non-20 ms Opus decodes without rounding each packet separately.
export class Frames {
  private tail:Buffer = Buffer.alloc(0);
  readonly bytes:number;
  constructor(rate:number) { this.bytes=rate/50*2 }
  feed(chunk:Buffer, emit:(frame:Buffer)=>void) {
    const data=this.tail.length?Buffer.concat([this.tail,chunk]):chunk;
    let at=0;
    for(;at+this.bytes<=data.length;at+=this.bytes)emit(data.subarray(at,at+this.bytes));
    this.tail=Buffer.from(data.subarray(at));
  }
  finish(emit:(frame:Buffer)=>void) {
    if(this.tail.length>=2){
      const padded=Buffer.alloc(this.bytes);
      this.tail.copy(padded,0,0,this.tail.length&~1);
      emit(padded);
    }
    this.reset();
  }
  reset(){this.tail=Buffer.alloc(0)}
}

// Causal windowed-sinc FIR, precomputed phases. Each block spans exactly
// 20 ms at either rate, so the next block starts on phase zero.
export class Resampler {
  private readonly taps=48;
  private readonly history=Buffer.alloc(this.taps*2);
  private readonly offsets:number[]=[];
  private readonly weights:Float64Array[]=[];
  readonly from:number;
  readonly to:number;
  constructor(from:number,to:number){
    this.from=from;this.to=to;
    if(from===to)return;
    const cutoff=0.92*Math.min(1,to/from);
    for(let j=0;j<to/50;j++){
      const pos=j*from/to, index=Math.floor(pos);
      this.offsets.push(index);
      const row=new Float64Array(this.taps);
      let sum=0;
      for(let k=0;k<this.taps;k++){
        const x=k+pos-index-this.taps/2;
        const sinc=x===0?cutoff:Math.sin(Math.PI*x*cutoff)/(Math.PI*x);
        row[k]=sinc*(0.5+0.5*Math.cos(2*Math.PI*x/this.taps));
        sum+=row[k];
      }
      for(let k=0;k<row.length;k++)row[k]/=sum;
      this.weights.push(row);
    }
  }
  reset(){this.history.fill(0)}
  frame(input:Buffer){
    if(input.length!==this.from/50*2)throw Error("Expected one mono PCM frame");
    if(this.from===this.to)return input;
    const data=Buffer.concat([this.history,input]);
    input.copy(this.history,0,input.length-this.history.length);
    const out=Buffer.allocUnsafe(this.to/50*2);
    for(let i=0;i<this.weights.length;i++){
      const row=this.weights[i], base=this.taps+this.offsets[i];
      let value=0;
      for(let k=0;k<row.length;k++)value+=row[k]*data.readInt16LE((base-k)*2);
      out.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(value))),i*2);
    }
    return out;
  }
}
export function stereo(mono:Buffer){
  const data=Buffer.allocUnsafe(mono.length*2);
  for(let i=0;i<mono.length;i+=2){
    const x=mono.readInt16LE(i);
    data.writeInt16LE(x,2*i);data.writeInt16LE(x,2*i+2);
  }
  return data;
}

// Lightweight near-copy detector. A headset or acoustic echo canceller is
// still needed for delayed, filtered loudspeaker bleed in a real room.
export class Echo {
  private history:{pcm:Buffer;at:number}[]=[];
  add(pcm:Buffer,at:number){
    this.history.push({pcm,at});
    if(this.history.length>16)this.history.shift();
  }
  matches(input:Buffer,at:number,threshold:number){
    if(!threshold)return false;
    for(const item of this.history){
      if(at-item.at>350)continue;
      let xy=0,xx=0,yy=0;
      for(let i=0;i<MONO_BYTES;i+=16){
        const x=input.readInt16LE(i),y=item.pcm.readInt16LE(i);
        xy+=x*y;xx+=x*x;yy+=y*y;
      }
      if(xx&&yy&&xy*xy>=threshold*threshold*xx*yy)return true;
    }
    return false;
  }
}

type Speaker={queue:{pcm:Buffer;at:number;level:number}[];last:number;attack:number;onset:number};
export class Floor {
  private readonly speakers=new Map<string,Speaker>();
  private owner?:string;
  private lastVoice=-Infinity;
  readonly echo=new Echo();
  private readonly c:Config;
  constructor(config:Config){this.c=config}
  remove(id:string){this.speakers.delete(id);if(id===this.owner)this.owner=undefined}
  clear(){this.speakers.clear();this.owner=undefined}
  onset(id:string){return this.speakers.get(id)?.onset}
  // Return a barge signal directly in the packet callback, before the next tick.
  put(id:string,pcm:Buffer,at:number){
    const s:Speaker=this.speakers.get(id)??{queue:[],last:-Infinity,attack:0,onset:at};
    this.speakers.set(id,s);
    let level=rms(pcm);
    if(level>=this.c.vad&&this.echo.matches(pcm,at,this.c.echo)){level=0;pcm=Buffer.alloc(MONO_BYTES)}
    s.attack=level>=this.c.barge?(at-s.last>65?1:s.attack+1):0;
    if(s.attack===1)s.onset=at;
    s.last=at;
    if(s.queue.length>=5)s.queue.shift();
    s.queue.push({pcm,at,level});
    return s.attack>=this.c.attack;
  }
  // Consume one frame from every participant. Never replay a loser's backlog.
  tick(now:number){
    let best:string|undefined, loud=0;
    const frames=new Map<string,{pcm:Buffer;level:number}>();
    for(const [id,s] of this.speakers){
      while(s.queue.length&&now-s.queue[0].at>100)s.queue.shift();
      const f=s.queue.shift();
      if(!f)continue;
      frames.set(id,f);
      if(f.level>=this.c.vad&&f.level>loud){best=id;loud=f.level}
    }
    const previous=this.owner;
    const prior=previous?frames.get(previous):undefined;
    if(this.c.policy==="sticky"&&prior&&prior.level>=this.c.vad&&prior.level*1.6>=loud)best=previous;
    if(best){this.owner=best;this.lastVoice=now}
    else if(now-this.lastVoice>this.c.holdMs)this.owner=undefined;
    const selected=this.owner?frames.get(this.owner):undefined;
    const pcm=selected&&now-this.lastVoice<=this.c.hangMs?selected.pcm:undefined;
    return {owner:this.owner,pcm,voiced:!!best};
  }
}
