import {test} from "node:test";
import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";
import {EventEmitter} from "node:events";
import {PassThrough} from "node:stream";
import {WebSocketServer,WebSocket} from "ws";
import {Collection,type VoiceBasedChannel} from "discord.js";
import {NetworkingStatusCode,type AudioPlayer,type VoiceConnection} from "@discordjs/voice";
import Opus from "opusscript";
import {AmphionCall} from "../src/amphion/call.ts";
import {Floor,Frames,Resampler,stereo} from "../src/amphion/audio.ts";
import {allowed,bridgeConfig} from "../src/amphion/config.ts";
import {rms} from "../src/audio.ts";

function tone(hz:number,amplitude=6000,rate=48000){
  const b=Buffer.alloc(rate/50*2);
  for(let i=0;i<b.length/2;i++)b.writeInt16LE(Math.round(amplitude*Math.sin(2*Math.PI*hz*i/rate)),2*i);
  return b;
}
test("rate conversion preserves duration, rejects aliasing and handles split samples",()=>{
  const convert=new Resampler(48000,16000);
  const low=convert.frame(tone(1000));
  assert.equal(low.length,640);assert.ok(rms(low)>3950);
  convert.frame(tone(12000));
  assert.ok(rms(convert.frame(tone(12000)))<60);
  for(const rate of [8000,16000,22050,24000,32000,44100,48000]){
    const up=new Resampler(rate,48000);
    const frames=new Frames(rate), source=tone(500,8000,rate);
    const outputs:Buffer[]=[];
    const take=(pcm:Buffer)=>outputs.push(up.frame(pcm));
    frames.feed(source.subarray(0,51),take);
    frames.feed(Buffer.concat([source.subarray(51),source,source.subarray(0,80)]),take);
    assert.equal(outputs.length,2);
    assert.ok(outputs.every(x=>x.length===1920&&rms(x)>5100));
    assert.equal(stereo(outputs[0]).length,3840);
    frames.finish(take);assert.equal(outputs.length,3);
    assert.ok(outputs[2].subarray(1100).every(x=>x===0));
  }
});
test("sender gates, speaker priority, echo and barge threshold",()=>{
  const user="123456789012345678",self="123456789012345679";
  const c=bridgeConfig({AMPHION_USER_IDS:user});
  assert.ok(allowed(c,user,self,false));assert.ok(!allowed(c,user,user,false));
  assert.ok(!allowed(c,user,self,true));assert.ok(!allowed(c,"other",self,false));
  assert.ok(!allowed({...c,ignore:new Set([user])},user,self,false));
  assert.throws(()=>bridgeConfig({AMPHION_WS_URL:"ws://example.org"}));
  assert.throws(()=>bridgeConfig({AMPHION_INPUT_HZ:"16001"}));
  const f=new Floor(c);
  f.echo.add(tone(400),0);
  assert.equal(f.put("echo",tone(400,2000),5),false);
  f.put("a",tone(300,100),5);
  assert.equal(f.tick(5).pcm,undefined);
  assert.equal(f.put("a",tone(300),20),false);
  assert.equal(f.tick(20).owner,"a");
  assert.equal(f.put("a",tone(300),40),true);
  f.put("b",tone(700,7200),40);
  assert.equal(f.tick(40).owner,"a");
  f.put("b",tone(700,14000),60);f.put("a",tone(300),60);
  assert.equal(f.tick(60).owner,"b");
  assert.equal(f.tick(400).owner,undefined);
  assert.equal(f.put("a",tone(300),500),false);
});

async function until(test:()=>boolean,message:string){
  const deadline=performance.now()+4000;
  while(!test()){if(performance.now()>deadline)assert.fail(message);await delay(5)}
}

