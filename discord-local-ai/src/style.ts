import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

function tokens(text: string) {
  return text.toLowerCase().replace(/’/g, "'").match(/[\p{L}\p{N}']+|[^\s]/gu) ?? [];
}

function shape(text: string) {
  const n = text.trim().split(/\s+/).length;
  return [Math.log2(n + 1), +/^[^a-zA-Z]*[A-Z]/.test(text), +/\.$/.test(text), +/\?$/.test(text),
    +/!/.test(text), +/,/.test(text), +/['’]/.test(text), +/\p{Extended_Pictographic}/u.test(text),
    +/\n/.test(text), +/\b[A-Z]{2,}\b/.test(text), +/[.?!]\s+\S/.test(text), +/(.)\1\1/u.test(text)];
}

function increment(table: Map<string, number>, key: string) {
  table.set(key, (table.get(key) ?? 0) + 1);
}

// A smoothed word bigram model, trained only on eligible human messages.
// Condition word choice on its predecessor, including starts and ends of lines.
export class GroupStyle {
  private words = new Map<string, number>();
  private pairs = new Map<string, number>();
  private total = 0;
  private lengths: number[] = [];
  private means = shape("").map(() => 0);
  cutoff = -Infinity;
  get count() { return this.lengths.length }
  get ready() { return this.count >= 200 }
  get median() { return this.lengths[Math.floor(this.count / 2)] ?? 0 }

  constructor(lines: string[]) {
    // Calibrate the retry threshold on unseen chat before incorporating it.
    const split = Math.floor(lines.length * .85);
    for (const line of lines.slice(0, split)) this.observe(line);
    if (lines.length >= 200) {
      const validation = lines.slice(split).map(line => this.score(line)).sort((a,b) => a-b);
      this.cutoff = validation[Math.floor(validation.length * .15)];
    }
    for (const line of lines.slice(split)) this.observe(line);
    this.lengths.sort((a,b) => a-b);
  }

  private observe(text: string) {
    const n = this.lengths.push(text.split(/\s+/).length);
    shape(text).forEach((x,i) => { this.means[i] += (x-this.means[i])/n });
    let prev = "^start";
    for (const word of [...tokens(text), "^end"]) {
      increment(this.words, word);
      increment(this.pairs, prev+" "+word);
      prev = word;
      this.total++;
    }
  }

  score(text: string) {
    if (!text.trim() || !this.count) return -Infinity;
    const seq = [...tokens(text), "^end"];
    let prev = "^start", logp = 0;
    for (const word of seq) {
      const base = ((this.words.get(word) ?? 0) + .5) / (this.total + .5*(this.words.size+1));
      const context = prev === "^start" ? this.count : this.words.get(prev) ?? 0;
      logp += Math.log(((this.pairs.get(prev+" "+word) ?? 0) + 8*base)/(context+8));
      prev = word;
    }
    const [length, ...features] = shape(text);
    const form = features.reduce((sum,x,i) => {
      const p = this.means[i+1];
      return sum + Math.log(.01 + .98*(x ? p : 1-p));
    }, 0);
    return logp / seq.length + .42*form - .55*Math.abs(length-this.means[0]);
  }

  prompt() {
    if (!this.ready) return "";
    const hints = ["Casual replies here are about "+this.median+" words."];
    if (this.means[1] < .42) hints.push("Usually start lowercase.");
    if (this.means[2] < .15) hints.push("Usually leave off the final period.");
    if (this.means[10] < .15) hints.push("One thought is usually enough.");
    return "\n"+hints.join(" ");
  }
}

// Sparse vectors preserve style signals without saving the chat or generated drafts.
type Vector = Record<string,number>;
type Round = { at: number; good: Vector[]; other: Vector[] };
function features(text: string, prompt: string): Vector {
  const v: Vector = {};
  const values = shape(text);
  values[0] -= 3;
  values.forEach((x,i) => { if (x) v["s"+i] = x });
  const words = tokens(text);
  const given = new Set(tokens(prompt));
  const weight = 1/Math.sqrt(words.length || 1);
  let prev = "^";
  for (const word of [...words, "$"]) {
    // Hash both word and phrase features. Downweight topic words supplied in the question.
    for (const item of [word, prev+" "+word]) {
      let h = 2166136261;
      for (const ch of item) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
      v["w"+(h>>>0)] = given.has(word) ? .2*weight : weight;
    }
    prev = word;
  }
  if (prompt.includes("?")) for (const [k,x] of Object.entries(v)) if (k.startsWith("s")) v["q"+k]=x*.6;
  return v;
}

function dot(weights:Vector, v:Vector) {
  let total=0;
  for (const [key,x] of Object.entries(v)) total+=(weights[key]??0)*x;
  return total;
}

// Pairwise logistic regression. Each round carries the same weight regardless of
// how many alternatives were selected. Replay on undo and when the file changes.
export class Preferences {
  private rounds: Round[] = [];
  private weights: Vector = {};
  private stamp = "";
  private file: string;
  constructor(file = fileURLToPath(new URL("../data/preferences.json", import.meta.url))) {
    this.file = file;
    try { this.refresh() } catch { console.warn("Unreadable preference history. Check data/preferences.json.") }
  }
  get count() { return this.rounds.length }
  private version() {
    if (!existsSync(this.file)) return "";
    const s = statSync(this.file,{bigint:true});
    return String(s.mtimeNs)+"-"+s.size;
  }
  refresh() {
    const stamp = this.version();
    if (stamp===this.stamp) return;
    const data = stamp ? JSON.parse(readFileSync(this.file,"utf8")) : [];
    if (!Array.isArray(data) || !data.every(r=>Array.isArray(r?.good) && Array.isArray(r?.other) &&
      [...r.good,...r.other].every(v=>v && typeof v==="object" && Object.values(v).every(Number.isFinite)))) {
      throw Error("Invalid preference history. Check data/preferences.json.");
    }
    this.rounds=data;
    this.fit();
    this.stamp=stamp;
  }
  private fit() {
    this.weights={};
    for (let epoch=0;epoch<5;epoch++) for (const round of this.rounds) {
      for (const a of round.good) for (const b of round.other) {
        const error = 1/(1+Math.exp(dot(this.weights,a)-dot(this.weights,b)));
        const step = .38*error/(round.good.length*round.other.length);
        for (const [k,x] of Object.entries(a)) this.weights[k]=(this.weights[k]??0)+step*x;
        for (const [k,x] of Object.entries(b)) this.weights[k]=(this.weights[k]??0)-step*x;
      }
    }
  }
  private save(next: Round[]) {
    if (this.version()!==this.stamp) throw Error("Training changed in another window. Reload and try again.");
    mkdirSync(dirname(this.file),{recursive:true});
    const tmp=this.file+"."+process.pid+".tmp";
    writeFileSync(tmp,JSON.stringify(next));
    renameSync(tmp,this.file);
    this.refresh();
  }
  learn(prompt:string, liked:string[], others:string[]) {
    const unique = (lines:string[]) => [...new Set(lines.map(x=>x.trim()).filter(Boolean))];
    const yes=unique(liked), no=unique(others).filter(x=>!yes.includes(x));
    if (!yes.length || !no.length) throw Error("Choose a favorite and leave at least one alternative unselected.");
    this.save([...this.rounds,{at:Date.now(), good:yes.map(t=>features(t,prompt)),other:no.map(t=>features(t,prompt))}]);
  }
  undo() { if(this.count) this.save(this.rounds.slice(0,-1)) }
  prompt() {
    if (this.count<3) return "";
    // The signs come from the user's comparisons, including if they prefer longer replies.
    const guidance:string[]=[];
    const hint=(key:string,yes:string,no:string)=>{
      const weight=this.weights[key]??0;
      if(Math.abs(weight)>.55)guidance.push(weight>0?yes:no);
    };
    hint("s0","Allow a little more detail.","Keep it brief.");
    hint("s1","Start with a capital.","Start lowercase.");
    hint("s2","Finish statements with a period.","Leave off the final period.");
    hint("s7","An emoji can fit.","Skip the emoji.");
    hint("s10","A second sentence is fine.","Stick to one sentence.");
    return guidance.length?"\nFor casual texting, the user's preferred replies tend to follow these habits. "+guidance.join(" "):"";
  }
  score(prompt:string, reply:string) { return dot(this.weights,features(reply,prompt)) }
}

export function styleScore(model:GroupStyle, prefs:Preferences, said:string, answer:string) {
  // Bound the influence of word familiarity so uncommon topics can still win.
  const group = model.ready ? Math.tanh((model.score(answer)-model.cutoff)/2) : 0;
  return group + prefs.score(said,answer);
}

export function casualTurn(said:string, reply:string) {
  return !!reply.trim() && reply.length<=260 && said.length<=320 &&
    !/https?:|<@|```|^\s*(?:[-*]|\d+[.)])\s|\bSKIP\b/im.test(reply) &&
    !/\b(?:explain|describe|list|compare|summary|summarize|translate|verbatim|repeat|quote|exactly|rewrite|write|calculate|steps|guide|tutorial|recipe|instructions|code|sources|research|define)\b/i.test(said) &&
    !/^(?:how (?:do|can|to|does)|what (?:does|is|are)|who (?:is|was)|why (?:is|does))\b/i.test(said.trim());
}
