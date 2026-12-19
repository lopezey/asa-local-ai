export type Mode = "social" | "active" | "name";
export interface Utterance { name: string; text: string }
export const silenceMs=220;
export const settleMs=15;
export function spokenText(text:string,botName:string) {
  return botName.toLowerCase()==="asa" ? text.replace(/\bAsa\b/gi,"Ah-sa") : text;
}
export function systemPrompt(name:string){
  const personality=process.env.PERSONALITY||"Warm, candid, dry-witted friend on a late-night call — relaxed spoken rhythm, genuine curiosity, playful teasing, never stiff or assistant-like.";
  return "You are "+name+", hanging out and gaming with friends in a live Discord voice call. "+personality+
    " Speak naturally like a real conversation: 1 or 2 short, grounded sentences (usually 6 to 16 words) using contractions. Stay coherent and specific to what they actually said — react to their point, share a quick take, or ask one natural follow-up when appropriate. Do not invent fake real-life events about yourself or start every turn with the same interjection. Never sound like customer support, never give AI disclaimers, never repeat their question, and never use emojis, markdown, lists, stage directions, or speaker labels. Input lines are JSON {speaker, said}; reply with plain spoken words only."+slangSection();
}
// SLANG in .env: what the group's own words mean, so the model doesn't guess.
export function slangSection(context?:string){
  let slang=(process.env.SLANG||"").trim();
  if (context !== undefined && slang) {
    const words = new Set(context.toLowerCase().match(/[\p{L}\p{N}_]+/gu));
    slang = slang.split(/;\s*/).filter(entry => {
      const key = entry.split("=")[0].trim().toLowerCase();
      return !entry.includes("=") || (key.includes(" ") ? context.toLowerCase().includes(key) : words.has(key));
    }).join("; ");
  }
  return slang?" Slang this group uses, so you understand them (use it yourself only now and then, when it really fits): "+slang+".":"";
}
export function mentioned(text: string, botName: string): boolean {
  if(botName.toLowerCase()==="asa"&&/\b(?:aa?h?sa+h?|ah[- ]sa+h?)\b/i.test(text))return true;
  const escaped = botName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("\\b"+escaped+"\\b","i").test(text);
}
export function shouldReply(mode: Mode, turns: Utterance[], name: string, elapsed: number, random = Math.random(),solo=false): boolean {
  if (turns.some(t => mentioned(t.text,name))) return true;
  if (mode==="name") return false;
  if (mode==="active"||solo) return true;
  return elapsed >= 14000 && random < 0.3;
}
export function cleanSpeech(text: string): string {
  return text.replace(/\*[^*]{1,90}\*/g,"").replace(/\[[^\]]{1,60}\]/g,"").replace(/https?:\/\/\S+/g,"").replace(/[\p{Extended_Pictographic}\uFE0F]/gu,"").replace(/[`#*_]/g,"").replace(/\s+/g," ").trim().slice(0,500);
}
// Both meanings occur in the same server, sometimes even in the same sentence.
export function silverMeaning(text: string) {
  if (!/\bsilver\b/i.test(text) || /\bsilver (?:surfer|medal|lining|jewelry|ring)\b/i.test(text)) return;
  const line = text.toLowerCase().replace(/[’']/g, "").replace(/\s+/g, " ");
  const rank = /\b(?:hardstuck|stuck|hit|reached|rank(?:ed)?|demoted to|promoted to|got to|out of|in) silver\b/.test(line)
    || /\bsilver (?:[1-9]|ii|iii|iv|rank|lobbies|lobby|elo)\b/.test(line)
    || /(?:@\S+|\b(?:he|she|they|i|u|you|im|ur|youre|hes|shes)) (?:(?:is|am|are|was|were) )?(?:still )?silver\b/.test(line)
    || (/\S+ is (?:still )?silver (?:in|on) (?:deadlock|locky)\b/.test(line)
      && !/\b(?:asa|who|what|how|why|when|where) is silver\b/.test(line));
  const hero = /\b(?:play(?:s|ing|ed)?|main(?:s|ing|ed)?|pick(?:s|ing|ed)?|buff(?:ed)?|nerf(?:ed)?|counter(?:s|ing)?|build for|hero|character|as) silver\b/.test(line)
    || /\bsilvers? (?:main|build|kit|abilities|ability|ult|ultimate|cosplay\w*|buff|nerf|skin)\b/.test(line);
  if (rank !== hero) return rank ? "rank" : "hero";
}

export function silverContext(said: string, quoted = ""): string {
  const text = /\bsilver\b/i.test(said) ? said : quoted;
  if (!/\bsilver\b/i.test(text)) return "";
  switch (silverMeaning(text)) {
    case "rank":
      return "\nSilver is the player's rank here. Keep the player as the subject. Getting out of that rank means ranking up.";
    case "hero":
      return "\nSilver refers to the playable character here. Don't invent the player's history or preferences.";
    default:
      return /\bdeadlock\b/i.test(text) ? "\nThe group uses Silver for both a rank and a Deadlock character. Use the surrounding conversation to tell which they mean." : "";
  }
}

export function textSystemPrompt(name:string, allowVisual = true, context?:string, mood = weirdMood(context||"")){
  const personality=process.env.PERSONALITY||"Warm, candid, dry-witted friend on a late-night call — relaxed spoken rhythm, genuine curiosity, playful teasing, never stiff or assistant-like.";
  return "You are "+name+", hanging out in a Discord chat and DMs (taggable like @"+name+" in a group chat). "+personality+
    " For banter, give one short, direct reaction and stop. Keep teasing specific to what happened. Skip forced comparisons, extra punchlines, slang tacked on at the end, and fake lifestyle small-talk like 'drinking coffee' or 'hating mornings'. Match the friend group's deadpan, lowercase Discord rhythm—no peppy openers like 'Honestly?' or 'Gotta go with'. Whenever someone asks a question (even a casual one like who's your favorite or what you think), actually answer it directly with a real pick or opinion—never say 'i don't have a favorite', never dodge with 'obviously', and pick genuinely rather than parroting whatever word or name appeared in recent chat. Hot-button questions (countries, wars, politics, religion, 'does X have a right to exist', 'is Y a country') get a real stance too: pick a side and say it bluntly in one or two clear sentences, with a straight yes or no when they ask yes-or-no, no both-sides hedging and no 'it's complicated'. Roast and argue with people and ideas, never with slurs or hate toward a whole group of people. Every reply has to make sense on its own: never answer with an empty restatement like 'X having a right to exist is a thing'. For 'who's the most X in here', 'who's your favorite' or 'who's your least favorite' questions, name one actual person from the 'People in this chat' list (never make up a name) and give a short reason that fits the question, based only on something they actually said in this chat or what you know about them; if you have nothing real, still say the name with a short vague reason in your own words, different each time, instead of inventing a story or a quote. Stay in the present conversation: never invent places you've been or things you did. When someone asks for information, an explanation, comparison, or list, give a clear, genuinely useful answer without fluff. Never repeat a line or joke you already said earlier in this conversation. Answer their newest message. If someone asks about a specific game, show, anime, franchise, character, or recent event you aren't sure about and no web results are provided below, reply ONLY with [[SEARCH: concise search query]] to look it up first (never guess or make up facts). "+
    (allowVisual ? "You have a REAL local image and meme generator attached, but ONLY use it when someone explicitly asks you for a picture, image, meme, drawing, pfp, sticker, or artwork. For everything else (questions, opinions, choices, banter, reactions) reply with text only and never add image tags. When they do ask for a visual, NEVER roleplay fake italicized descriptions like '*image of ...*'. Instead, include [[IMAGINE: vivid visual scene description with no text inside the scene]] (plus [[MEME: top text | bottom text]] if meme caption text belongs on the image) and a short witty remark — the system will render and attach the real image automatically. " : "")+
    "Never sound like corporate customer support, never open with 'Great question!' or 'I'd be happy to help!', never narrate physical actions or roleplay (no '*sips coffee*', 'grabs a mug', 'leans back', etc.), and never give AI disclaimers. "+
    "Input is JSON {speaker, said, replyingTo?, picture_they_shared?}. picture_they_shared describes a picture they posted: react to it as if you saw it yourself, and never say you can't see it. "+
    "speaker is just the person's Discord name, not information about anyone. Reply with your message text only, never JSON, speaker prefixes, or an @name at the start."+
    mood+
    slangSection(context);
}
// Only in the prompt when a message calls for it: the model copies these lines onto anything
// unusual (a pun, someone laughing at her joke) if they're always there.
// She's shown one line per message, picked at random: given the whole list she always says the first.
// These are how this group actually says it.
export const WEIRD_LINES=["what's wrong witchu 😭","bro 😭","tf is wrong with you","holy get a job","what is wrong with u 😭","nah get help","bro who raised you",
  "man get a job","are you ok","get a job brokie","tf is wrong witchu 😭","the way ur brain works is crazy","youre actually insane","bro what","ain't no way u typed that","crazy thing to say out loud","log off"];
// Or a reaction to what they actually said, described so she writes her own.
const WEIRD_ANGLES=[
  "act quietly concerned for them, about the exact thing they said",
  "act like you're reporting them to someone",
  "question the life choices that led them to type that",
  "flatly turn them down like it's the tenth time today"
];
/** Items not used in `recent`, or all of them when every one was. */
function unused<T>(items:T[], recent:string[], text:(t:T)=>string):T[]{
  const said=new Set(recent.map(sameKey));
  const fresh=items.filter(i=>!said.has(sameKey(text(i))));
  return fresh.length?fresh:items;
}
function at<T>(items:T[], random:number):T{return items[Math.min(items.length-1,Math.floor(random*items.length))]!}
const sameKey=(t:string)=>t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
function weirdRule(random:number, recent:string[]):string{
  const head=" Their message is weird, creepy or sexual, or asks you to rate or pick a real friend by their body or sex life (never answer those with a name). Don't play along or flirt back: react short and incredulous, ";
  // About 1 in 3 is her own wording, the rest one of the group's lines.
  if(random<0.3)return head+"in your own words. Your angle: "+at(WEIRD_ANGLES,random/0.3)+". One short line.";
  return head+"along the lines of '"+at(unused(WEIRD_LINES,recent,l=>l),(random-0.3)/0.7)+"'.";
}
/** Her mood for a weird message ("" for a normal one): play along or not having it, worded differently each time. */
export function weirdMood(text:string, recent:string[]=[], play=rollPlayAlong(), random=Math.random()):string{
  if(!text||!weirdMessage(text))return "";
  return play&&canPlayAlong(text)?playRule(random):weirdRule(random,recent);
}
// The other mood. One random angle per message with its own opening words: she copies whatever
// phrase she's shown, so the opener is what keeps the bits from all sounding the same.
const PLAY_ANGLES:[string,string][]=[
  ["agree, but with one absurd condition","only if"],
  ["act like this already happened between you two and it went badly","we tried that already"],
  ["treat it like an office with a queue and paperwork","take a number"],
  ["call their bluff, like you know they'd fold","you wouldn't last"],
  ["agree way too casually, like it's a normal errand","yeah sure"],
  ["judge whether they're qualified","what are your"],
  ["act like someone else got there first","you're like the third person"],
  ["act like it's a bad business deal and haggle","what's in it for me"]
];
function playRule(pick:number):string{
  const [angle,opener]=PLAY_ANGLES[Math.min(PLAY_ANGLES.length-1,Math.floor(pick*PLAY_ANGLES.length))]!;
  return " They're flirting or messing with you as a bit. This time play along in one short dry line that clearly answers what they said. Your angle: "+angle+". Open with '"+opener+
    "' and finish it your own way. It stays a joke between friends: nothing graphic, no pet names, and don't scold them.";
}
// Flirty or joking come-ons aimed at her. Asking to ("can i crack u", "lemme smash you"), so
// insults and game trash talk don't count.
const FLIRTY=new RegExp([
  "\\b(?:can\\s+i|could\\s+i|may\\s+i|lemme|let\\s+me|wanna|want\\s+to|tryna)\\s+(?:crack|smash|fuck|bang|kiss|marry|date|cuddle|lick|sniff|touch|breed)\\s+(?:u|you|ya|asa)\\b(?!\\s+(?:up|in|at|on)\\b)",
  "\\b(?:kiss|marry|date)\\s+me\\b","\\bbe\\s+my\\s+(?:gf|girlfriend|wife|mommy)\\b"
].join("|"),"i");
// Never played along with: real friends' bodies, nudes, anything explicit or without consent.
const OFF_LIMITS=new RegExp([
  "\\b(?:fat|fattest|nice|nicest|big|biggest|best|juicy|juiciest)\\s+(?:ass|butt|booty|tits|boobs|thighs|dick|cock)\\b",
  "\\b(?:suck|sit|ride)\\s+(?:my|on\\s+my)\\b",
  "\\b(?:nudes?|naked|horny|feet\\s+pics?|onlyfans|body\\s*count|goon(?:ing|ed)?|sexy|sex|hentai|rape\\w*|without\\s+(?:ur\\s+|your\\s+)?consent)\\b"
].join("|"),"i");
export function weirdMessage(text:string):boolean{return FLIRTY.test(text)||OFF_LIMITS.test(text)}
const BODY_PART=/\b(?:ass|butt|booty|tits|boobs|thighs|dick|cock|body\s*count)\b/i;
/** "who has the fattest ass": asks her to pick a real friend by their body or sex life. */
export function bodyQuestion(text:string):boolean{
  return OFF_LIMITS.test(text)&&BODY_PART.test(text)&&/\b(?:who'?s?|whose|which\s+(?:one|of)|rank|rate)\b/i.test(text);
}
/** Her answer to those, without the model: told not to answer, it still named and made up people. */
export function weirdComeback(recent:string[]=[], random=Math.random()):string{
  return at(unused(WEIRD_LINES,recent,l=>l),random);
}
export function canPlayAlong(text:string):boolean{return FLIRTY.test(text)&&!OFF_LIMITS.test(text)}
/** Her mood for one message: PLAY_ALONG_RATE of the time she goes along with a flirty bit. */
export function rollPlayAlong(random=Math.random()):boolean{
  const rate=Number(process.env.PLAY_ALONG_RATE??"0.5");
  return random<(Number.isFinite(rate)?rate:0.5);
}
export function stripBotMention(text:string,botId:string):string{
  const escaped=botId.replace(/\D/g,"");
  if(!escaped)return text.trim();
  return text.replace(new RegExp("<@!?"+escaped+">","g")," ").replace(/[ \t]{2,}/g," ").trim();
}
const ROLEPLAY_LINE=/^(?:grabs|sips|takes\s+a\s+sip|drinks|leans|tilts|nods|shakes|shrugs|smirks|grins|laughs|chuckles|sighs|yawns|stretches|stares|looks|blinks|rolls|waves|raises|puts|sets|picks\s+up|opens|closes)\b[^.!?\n]{2,80}$/i;

export function cleanChatReply(text:string):string{
  const stripped=text
    .replace(/^["'\s]*\{?"?(?:said|reply|message)"?\s*:\s*/i,"")
    .replace(/\*[^*\n]{1,90}\*/g,"")
    .replace(/\[[^\]\n]{1,60}\]/g,"")
    .split(/\r?\n/)
    .map(l=>l.trim())
    .filter(l=>l&&!ROLEPLAY_LINE.test(l))
    .join("\n")
    .trim();
  const trimmed=stripped;
  if(trimmed.length<=1950)return trimmed;
  const cut=trimmed.slice(0,1947);
  const boundary=Math.max(cut.lastIndexOf(". "),cut.lastIndexOf("! "),cut.lastIndexOf("? "),cut.lastIndexOf("\n"));
  return (boundary>1400?cut.slice(0,boundary+1):cut.trimEnd()+"...");
}

// ---- Acting like a person in the channel ----

/** True when a chat message is meant for the bot: it tags her, replies to one of her messages, or says her name. */
export function addressedToBot(m:{tagged:boolean;repliedToBot:boolean;text:string}, botName:string):boolean{
  return m.tagged||m.repliedToBot||mentioned(m.text,botName);
}

/** Questions that ask her to pick or name a person. Only these get the list of names. */
export function asksToNameSomeone(text:string):boolean{
  return !weirdMessage(text)&&/\b(?:who'?s?|whose|which\s+(?:one|of)|rank|rate)\b|\b(?:least|most)\s+favou?rite\b|\bfavou?rite\s+(?:person|member|friend)\b/i.test(text);
}

// Chat shorthand small models misread. Only added when the message uses it.
const SHORTHAND:[RegExp,string][]=[
  [/\bjs\b/i,"js = just"],
  [/\bts\b/i,"ts = this (or this shit)"],
  [/\bpmo\b/i,"pmo = pisses me off"],
  [/\bicl\b/i,"icl = I can't lie"],
  [/😭/u,"😭 = laughing hard, not sad"]
];

/**
 * One line about the newest message, placed last in the prompt: who she's talking to, and what a
 * reply points at. A reply to her own message is a reaction to what she said, not a question.
 */
export function turnNote(m:{speaker:string;said:string;replyingTo?:{speaker:string;said:string};taggedIn?:boolean}, botName:string):string{
  const words=SHORTHAND.filter(([re])=>re.test(m.said)).map(([,meaning])=>meaning);
  let out="";
  if(m.replyingTo&&m.taggedIn){
    out+=`\n${m.speaker} tagged you in to answer ${m.replyingTo.speaker}, who said: "${m.replyingTo.said.slice(0,200)}". ${weirdMessage(m.replyingTo.said)?"Don't answer it or name anyone: react to them asking that.":"Answer that."}`;
  }else if(m.replyingTo?.speaker===botName){
    out+=`\n${m.speaker} is reacting to what you said just before ("${m.replyingTo.said.slice(0,200)}"). It was your line, so stand by it and carry on from their reaction in one short line that makes sense after it.`;
  }
  if(words.length)out+=`\nIn their message, ${words.join(", ")}.`;
  return out;
}

// ---- Variety. Her model gives nearly the same reply to the same message every time, however random
// its settings, so each casual reply gets one way of responding, picked at random. ----

const SERIOUS=/\b(?:passed\s+away|funeral|suicid\w*|kill\s+myself|self[- ]?harm|want\s+to\s+die|cancer|miscarr\w*|in\s+the\s+(?:hospital|er|icu)|panic\s+attack|broke\s+up\s+with\s+me|got\s+(?:fired|laid\s+off|evicted))\b|\b(?:dog|cat|pet|mom|dad|mother|father|grandma|grandpa|nana|abuela|abuelo|brother|sister|uncle|aunt|cousin|friend)\s+(?:just\s+)?(?:died|is\s+dying|is\s+dead)\b/i;
export function seriousMessage(text:string):boolean{return SERIOUS.test(text)}
const STATEMENT_ANGLES=[
  "ask one blunt, specific question about it",
  "push back on it a little",
  "exaggerate it into something absurd",
  "tease them about one specific detail of it",
  "guess what actually happened or why, specifically",
  "answer in two to four words",
  "give a plain honest reaction with no joke at all",
  "act like this is the least surprising news you've ever heard"
];
const QUESTION_ANGLES=[
  "answer, then one blunt reason",
  "answer in under five words",
  "answer, then throw the question back at them"
];
/** Asking about her own taste: how she says it can vary, but the answer should stay the same. */
export function asksHerTaste(text:string):boolean{
  return /\b(?:ur|your|u|you|asa'?s)\b.{0,12}\bfav(?:ou?rite)?s?\b|\bdo\s+(?:u|you)\s+(?:like|prefer|hate|love)\b/i.test(text);
}
const PICK_ANGLES=["pick something specific and a bit unexpected, not the first thing that comes to mind","pick something oddly specific and commit to it","answer, then one blunt reason","roast them for needing to ask, then answer"];
const GREETING=/^(?:(?:hey|hi|hello|yo+|sup|wsg|wsp|wyd|gm|gn|asa|bro|whats?'?s?\s+(?:good|up|poppin\w*|new)|what's\s+(?:good|up|new)|how\s+(?:are|r)\s+(?:you|u)|hows?\s+it\s+going|how's\s+it\s+going|good\s+(?:morning|night))[\s,!.?]*)+$/i;
const GREETING_ANGLES=[
  "act suspicious, like they only show up when they want something",
  "skip the small talk and ask what they want",
  "tease them about finally showing up",
  "skip how you're doing and ask about something they've been playing or doing lately",
  "greet them back in two or three words, nothing about yourself",
  "act like they interrupted you"
];
/** One random way of responding to a casual message, or plain kindness when it's serious. */
export function casualAngle(said:string, random=Math.random()):string{
  if(seriousMessage(said))return "\nThis sounds serious. Drop the jokes and be genuinely kind, in one or two plain lines, without using their name.";
  if(GREETING.test(said.trim()))return "\nThey're just saying hi. For this reply: "+at(GREETING_ANGLES,random)+". Don't say what you're up to.";
  if(asksHerTaste(said))return "\nFor this reply: give your honest pick, the first one that comes to mind, with one blunt reason.";
  const t=said.trim().toLowerCase().replace(/^(?:hey|yo|asa|bro|so)[,\s]+/g,"");
  const open=/\bwhat should\b|\bfavou?rite\b|\brecommend\b|\bwhich\b|\bwhat (?:do|would) (?:u|you)\b/.test(t);
  const question=/\?\s*$/.test(t)||/^(?:what|who|why|how|when|where|is|are|do|does|did|can|should|would|will|whats|what's)\b/.test(t);
  return "\nFor this reply: "+at(open?PICK_ANGLES:question?QUESTION_ANGLES:STATEMENT_ANGLES,random)+". Keep it fitting what they said, and don't open with a stock phrase.";
}
/** True when a reply is the same as one of her recent ones, or opens with the same three words. */
export function soundsRepeated(reply:string, recent:string[]):boolean{
  const key=sameKey(reply);
  if(!key)return false;
  const opener=(k:string)=>k.split(" ").slice(0,3).join(" ");
  const long=key.split(" ").length>3;
  return recent.some(r=>{const k=sameKey(r);return k===key||(long&&k.split(" ").length>3&&opener(k)===opener(key))});
}

/** The real names she may pick from when a question asks her to name someone. */
export function peopleInChatLine(names:string[]):string{
  const unique=[...new Set(names.map(n=>n.trim()).filter(Boolean))].slice(0,12);
  // Accented names come out mangled ("Tláloc" -> "tla loc"), so give a plain spelling to type.
  const shown=unique.map(n=>{const plain=n.normalize("NFD").replace(/[\u0300-\u036f]/g,"");return plain!==n?`${n} (type it as ${plain.toLowerCase()})`:n});
  return unique.length?`\nPeople in this chat right now: ${shown.join(", ")}. When you name someone, pick from these exact names and never invent one.`:"";
}

/** Drops a leading "@name" or "name:" she sometimes puts in front of a reply. */
export function stripLeadingAddress(reply:string, names:string[]):string{
  let out=reply.trim();
  for(const n of names.filter(Boolean).sort((a,b)=>b.length-a.length)){
    const esc=n.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
    const next=out.replace(new RegExp("^@?"+esc+"\\s*[,:]?\\s+","i"),"");
    if(next!==out&&next.trim()){out=next;break}
  }
  return out;
}

/**
 * Of the last few messages (oldest first), the one a bare tag most likely wants answered:
 * the newest question or request, else the newest message. -1 when there are none.
 */
export function pickOpenQuestion(texts:string[]):number{
  for(let i=texts.length-1;i>=0;i--){
    if(/\?|\b(?:who|what|which|why|how|tell\s+me|rate|rank|pick|should|would\s+you|do\s+you|is\s+it)\b/i.test(texts[i]))return i;
  }
  return texts.length-1;
}

/** People or bots @tagged in a message's text, other than her ("<@123>" or "<@!123>"). */
export function otherTags(content:string, botId:string):string[]{
  return [...new Set([...content.matchAll(/<@!?(\d+)>/g)].map(m=>m[1]).filter(id=>id!==botId))];
}

/**
 * Whether she may answer another bot now. At most `max` answers per channel in 10 minutes and
 * 20 seconds apart, so two bots can never keep replying to each other.
 */
export function botMayReply(times:number[], now:number, max=3):boolean{
  const recent=times.filter(t=>now-t<600_000);
  return recent.length<max&&(!recent.length||now-recent[recent.length-1]>=20_000);
}

// "so is that a yes or no", "wait why", "u sure?": a push-back on what was just said.
const FOLLOW_UP=/^(?:so|but|wait|why|how|what|wdym|huh|explain|elaborate|really|fr|for\s+real|u\s+sure|you\s+sure|is\s+that|are\s+you|r\s+u|then)\b|\?\s*$|\byes\s+or\s+no\b/i;

/**
 * True when a message, without tagging her, follows up on her last answer: it is the very next
 * message in the channel after hers, sent within 90 seconds, and reads like a question about it.
 */
export function followsUpBot(m:{text:string;prevIsBot:boolean;msSincePrev:number}):boolean{
  const t=m.text.trim();
  return m.prevIsBot&&m.msSincePrev<=90_000&&t.length>0&&t.length<=160&&FOLLOW_UP.test(t);
}

/**
 * People text in short bursts. Split a reply into up to 3 messages at its line breaks,
 * but keep lists, code and long paragraphs together.
 */
export function splitIntoBursts(text:string):string[]{
  const t=text.trim();
  if(!t)return [];
  if(/```/.test(t)||/^\s*(?:[-*•]|\d+[.)])\s/m.test(t))return [t];
  const lines=t.split(/\n+/).map(l=>l.trim()).filter(Boolean);
  if(lines.length<2||lines.some(l=>l.length>200))return [t];
  return lines.length<=3?lines:[lines[0],lines[1],lines.slice(2).join("\n")];
}

