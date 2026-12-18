import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { Corpus } from "../src/corpus.ts";
import { casualTurn, GroupStyle, Preferences, styleScore } from "../src/style.ts";
import { directedPrompt, practiceRound, scenes, similar } from "../src/practice.ts";
import { trainer } from "../src/trainer.ts";

const doc=(id:string,authorId:string,text:string,ts=Date.now()-3000,channelId="c")=>({id,authorId,channelId,text,ts});
const temp=()=>mkdtempSync(join(tmpdir(),"asa-practice-"));

test("a different community reverses the learned ranking with no phrase rules",()=>{
  const a="meet me there", b="Meet me there!";
  const train=(line:string)=>new GroupStyle(Array.from({length:300},()=>line));
  const first=train(a), second=train(b);
  assert.ok(first.score(a)>first.score(b));
  assert.ok(second.score(a)<second.score(b));
  assert.ok(Number.isFinite(first.cutoff));
  assert.match(first.prompt(), /about 3 words/);
  assert.doesNotMatch(second.prompt(),/lowercase/);
  assert.equal(casualTurn("explain this answer","a long explanation"),false);
  assert.equal(casualTurn("are yall coming","nah"),true);
});

test("saved preferences generalize to unseen wording, hot reload, and undo",()=>{
  const dir=temp();
  try{
    const path=join(dir,"preferences.json");
    const live=new Preferences(path), editor=new Preferences(path);
    const model=new GroupStyle([]);
    const score=(s:string)=>styleScore(model,live,"what about next week?",s);
    const gap=()=>score("maybe sunday")-score("Maybe Sunday, if it works for everyone.");
    assert.equal(gap(),0);
    editor.learn("can we go?",["bet lets go","sure thing"],["That works for me, I am excited."]);
    live.refresh();
    assert.equal(live.count,1);
    assert.ok(gap()>0);
    assert.equal(new Preferences(path).score("can we go?","bet lets go"),live.score("can we go?","bet lets go"));
    assert.doesNotMatch(readFileSync(path,"utf8"),/can we go|bet lets go|excited/);
    assert.throws(()=>editor.learn("anything",["hello"],["hello"]));
    editor.undo();
    live.refresh();
    assert.equal(gap(),0);
  }finally{rmSync(dir,{recursive:true,force:true})}
});

test("one-on-one practice uses the original speaker's message without unrelated chat",()=>{
  const docs=[doc("1","aaa","we should all play sometime"),doc("2","bbb","i have a test tomorrow"),
    doc("3","ccc","are u free tonight?"),doc("4","ddd","are u free tonight??"),doc("5","aaa","what did you eat for lunch")];
  assert.deepEqual(scenes(docs).map(c=>c.map(t=>t.id)),[["4"],["5"]]);
  assert.deepEqual(scenes(docs.slice(0,2)),[]);
  for(const line of ["are you hopping on orrrr", "do u have minecraft bedrock", "yo, wanna play?", "what's your favorite map?", "what do you think of ranked?", "you down for food", "hop on league"]){
    assert.equal(directedPrompt(line),true,line);
  }
  for(const line of ["he asked if you were free", "anyone on?", "are you guys joining?", "what did u mean by that?", "did you fix it", "when you miss the shot", "are we playing", "i like asa", "what do you mean", "you on the left me on the right"]){
    assert.equal(directedPrompt(line),false,line);
  }
});