test("loopback duplex: mic clock, real Opus, local cutoff, stale reply, yield and reconnect",async t=>{
  const server=new WebSocketServer({host:"127.0.0.1",port:0});
  await new Promise<void>((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject)});
  t.after(()=>{for(const ws of server.clients)ws.terminate();server.close()});
  const addr=server.address();
  if(!addr||typeof addr==="string")throw Error("No port");
  const c=bridgeConfig({AMPHION_WS_URL:"ws://127.0.0.1:"+addr.port,
    AMPHION_RETRY_MS:"60",AMPHION_OUTPUT_HZ:"24000"});
  const clients:WebSocket[]=[];
  const mic:Buffer[]=[];
  const messages:string[]=[];
  server.on("connection",ws=>{
    clients.push(ws);
    ws.on("message",(bytes,binary)=>{
      if(binary){mic.push(Buffer.from(bytes as Buffer));return}
      const event=JSON.parse(bytes.toString());messages.push(event.type);
      if(event.type==="session.start"){
        assert.equal(event.mode,"qa");
        ws.send(JSON.stringify({type:"session.ready",input_sample_rate:16000,
          output_sample_rate:clients.length===1?48000:24000,frame_ms:80}));
      }
    });
  });
  const speaking=Object.assign(new EventEmitter(),{users:new Map()});
  const inputs=new Map<string,PassThrough>();
  const packets:Buffer[]=[];
  const net={state:{code:NetworkingStatusCode.Ready}};
  let player:AudioPlayer|undefined;
  const conn=Object.assign(new EventEmitter(),{
    state:{status:"ready",networking:net},
    receiver:{speaking,subscribe(id:string){
      const stream=new PassThrough({objectMode:true});inputs.set(id,stream);return stream;
    }},
    subscribe(p:AudioPlayer){
      player=p;
      return (p as unknown as {subscribe:(connection:unknown)=>unknown}).subscribe(this);
    },
    prepareAudioPacket(p:Buffer){if(p.length>3)packets.push(p)},
    setSpeaking(){},dispatchAudio(){},destroy(){this.state.status="destroyed";conn.emit("stateChange",{},this.state)}
  });
  const members=new Collection(["self","bot","user"].map(id=>[id,{user:{bot:id!=="user"}}]));
  const cache=new Map([...members].map(([id,member])=>[id,{member,channelId:"room"}]));
  const channel={id:"room",client:{user:{id:"self"}},members,
    guild:{voiceStates:{cache},members:{me:{voice:{channelId:"room"}}}}};
  const events:string[]=[];
  const call=new AmphionCall(channel as unknown as VoiceBasedChannel,conn as unknown as VoiceConnection,
    c,()=>{},event=>events.push(event));
  const codec=new Opus(48000,2,Opus.Application.AUDIO);
  t.after(()=>{call.close();codec.delete()});
  await until(()=>mic.length>=3,"no continuous microphone clock");
  assert.ok(events.includes("rate_mismatch"));assert.equal(clients.length,2);
  assert.ok(mic.every(b=>b.length===640&&rms(b)===0));
  const ws=clients[1];
  assert.ok(mic.length<10,"unexpected mic burst");
  const send=(type:string)=>ws.send(JSON.stringify({type}));
  const patch=Buffer.concat(Array(8).fill(tone(450,6500,24000)));
  send("reply.started");ws.send(patch.subarray(0,37));ws.send(patch.subarray(37));
  ws.send(patch);
  await until(()=>packets.length>=2,"reply did not play");
  assert.equal(codec.decode(packets[0]).length,3840);
  assert.ok(rms(codec.decode(packets[1]))>500);
  speaking.emit("start","self");speaking.emit("start","bot");speaking.emit("start","user");
  assert.deepEqual([...inputs.keys()],["user"]);
  const push=()=>inputs.get("user")!.write(codec.encode(stereo(tone(900,12000)),960));
  const started=performance.now();
  push();await delay(20);push();
  assert.equal(player?.state.status,"idle");
  assert.ok(events.includes("barge_in"));
  t.diagnostic("First interrupt packet to player idle: "+Math.round(performance.now()-started)+" ms");
  const stopped=packets.length;
  ws.send(patch);send("reply.done");ws.send(patch);
  push();await delay(90);
  assert.equal(packets.length,stopped);
  assert.ok(mic.filter(b=>rms(b)>400).length>=2,"mic audio interrupted");
  send("reply.started");ws.send(patch);
  await until(()=>packets.length>stopped,"new turn blocked");
  send("yield");
  await until(()=>events.includes("server_yield"),"yield ignored");
  assert.equal(player?.state.status,"idle");
  send("reply.started");ws.send(Buffer.concat(Array(9).fill(patch)));
  await until(()=>events.includes("output_overflow"),"large burst was not bounded");
  send("yield");
  await until(()=>player?.state.status==="idle","large burst not cleared");
  const prior=mic.length;
  ws.terminate();
  await until(()=>clients.length===3&&mic.length>prior+2,"server did not reconnect");
  call.ask("user","Hello");
  await until(()=>messages.includes("input.text"),"typed prompt missing");
  conn.state.status="connecting";
  conn.emit("stateChange",{status:"ready"},conn.state);
  await until(()=>messages.includes("session.end"),"voice loss did not reset WS");
  conn.state.status="ready";
  conn.emit("stateChange",{status:"connecting"},conn.state);
  await until(()=>clients.length===4&&events.filter(x=>x==="session_ready").length===3,"voice reconnect did not reopen WS");
  call.close("/leave");
  await until(()=>messages.filter(x=>x==="session.end").length===2,"session not closed");
  await delay(150);assert.equal(clients.length,4);
});
