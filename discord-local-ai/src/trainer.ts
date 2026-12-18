// Local practice only. This entry point never creates a Discord client or sends messages.
import { createServer } from "node:http";
import { readFileSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Corpus } from "./corpus.ts";
import { model, ollama } from "./local.ts";
import { Preferences } from "./style.ts";
import { scenes, practiceRound, type Round } from "./practice.ts";

let child:ChildProcess|undefined;
async function ready() {
  if(/cloud/i.test(model))throw Error("Choose a local Ollama model to train privately.");
  for(let i=0;i<75;i++){
    const res=await fetch(ollama+"/api/tags",{signal:AbortSignal.timeout(1800)}).catch(()=>null);
    if(res?.ok){
      const {models}=await res.json() as {models:{name:string;remote_model?:string}[]};
      const match=models.find(m=>m.name===model || m.name===model+":latest");
      if(!match||match.remote_model)throw Error("The configured model must be installed locally in Ollama.");
      return;
    }
    if(!child){
      const {DISCORD_TOKEN,DISCORD_GUILD_ID,AMPHION_API_KEY,...env}=process.env;
      child=spawn("ollama.exe",["serve"],{windowsHide:true,stdio:"ignore",env:{...env,
        OLLAMA_HOST:new URL(ollama).host,OLLAMA_NO_CLOUD:"1",OLLAMA_NOPRUNE:"1",OLLAMA_VULKAN:"1"}});
      child.on("error",()=>{child=undefined});
    }
    await sleep(800);
    if(!child || child.exitCode!==null){child=undefined; throw Error("Open Ollama and try again.")}
  }
  throw Error("Ollama is still starting. Try again shortly.");
}