test("one regular chat draft and fresh practice options, without copies or cosmetic rewrites",async()=>{
  const dir=temp();
  try{
    const corpus=new Corpus(join(dir,"archive.json"));
    const chat=[doc("2","y","are you home")];
    let calls=0;
    const first=await practiceRound(corpus,chat,AbortSignal.timeout(1000),async(messages,signal,training)=>{
      calls++;
      assert.equal(messages.length,2);
      assert.ok(!messages.some(m=>m.content.includes("authorId")));
      if(calls===1){
        assert.ok(!training);
        assert.equal(JSON.parse(messages[1].content).said,"are you home");
        return "im here";
      }
      assert.equal(training,true);
      assert.match(messages[0].content,/texted you directly/);
      assert.equal(messages[1].content,"are you home");
      if(calls===2)return "invalid";
      return "1. are you home?\n2. IM HERE!\n3. almost\n4. give me a minute\n5. Give me a minute please\n6. whats up\n7. still out\n8. coming back tonight";
    });
    assert.equal(calls,3);
    assert.equal(first.chatDraft,0);
    assert.deepEqual(first.replies,["im here","almost","give me a minute","whats up","still out","coming back tonight"]);
    const more=await practiceRound(corpus,chat,AbortSignal.timeout(1000),async(messages,signal,training)=>{
      assert.equal(training,true);
      assert.match(messages[0].content,/coming back tonight/);
      return "almost...\nnot yet\nwhy\nin the car\nmeet me outside\neta 10\nwho wants to know";
    },"",first.replies);
    assert.equal(more.replies.length,6);
    assert.equal(more.chatDraft,undefined);
    assert.ok(!more.replies.some(t=>first.replies.some(p=>similar(t,p))));
    assert.ok(similar("I'll be home soon","ill be home soon!"));
  }finally{rmSync(dir,{recursive:true,force:true})}
});

test("private trainer requires its session key and learns only explicitly saved rounds",async()=>{
  const dir=temp(), archive=join(dir,"archive.json");
  const corpus=new Corpus(archive,{saveDelayMs:0});
  corpus.add(doc("1","a","just got back",Date.now()-5000));
  corpus.add(doc("2","b","are you playing"));
  const preferences=new Preferences(join(dir,"preferences.json"));
  const {server,key}=trainer({archive,preferences,ensure:async()=>{},generate:async(c,s,signal,generate,style,prior)=>
    practiceRound(c,s,signal,async()=>JSON.stringify(prior?.length?["maybe","later","what time"]:["soon","not today","we can play tomorrow"]),style,prior)});
  try{
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const addr=server.address();
    assert.ok(addr&&typeof addr==="object");
    const url="http://127.0.0.1:"+addr.port;
    const post=(path:string,body={},token=key)=>fetch(url+path,{method:"POST",headers:{"x-practice-key":token},body:JSON.stringify(body)});
    assert.equal((await post("/round",{},"wrong")).status,403);
    const load=async()=>((await (await post("/round")).json()) as {round:{id:string}}).round.id;
    const old=await load(),id=await load();
    assert.equal((await post("/save",{id:old,selected:[1]})).status,400);
    assert.equal((await post("/save",{id,selected:[0,1,2]})).status,400);
    assert.equal(preferences.count,0);
    assert.equal((await post("/more",{id:old})).status,400);
    const added=await (await post("/more",{id})).json() as {round:{id:string;replies:string[]};offset:number};
    assert.equal(added.offset,3);
    assert.deepEqual(added.round.replies,["soon","not today","we can play tomorrow","maybe","later","what time"]);
    assert.equal(preferences.count,0);
    assert.equal((await post("/save",{id,selected:[0]})).status,400);
    assert.equal((await post("/save",{id:added.round.id,selected:[0,4],custom:"give me five"})).status,200);
    assert.ok(preferences.score("are you playing","later")>preferences.score("are you playing","not today"));
    assert.equal(preferences.count,1);
    assert.equal((await post("/save",{id,selected:[0]})).status,400);
    assert.equal((await post("/undo",{count:1})).status,200);
    assert.equal(preferences.count,0);
    const stale=await load();
    corpus.optOut("b");
    assert.equal((await post("/save",{id:stale,selected:[0]})).status,400);
    assert.equal((await post("/round")).status,400,"never fall back to unrelated snippets");
    const manual=await (await post("/round",{prompt:"could you join me?"})).json() as {manual:boolean;round:{id:string;chat:{said:string}[]}};
    assert.equal(manual.manual,true);
    assert.equal(manual.round.chat[0].said,"could you join me?");
    assert.equal((await post("/save",{id:manual.round.id,selected:[0]})).status,200);
    assert.doesNotMatch(readFileSync(archive,"utf8"),/could you join me/);
  }finally{server.close();rmSync(dir,{recursive:true,force:true})}
});
