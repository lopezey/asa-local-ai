import WebSocket from "ws";
import type {Config,Log} from "./config.ts";

export interface Sink {
  reset():void;
  start():void;
  audio(pcm:Buffer):void;
  done():void;
  cut():void;
}

// Wire boundary for AmphionTeam/AmphionLive model_serving/amphionlive1/server.py.
// JSON text control frames and raw little-endian signed mono PCM16 binary
// frames share one ordered socket. No WAV header, sequence number or turn ID.
export class DuplexSocket {
  private ws?:WebSocket;
  private timer?:NodeJS.Timeout;
  private watchdog?:NodeJS.Timeout;
  private attempts=0;
  private stopped=true;
  private blocked=false;
  private turn=0;
  private readyAt=0;
  private c:Config;
  private sink:Sink;
  private log:Log;
  ready=false;
  constructor(config:Config,sink:Sink,log:Log){
    this.c=config;this.sink=sink;this.log=log;
  }
  open(){
    if(!this.stopped)return;
    this.stopped=false;this.connect();
  }
  private connect(){
    const c=this.c;
    const ws=new WebSocket(c.url,{
      perMessageDeflate:false,maxPayload:512*1024,handshakeTimeout:10000,
      headers:c.key?{Authorization:"Bearer "+c.key}:undefined
    });
    this.ws=ws;
    let pong=true;
    const opened=performance.now();
    this.watchdog=setInterval(()=>{
      if(this.ws!==ws)return;
      if(!this.ready&&performance.now()-opened>30000){ws.terminate();return}
      if(ws.readyState!==WebSocket.OPEN)return;
      if(!pong){ws.terminate();return}
      pong=false;ws.ping();
    },10000);
    ws.on("pong",()=>{pong=true});
    ws.on("open",()=>{
      if(this.ws!==ws)return;
      // qa keeps this a speech conversation. Never execute model tool calls.
      ws.send(JSON.stringify({type:"session.start",mode:"qa",memories:[],voice:c.voice,
        prompt_language:"en",instructions:c.instructions,base_prompt:false,greeting:false}));
    });
    ws.on("message",(data,binary)=>{
      if(this.ws!==ws||ws.readyState!==WebSocket.OPEN)return;
      try{
        const bytes=Array.isArray(data)?Buffer.concat(data):Buffer.isBuffer(data)?data:Buffer.from(data);
        if(binary){
          if(this.ready&&!this.blocked)this.sink.audio(bytes);
        }else this.control(JSON.parse(bytes.toString("utf8")));
      }catch{
        this.log("ws_invalid_frame");ws.terminate();
      }
    });
    ws.on("error",()=>{if(this.ws===ws)this.log("ws_error")});
    ws.on("close",code=>{
      if(this.ws!==ws)return;
      if(this.ready&&performance.now()-this.readyAt>10000)this.attempts=0;
      this.reset();
      if(this.stopped)return;
      const backoff=Math.min(15000,c.retryMs*2**Math.min(10,this.attempts++));
      const wait=Math.round(backoff*(0.8+Math.random()*0.2));
      this.log("ws_retry",{code,delay_ms:wait});
      this.timer=setTimeout(()=>{if(!this.stopped)this.connect()},wait);
    });
  }
  private control(msg:Record<string,unknown>){
    if(msg.type==="error"){
      this.log("server_error");this.ws?.terminate();return;
    }
    if(msg.type==="session.ready"){
      if(msg.input_sample_rate!==this.c.inputHz||msg.output_sample_rate!==this.c.outputHz){
        this.log("rate_mismatch",{input:Number(msg.input_sample_rate),output:Number(msg.output_sample_rate)});
        this.ws?.terminate();return;
      }
      this.ready=true;this.readyAt=performance.now();this.blocked=false;
      this.log("session_ready",{input_hz:this.c.inputHz,output_hz:this.c.outputHz});
      return;
    }
    if(!this.ready)return;
    switch(msg.type){
      case "reply.started":
        this.blocked=false;this.turn++;this.sink.start();
        this.log("reply_started",{turn:this.turn});break;
      case "reply.done":
        if(!this.blocked)this.sink.done();
        this.log("reply_done",{turn:this.turn});break;
      case "yield":
        this.blocked=true;this.sink.cut();this.log("server_yield",{turn:this.turn});break;
      case "stats":
        this.log("server_stats",{lag_ms:Number(msg.input_lag_ms),backlog:Number(msg.backlog_frames)});break;
      // Captions, reply.text and tool events are intentionally discarded.
    }
  }
  interrupt(){
    // Stock server has no client "cancel" opcode. Mic packets cause model
    // yield. Suppress residual binary output until the next reply.started.
    if(this.blocked)return;
    this.blocked=true;this.sink.cut();
    this.log("barge_in",{turn:this.turn});
  }
  mic(frame:Buffer){
    const ws=this.ws;
    if(!this.ready||!ws||ws.readyState!==WebSocket.OPEN)return;
    if(ws.bufferedAmount>=this.c.inputHz*2*0.2){
      this.log("ws_congested");ws.terminate();return;
    }
    ws.send(frame,{binary:true});
  }
  ask(text:string){
    if(!this.ready||this.ws?.readyState!==WebSocket.OPEN)throw Error("AmphionLive is connecting. Try again shortly.");
    this.ws.send(JSON.stringify({type:"input.text",role:"user",text,respond:true}));
  }
  private reset(){
    clearInterval(this.watchdog);this.ws=undefined;this.ready=false;
    this.blocked=false;this.sink.reset();
  }
  close(){
    this.stopped=true;clearTimeout(this.timer);
    const ws=this.ws;
    this.reset();
    if(ws?.readyState===WebSocket.OPEN){
      ws.send(JSON.stringify({type:"session.end"}));ws.close(1000);
      const kill=setTimeout(()=>ws.terminate(),1500);kill.unref();
      ws.once("close",()=>clearTimeout(kill));
    }else ws?.terminate();
  }
}