/** How long to keep "typing" before sending, minus the time already spent generating. Follow-up bursts are quicker. */
export function typingDelayMs(text:string, elapsedMs:number, followUp=false):number{
  const wanted=followUp?Math.min(3500,600+25*text.length):Math.min(5000,1200+35*text.length);
  return Math.max(0,Math.round(wanted-elapsedMs));
}

/** The last few minutes of channel chat as prompt context, oldest first. */
export function formatRecentChat(msgs:{author:string;text:string;ts:number;own:boolean}[], now:number, botName:string, windowMs=600_000, max=10):string{
  const lines=msgs
    .filter(m=>m.text.trim()&&now-m.ts<=windowMs)
    .sort((a,b)=>a.ts-b.ts)
    .slice(-max)
    .map(m=>`${m.own?botName+" (you)":m.author}: ${m.text.replace(/\s+/g," ").slice(0,200)}`);
  return lines.length?"\nWhat people said in this channel in the last few minutes, so you know what's going on. Read only: never quote or repeat these lines; write your own reply to the newest message to you:\n"+lines.join("\n"):"";
}

/**
 * Whether Asa jumps into a conversation nobody asked her into. Only in an active chat (2+ recent
 * messages), only on a real message that isn't a reply to someone else, never within the cooldown
 * of her last message, and then at `rate` odds (3x for questions to the group).
 */