export function trainer(options:{archive:string;preferences:Preferences;generate?:typeof practiceRound;ensure?:()=>Promise<void>}) {
  const key=randomBytes(24).toString("hex");
  const prefs=options.preferences;
  let current:Round|undefined, stamp="", busy=false;
  let lastSeen=Date.now();
  const used=new Set<string>();
  const version=()=>statSync(options.archive,{bigint:true}).mtimeNs.toString();
  const server=createServer(async(req,res)=>{
    const address=server.address();
    const host=address&&typeof address==="object"?"127.0.0.1:"+address.port:"";
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("Content-Security-Policy","default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const json=(value:unknown, status=200)=>{
      res.writeHead(status,{"Content-Type":"application/json; charset=utf-8"});
      res.end(JSON.stringify(value));
    };
    if(req.headers.host!==host || (req.headers.origin && req.headers.origin!=="http://"+host))return json({},403);
    if(req.method==="GET"&&req.url==="/"){
      res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});
      res.end(readFileSync(new URL("./trainer.html",import.meta.url)));
      return;
    }
    if(req.method!=="POST"||req.headers["x-practice-key"]!==key)return json({},403);
    if(busy)return json({error:"One round is already loading."},409);
    busy=true;
    lastSeen=Date.now();
    try{
      let body="";
      req.setEncoding("utf8");
      for await(const chunk of req){body+=chunk;if(body.length>4096)return json({},413)}
      const input=JSON.parse(body||"{}");
      prefs.refresh();
      if(req.url==="/more"){
        if(!current||input.id!==current.id)throw Error("That round expired. Load another message.");
        const snapshot=version();
        if(activeScene.length&&stamp!==snapshot&&!stillAvailable(options.archive,activeScene))throw Error("This chat changed. Load another one.");
        const corpus=new Corpus(options.archive);
        const scene=activeScene.length?activeScene:[{text:current.chat[0].said,ts:0,id:"",authorId:"",channelId:""}];
        await (options.ensure??ready)();
        const extra=await (options.generate??practiceRound)(corpus,scene,AbortSignal.timeout(90000),undefined,prefs.prompt(),current.replies);
        const latest=version();
        if(activeScene.length&&latest!==snapshot&&!stillAvailable(options.archive,activeScene))throw Error("This chat changed. Load another one.");
        // Keep stable indices for every choice already shown. Only /save updates preferences.
        const offset=current.replies.length;
        current={...current,id:extra.id,replies:[...current.replies,...extra.replies]};
        stamp=latest;
        return json({round:current,offset,count:prefs.count});
      }
      if(req.url==="/round"){
        const snapshot=version();
        const corpus=new Corpus(options.archive);
        const prompt=typeof input.prompt==="string"?input.prompt.trim():"";
        if(prompt.length>240)throw Error("Use up to 240 characters.");
        const pool=scenes(corpus.trainingMessages());
        if(!prompt&&!pool.length)throw Error("No one-on-one prompts found. Enter a message on the left to practice.");
        let choices=pool.filter(c=>!used.has(c[0].id));
        if(!choices.length){used.clear();choices=pool}
        const scene=prompt?[{text:prompt,ts:Date.now(),id:"",authorId:"",channelId:""}]:
          choices[Math.floor(Math.random()*choices.length)];
        await (options.ensure??ready)();
        const round=await (options.generate??practiceRound)(corpus,scene,AbortSignal.timeout(90000),undefined,prefs.prompt());
        // Check that none of the chosen messages were edited, deleted or opted out mid-round.
        const latest=version();
        if(!prompt&&latest!==snapshot&&!stillAvailable(options.archive,scene))throw Error("This chat changed. Load another one.");
        if(!prompt)used.add(scene[0].id);
        stamp=latest;
        activeScene=prompt?[]:scene;
        current=round;
        return json({round,model,count:prefs.count,trained:corpus.styleModel().count,prompts:pool.length,manual:!!prompt});
      }
      if(req.url==="/save"){
        if(!current||current.id!==input.id)throw Error("That round expired. Load another chat.");
        if(activeScene.length&&stamp!==version()&&!stillAvailable(options.archive,activeScene))throw Error("This chat changed. Load another one.");
        if(!Array.isArray(input.selected)||input.selected.some((i:number)=>!Number.isInteger(i)||!current?.replies[i]))throw Error("Select valid replies.");
        const chosen=current.replies.filter((_,i)=>input.selected.includes(i));
        const other=current.replies.filter((_,i)=>!input.selected.includes(i));
        const custom=typeof input.custom==="string"?input.custom.trim().slice(0,240):"";
        if(custom)chosen.push(custom);
        prefs.learn(current.chat.at(-1)!.said,chosen,other);
        current=undefined;
      }else if(req.url==="/undo"){
        if(input.count!==prefs.count)throw Error("Another round was saved. Reload first.");
        prefs.undo();
      }else if(req.url!=="/status")return json({},404);
      return json({count:prefs.count});
    }catch(err){
      const msg=(err as Error).message;
      json({error:/ENOENT|EACCES/.test(msg)?"Could not access training data. Check the local data folder.":msg},400);
    }finally{busy=false;lastSeen=Date.now()}
  });
  let activeScene:ReturnType<typeof scenes>[number]=[];
  const idle=setInterval(()=>{if(!busy&&Date.now()-lastSeen>60*60_000)server.close()},60_000);
  idle.unref();
  server.on("close",()=>clearInterval(idle));
  return {server,key};
}

function stillAvailable(file:string, scene:ReturnType<typeof scenes>[number]){
  const latest=new Map(new Corpus(file).trainingMessages().map(d=>[d.id,d.text]));
  return scene.every(d=>latest.get(d.id)===d.text);
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const {server,key}=trainer({archive:fileURLToPath(new URL("../data/corpus.json",import.meta.url)),preferences:new Preferences()});
  process.on("exit",()=>child?.kill());
  process.on("SIGINT",()=>process.exit());
  server.on("close",()=>process.exit());
  server.listen(0,"127.0.0.1",()=>{
    const a=server.address();
    if(!a||typeof a==="string")return;
    const url="http://127.0.0.1:"+a.port+"/#"+key;
    console.log("Asa practice is local. Keep this window open while training. Press Ctrl+C when finished.\n"+url);
    if(!process.argv.includes("--no-open"))spawn("rundll32.exe",["url.dll,FileProtocolHandler",url],{windowsHide:true,stdio:"ignore"}).on("error",()=>console.log("Open the address above in your browser."));
  });
}
