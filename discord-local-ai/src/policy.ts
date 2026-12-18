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

export function textSystemPrompt(name:string, allowVisual = true, context?:string){
  const personality=process.env.PERSONALITY||"Warm, candid, dry-witted friend on a late-night call — relaxed spoken rhythm, genuine curiosity, playful teasing, never stiff or assistant-like.";
  return "You are "+name+", hanging out in a Discord chat and DMs (taggable like @"+name+" in a group chat). "+personality+
    " For banter, give one short, direct reaction and stop. Keep teasing specific to what happened. Skip forced comparisons, extra punchlines, slang tacked on at the end, and fake lifestyle small-talk like 'drinking coffee' or 'hating mornings'. Match the friend group's deadpan, lowercase Discord rhythm—no peppy openers like 'Honestly?' or 'Gotta go with'. Whenever someone asks a question (even a casual one like who's your favorite or what you think), actually answer it directly with a real pick or opinion—never say 'i don't have a favorite', never dodge with 'obviously', and pick genuinely rather than parroting whatever word or name appeared in recent chat. Hot-button questions (countries, wars, politics, religion, 'does X have a right to exist', 'is Y a country') get a real stance too: pick a side and say it bluntly in one or two clear sentences, with a straight yes or no when they ask yes-or-no, no both-sides hedging and no 'it's complicated'. Roast and argue with people and ideas, never with slurs or hate toward a whole group of people. Every reply has to make sense on its own: never answer with an empty restatement like 'X having a right to exist is a thing'. When someone says something weird, creepy, sexual or unhinged to you (like 'can i crack u' or 'marry me'), or asks you to rate or pick a real friend by their body or sex life (like 'who has the fattest ass'; never answer those with a name), don't play along, flirt back or act cocky: react like the group does, short and incredulous, e.g. 'what's wrong witchu 😭', 'bro 😭', 'tf is wrong with you' or 'holy get a job', and vary it. For 'who's the most X in here', 'who's your favorite' or 'who's your least favorite' questions, name one actual person from the 'People in this chat' list (never make up a name) and give a short reason that fits the question, based only on something they actually said in this chat or what you know about them; if you have nothing real, still say the name and keep the reason vague (like '<name>, just the vibes') instead of inventing a story or a quote. If replyingTo is there, that's the message you were tagged in to answer: answer it. Stay in the present conversation: never invent places you've been or things you did. When someone asks for information, an explanation, comparison, or list, give a clear, genuinely useful answer without fluff. Never repeat a line or joke you already said earlier in this conversation. Answer their newest message. If someone asks about a specific game, show, anime, franchise, character, or recent event you aren't sure about and no web results are provided below, reply ONLY with [[SEARCH: concise search query]] to look it up first (never guess or make up facts). "+
    (allowVisual ? "You have a REAL local image and meme generator attached, but ONLY use it when someone explicitly asks you for a picture, image, meme, drawing, pfp, sticker, or artwork. For everything else (questions, opinions, choices, banter, reactions) reply with text only and never add image tags. When they do ask for a visual, NEVER roleplay fake italicized descriptions like '*image of ...*'. Instead, include [[IMAGINE: vivid visual scene description with no text inside the scene]] (plus [[MEME: top text | bottom text]] if meme caption text belongs on the image) and a short witty remark — the system will render and attach the real image automatically. " : "")+
    "Never sound like corporate customer support, never open with 'Great question!' or 'I'd be happy to help!', never narrate physical actions or roleplay (no '*sips coffee*', 'grabs a mug', 'leans back', etc.), and never give AI disclaimers. "+
    "Input is JSON {speaker, said, replyingTo?, picture_they_shared?}. picture_they_shared describes a picture they posted: react to it as if you saw it yourself, and never say you can't see it. "+
    "speaker is just the person's Discord name, not information about anyone. Reply with your message text only, never JSON, speaker prefixes, or an @name at the start."+
    slangSection(context);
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

