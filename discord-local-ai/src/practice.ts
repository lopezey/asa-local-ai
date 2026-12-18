import { randomUUID } from "node:crypto";
import { allLinesCopied, type Corpus, type CorpusEntry } from "./corpus.ts";
import { chatReply, type Message } from "./local.ts";
import { cleanChatReply, silverContext, textSystemPrompt, slangSection } from "./policy.ts";

export type Turn = {speaker:string; said:string};
export type Round = {id:string; chat:Turn[]; replies:string[]; chatDraft?:number};

// Older archives have no Discord reply targets. Require direct address in
// the wording itself. A question mark, a nearby speaker or a topic isn't enough.
export function directedPrompt(text:string) {
  const line=text.trim().toLowerCase().replace(/[’']/g,"").replace(/\s+/g," ")
    .replace(/^(?:(?:hey|yo|so|wait|ok|okay|bro|bruh|btw|also|@[\w.-]+)[,!? ]+)+/,"");
  if(line.length<5 || line.length>150 || /^["“>]/.test(line))return false;
  if(/\b(?:anyone|anybody|everyone|everybody|yall|guys|folks|chat|you lot|you people|ssn|password|passcode|you all|u all|you two|u two|you both|u both)\b/.test(line))return false;
  // Without a referenced message, these turns usually need missing context.
  if(/\b(?:it|that|this|those|these|they|them|he|she|him|her|there|earlier|above)\b/.test(line) ||
     /\b(?:what do (?:you|u) mean|opinion on|think of|think about|because|about|referring to)\s*[?.!]*$/.test(line))return false;
  // Use the subject of a question, not just any occurrence of "you"
  // (e.g. a caption starting "when you ..." or a reported conversation).
  const question=/^(?:do|did|does|are|arent|can|cant|could|would|should|will|wont|have|havent|were|is|isnt) (?:you|u|your|ur)\b/.test(line)
    || /^(?:what|when|where|why|who|which|how)\b(?: \w+){0,2} (?:do|did|does|are|arent|can|could|would|should|will|have|were|is|was) (?:you|u|your|ur)\b/.test(line)
    || /^(?:whats|what|where|whered|who|why|how|how long|how much until) (?:you|u|your|ur)\b/.test(line);
  const invite=/^(?:(?:you|u) (?:free|down|good|ready|wanna|tryna|want|coming|playing|joining|still up)|(?:you|u) on(?:line)?(?=[?!]|$)|wanna|tryna|want to|down to|wyd|wya)\b/.test(line);
  const request=/^(?:please )?(?:tell me|send me|help me|let me know|join me|hop on|come play)\b/.test(line);
  return question || invite || request;
}

export function scenes(docs:CorpusEntry[]): CorpusEntry[][] {
  const unique=new Map<string,CorpusEntry>();
  for(const doc of docs){
    if(!directedPrompt(doc.text))continue;
    const key=doc.text.toLowerCase().replace(/(.)\1{2,}/g,"$1").replace(/[^\p{L}\p{N}]/gu,"");
    unique.set(key,doc);
  }
  // Only replay what one friend sent. Never ask the model to jump into a thread.
  return [...unique.values()].map(doc=>[doc]);
}

// Word overlap catches cosmetic rewrites even if the casing, emoji or punctuation changes.
function words(s:string) {
  return s.toLowerCase().replace(/[’']/g,"").replace(/(.)\1{2,}/gu,"$1$1")
    .match(/[\p{L}\p{N}]+/gu)??[];
}

export function similar(a:string, b:string) {
  const left=words(a), right=words(b);
  if(left.join("")===right.join(""))return true;
  const x=new Set(left),y=new Set(right);
  let common=0;
  for(const word of x)if(y.has(word))common++;
  return 2*common/(x.size+y.size)>=.75 ||
    (common>=3 && common===Math.min(x.size,y.size) && Math.abs(x.size-y.size)<=3);
}

// Vary the task given to the model, never supply candidate lines.
const approaches=[
  "Vary your opinion, wording and level of interest. Some 1-3 word reactions, a couple of specific questions and a few concrete ideas.",
  "Consider several different takes, including disagreement, a counteroffer and a little dry humor. Skip anything that doesn't fit.",
  "Keep it relaxed. Think of unexpected but relevant questions, honest reactions and practical alternatives.",
  "Try different perspectives from enthusiastic to skeptical. Use the kind of short, understated phrasing friends use."
];

export async function practiceRound(corpus:Corpus, scene:CorpusEntry[], signal:AbortSignal, generate=chatReply, style="", previous:string[]=[]):Promise<Round>{
  const said=scene.at(-1)!.text;
  const chat=[{speaker:"Friend",said}];
  const turn:Message={role:"user",content:JSON.stringify(chat[0])};
  const examples=corpus.examplesFor(said);
  const base=textSystemPrompt(process.env.BOT_NAME||"Asa",false,said+" ")+examples.section+
    corpus.styleModel().prompt()+style+silverContext(said);
  const round:Round={id:randomUUID(),chat,replies:[]};
  const candidates=round.replies;
  const shown=[said,...examples.lines];
  const add=(value:unknown)=>{
    if(typeof value!=="string")return;
    const reply=cleanChatReply(value);
    if(!words(reply).length || reply.length>240 || /https?:|<@|\[\[|^SKIP$|^\s*[\[{]/i.test(reply))return;
    if(allLinesCopied(reply,shown)||similar(reply,said)||previous.some(p=>similar(reply,p))||candidates.some(p=>similar(reply,p)))return;
    candidates.push(reply);
  };
  let failure:unknown;
  // Same prompt components and sampling as the first pass of a regular text turn.
  // Omit private memories and ongoing channel context in the simulator.
  if(!previous.length){
    try{
      add(await generate([{role:"system",content:base},turn],signal));
      if(candidates.length)round.chatDraft=0;
    }catch(err){if(signal.aborted)throw err;failure=err}
  }
  // A compact independent prompt avoids anchoring every alternative to the same
  // retrieved messages. Do not use the live "one reply only" rule for batches.
  const habits=slangSection(said)+corpus.styleModel().prompt()+style+silverContext(said);
  const start=Math.ceil(previous.length/6);
  for(let attempt=0;attempt<3 && candidates.length<6;attempt++){
    // Keep the original draft out of the prompt so its interpretation cannot
    // influence the other candidates. Still compare it during deduplication.
    const avoid=[...previous.slice(1),...candidates.slice(round.chatDraft===0?1:0)].slice(-10).map(t=>t.slice(0,80));
    const guide=approaches[(start+attempt)%approaches.length];
    const instruction="Your friend just texted you directly. Write 8 different ways to answer like a normal person. "+
      guide+" Stick to the real topic. Text only. No made up details, no role play. "+
      "No introductions, labels or numbering. One lowercase reply per line. "+habits+
      (avoid.length?"\nFind fresh ideas. Avoid these earlier replies: "+JSON.stringify(avoid):"");
    try{
      const raw=await generate([{role:"system",content:instruction},{role:"user",content:said}],signal,true);
      let lines:unknown[];
      if(raw.trimStart().startsWith("[")){
        const parsed=JSON.parse(raw);
        if(!Array.isArray(parsed))continue;
        lines=parsed;
      }else{
        lines=raw.split(/\n+/).map(line=>line.trim().replace(/^(?:[-*•]|\d+[.)])\s+/,"").replace(/^["“](.*)["”]$/,"$1")).filter(Boolean);
        if(lines.length<2)continue;
      }
      for(const reply of lines)add(reply);
    }catch(err){
      if(signal.aborted && candidates.length>=2)break;
      if(signal.aborted)throw err;
      failure=err;
    }
  }
  if(candidates.length<2){
    if(!candidates.length && failure && !(failure instanceof SyntaxError))throw failure;
    throw Error("Asa ran out of distinct replies. Try again or write your own.");
  }
  round.replies=candidates.slice(0,6);
  return round;
}