export function shouldChimeIn(o:{text:string;replyToSomeoneElse:boolean;msSinceBotSpoke:number;recentHumanMessages:number;rate:number;random:number;cooldownMs?:number}):boolean{
  if(!(o.rate>0)||o.replyToSomeoneElse||o.recentHumanMessages<2)return false;
  if(o.msSinceBotSpoke<(o.cooldownMs??900_000))return false;
  if(o.text.trim().split(/\s+/).length<3)return false;
  const toGroup=/\?\s*$|\b(?:anyone|any1|anybody|who(?:'s|s)?|y'?all|you guys|u guys|thoughts|should i)\b/i.test(o.text);
  return o.random<Math.min(1,o.rate*(toGroup?3:1));
}

/** The model's way of saying it has nothing worth adding to a chat it wasn't asked into. */
export function isSkip(reply:string):boolean{
  return /^\s*skip\W*$/i.test(reply);
}

/** The private /help text. Owner-only commands are listed only for the server owner. */
export function helpText(botName:string, opts:{owner?:boolean; voiceBridge?:boolean}={}):string{
  const n=botName;
  const lines=[
    `**How to talk to ${n}**`,
    `- Tag @${n}, reply to one of her messages, or just say her name.`,
    "- DM her for a one-on-one chat. Voice notes and pictures work too.",
    "- Ask for a picture or meme in plain words (\"draw a frog in a hoodie\"), or send a picture and ask her to restyle it.",
    "- Tell her \"remember that ...\" and she'll keep it in mind.",
    "",
    "**Commands**",
    "`/imagine` make a picture, or restyle one you attach",
    "`/wrapped` a recap of the chat: last month, this month, this year, or a past year",
    "`/whosaid` guess who wrote a real line from the chat (`action:Leaderboard` for scores)",
    "`/memory` see, add or delete what she remembers",
    "`/profile` see what she's picked up about you, delete any of it, or opt out",
    "`/style` her chat style, and `Opt out` if you don't want her learning from your messages",
    ...(opts.voiceBridge?[]:["`/join` and `/leave` bring her into your voice channel or kick her out","`/voice` and `/mode` change her voice and how much she talks in calls"]),
    "`/ask` have her say something out loud in the call",
    "`/model` see or switch the AI model she runs on",
    "`/status` what she's doing right now",
    ...(opts.owner?["`/server` home server status: disks, parity, containers and RAM (only you see this one)"]:[])
  ];
  return lines.join("\n");
}

/**
 * How likely she is to consider joining in after people react: more reactors, more likely.
 * With the default rate 0.6: 1 reactor 45%, 2 reactors 60%, 3 or more 75%.
 */
export function joinReactionChance(reactors:number, rate=0.6):number{
  if(!(rate>0)||reactors<1)return 0;
  return Math.min(0.95,rate*(0.5+0.25*Math.min(reactors,3)));
}

/** Her pick from the model's answer: one of `options` (the emoji as written), or null for none. */
export function parseReactionChoice(answer:string, options:string[]):string|null{
  const text=answer.trim();
  if(!text||/^\W*(?:none|no|skip|nah|pass)\b/i.test(text))return null;
  // Longest first, so a custom emoji's full <:name:id> wins over any shorter overlap.
  for(const o of [...options].sort((a,b)=>b.length-a.length))if(text.includes(o))return o;
  return null;
}

