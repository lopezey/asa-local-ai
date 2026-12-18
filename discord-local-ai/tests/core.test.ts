import {test} from "node:test";
import assert from "node:assert/strict";
import {downsample,upsample,rms} from "../src/audio.ts";
import {mentioned,shouldReply,cleanSpeech,spokenText,stripBotMention,cleanChatReply} from "../src/policy.ts";
import {phraseEnd} from "../src/local.ts";
test("48k stereo -> 16k mono",()=>{
  const data=Buffer.alloc(3840);for(let i=0;i<data.length;i+=2)data.writeInt16LE(1000,i);
  const result=downsample(data);assert.equal(result.length,640);assert.equal(rms(result),1000);
});
test("24k mono -> 48k stereo",()=>{
  const data=Buffer.alloc(4);data.writeInt16LE(-1000,0);data.writeInt16LE(1000,2);
  const result=upsample(data);assert.deepEqual([...Array(8)].map((_,i)=>result.readInt16LE(i*2)),[-1000,-1000,0,0,1000,1000,1000,1000]);
});
test("conversation modes",()=>{
  const turns=[{name:"Eder",text:"hey Nova, what do you think?"}];
  assert.equal(mentioned("NOVA!","Nova"),true);
  assert.equal(mentioned("Supernova","Nova"),false);
  assert.equal(shouldReply("name",turns,"Nova",0),true);
  assert.equal(shouldReply("name",[{name:"Eder",text:"hey"}],"Nova",100000),false);
  assert.equal(shouldReply("social",[{name:"Eder",text:"hey"}],"Nova",15000,0.1),true);
  assert.equal(shouldReply("social",[{name:"Eder",text:"hey"}],"Nova",100,0.1),false);
  assert.equal(cleanSpeech("*laughs* Hey!"),"Hey!");
});
test("Asa pronunciation and observed Whisper variants stay local to this bot",()=>{
  assert.equal(spokenText("Asa, NASA is calling.","Asa"),"Ah-sa, NASA is calling.");
  assert.equal(spokenText("Asa","Nova"),"Asa");
  for(const alias of ["Asa","Ah-sa","Aasah","Asah","Ah sa"]){
    assert.ok(mentioned("Hey "+alias+"!", "Asa"));
    assert.ok(!mentioned(alias,"Nova"));
  }
  assert.ok(!mentioned("NASA ASAP","Asa"));
});
test("solo social replies do not change group or name-only policy",()=>{
  const turns=[{name:"Test",text:"Should I push?"}];
  assert.equal(shouldReply("social",turns,"Asa",100,1,true),true);
  assert.equal(shouldReply("social",turns,"Asa",100,1,false),false);
  assert.equal(shouldReply("name",turns,"Asa",100,1,true),false);
});
test("speech chunks break on short answers but preserve decimals and brief pauses",()=>{
  assert.equal(phraseEnd("Wait! Don't go."),5);
  assert.equal(phraseEnd("Oh, wait."),0);
  assert.equal(phraseEnd("It was 3.14"),0);
  assert.equal(phraseEnd("Ask Dr. Smith"),0);
  assert.equal(phraseEnd("Wait for the others to get behind you, then push."),38);
});
test("cleanSpeech strips emojis and bracketed stage directions for TTS",()=>{
  assert.equal(cleanSpeech("Hi there! 🌟 [laughs] Wait—really? 😂"),"Hi there! Wait—really?");
});
test("@mention and DM chat helpers clean tags and clamp Discord message length",()=>{
  assert.equal(stripBotMention("<@123456789012345678> settle this with @Alex","123456789012345678"),"settle this with @Alex");
  assert.equal(stripBotMention("hey <@!123456789012345678>","123456789012345678"),"hey");
  assert.equal(stripBotMention("<@123456789012345678>","123456789012345678"),"");
  assert.equal(cleanChatReply("yo what up 🥀"),"yo what up 🥀");
  assert.equal(cleanChatReply("*sips coffee*\nviper. always has that edge."),"viper. always has that edge.");
  assert.equal(cleanChatReply("grabs a mug and sips from it\nviper. always has that edge."),"viper. always has that edge.");
  const long="Sentence one is here. ".repeat(110);
  const clamped=cleanChatReply(long);
  assert.ok(clamped.length<=1950);
  assert.ok(clamped.endsWith("."));
});
