export interface Message { role: "system" | "user" | "assistant"; content: string; images?: string[] }
const speech = (process.env.SPEECH_URL || ("http://127.0.0.1:"+(process.env.SPEECH_PORT || "8765"))).replace(/\/+$/,"");
export const ollama = (process.env.OLLAMA_URL || ("http://127.0.0.1:"+(process.env.OLLAMA_PORT||11434))).replace(/\/+$/,"");
export let model = (process.env.OLLAMA_MODEL && process.env.OLLAMA_MODEL !== "auto") ? process.env.OLLAMA_MODEL : "qwen3:4b-instruct";
export const visionModel = process.env.VISION_MODEL || "gemma3:4b";
const keepAlive="20m";
export function setActiveModel(next:string){ model = next.trim(); }
export async function listInstalledModels():Promise<string[]>{
  const b=await checked(ollama+"/api/tags",{signal:AbortSignal.timeout(4000)});
  const tags=await b.json() as {models:{name:string}[]};
  return tags.models.map(x=>x.name);
}
async function checked(url:string, init?:RequestInit) {
  const r=await fetch(url,init);
  if (!r.ok) throw Error("Local service HTTP "+r.status+" at "+url);
  return r;
}
export async function health() {
  const a=await checked(speech+"/health",{signal:AbortSignal.timeout(4000)});
  const result=await a.json() as {ready:boolean;voices:string[];whisper?:string};
  const installed=await listInstalledModels();
  if(!installed.some(x=>x===model || x===model+":latest")) throw Error("Run ollama pull "+model);
  return result;
}
export async function warmModel(){
  const r=await checked(ollama+"/api/generate",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({model,prompt:"",stream:false,keep_alive:keepAlive,options:{num_ctx:3072}}),
    signal:AbortSignal.timeout(90000)});
  await r.json();
}
export async function transcribe(pcm:Buffer, signal:AbortSignal):Promise<string>{
  const r=await checked(speech+"/transcribe",{method:"POST",headers:{"Content-Type":"application/octet-stream"},body:new Uint8Array(pcm),signal:AbortSignal.any([signal,AbortSignal.timeout(45000)])});
  return ((await r.json()) as {text:string}).text.trim();
}
export async function synthesize(text:string, voice:string, signal:AbortSignal):Promise<Buffer>{
  const speed=Number(process.env.VOICE_SPEED||"1.05");
  const r=await checked(speech+"/speak",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({text,voice,speed}),signal:AbortSignal.any([signal,AbortSignal.timeout(60000)])});
  return Buffer.from(await r.arrayBuffer());
}
export async function* generate(messages:Message[], signal:AbortSignal):AsyncGenerator<string>{
  const r=await checked(ollama+"/api/chat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({model,messages,stream:true,think:false,keep_alive:keepAlive,options:{temperature:0.65,top_p:0.9,repeat_penalty:1.1,num_predict:72,num_ctx:3072}}),signal:AbortSignal.any([signal,AbortSignal.timeout(90000)])});
  if (!r.body) throw Error("No Ollama response stream");
  let buffer="", sentence="";
  const reader=r.body.getReader(), decoder=new TextDecoder();
  try {
    while(true){
      const {done,value}=await reader.read();
      if(done) break;
      buffer+=decoder.decode(value,{stream:true});
      let index:number;
      while((index=buffer.indexOf("\n"))>=0){
        const line=buffer.slice(0,index); buffer=buffer.slice(index+1);
        if(!line.trim())continue;
        const part=JSON.parse(line);
        if(part.error)throw Error("Ollama generation error");
        sentence+=part.message?.content||"";
        let cut:number;
        while((cut=phraseEnd(sentence))>0){
          const phrase=sentence.slice(0,cut).trim();
          sentence=sentence.slice(cut).trimStart();
          yield phrase;
        }
      }
    }
    if(buffer.trim()){
      const part=JSON.parse(buffer); if(part.error) throw Error("Ollama generation error");
      sentence+=part.message?.content||"";
    }
    if(sentence.trim())yield sentence.trim();
  } finally { await reader.cancel().catch(()=>{}); }
}

// A CPU-only host reads ~60 prompt tokens/s and writes ~9 tokens/s: a long answer after a web
// search can take well over a minute, so give text replies more time than voice.
export const chatTimeoutMs=Number(process.env.CHAT_TIMEOUT_MS)||180_000;

export async function chatReply(messages:Message[], signal:AbortSignal, training = false):Promise<string>{
  const hasImages=messages.some(m=>m.images&&m.images.length>0);
  const targetModel=hasImages?visionModel:model;
  const payload=(m:string)=>JSON.stringify({model:m,messages,stream:false,
    ...(m.startsWith("qwen3")?{think:false}:{}),
    keep_alive:keepAlive,
    options:training
      ? {seed:Math.floor(Math.random()*2147483647),temperature:0.87,top_p:0.93,repeat_penalty:1.08,num_predict:180,num_ctx:3072}
      : {temperature:0.68,top_p:0.9,repeat_penalty:1.08,num_predict:360,num_ctx:3072}});
  let r=await fetch(ollama+"/api/chat",{method:"POST",headers:{"Content-Type":"application/json"},
    body:payload(targetModel),signal:AbortSignal.any([signal,AbortSignal.timeout(chatTimeoutMs)])});
  if(!r.ok&&hasImages&&targetModel!==model){
    // Graceful fallback if vision model isn't pulled yet
    r=await fetch(ollama+"/api/chat",{method:"POST",headers:{"Content-Type":"application/json"},
      body:payload(model),signal:AbortSignal.any([signal,AbortSignal.timeout(chatTimeoutMs)])});
  }
  if(!r.ok)throw Error("Local service HTTP "+r.status+" at "+ollama+"/api/chat");
  const data=await r.json() as {message?:{content?:string};error?:string};
  if(data.error)throw Error("Ollama generation error");
  return (data.message?.content||"").trim();
}

// Wait for a following space to distinguish sentence endings from decimals.
// Avoid forcing a TTS pause after every short interjection or comma.
export function phraseEnd(text:string){
  for(const mark of text.matchAll(/[.!?]+["’”']?(?=\s)|[,;:](?=\s)|[—–]/gu)){
    const end=mark.index+mark[0].length;
    if(/[.!?]/.test(mark[0])){
      if(/\b(?:Mr|Mrs|Ms|Dr|Prof|St|e\.g|i\.e)\.$/i.test(text.slice(0,end)))continue;
      if(end>=4)return end;
    }else if(end>=24)return end;
  }
  return 0;
}

// The chat model can't see. The vision model writes a plain description, the chat
// model answers in Asa's voice, and the description stays in the thread for follow-ups.
export async function describeImage(base64:string, question:string, signal:AbortSignal):Promise<string>{
  const r=await checked(ollama+"/api/chat",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({model:visionModel,stream:false,keep_alive:keepAlive,
      ...(visionModel.startsWith("qwen3")?{think:false}:{}),
      options:{temperature:0.2,num_predict:90,num_ctx:3072},
      messages:[
        {role:"system",content:"Describe this picture for a friend who can't see it, in 1 or 2 plain sentences under 45 words: who or what is in it, "+
          "how they look (face, hair, glasses, expression, clothes, setting), what's happening, any readable text, and any arrows, circles or inset images and what they point at. "+
          "Be specific and blunt, no flattery, and don't guess anyone's name."},
        {role:"user",content:"They asked about it: "+question.slice(0,300),images:[base64]}
      ]}),
    signal:AbortSignal.any([signal,AbortSignal.timeout(45000)])});
  const data=await r.json() as {message?:{content?:string}};
  return (data.message?.content||"").replace(/\s+/g," ").trim().slice(0,700);
}
