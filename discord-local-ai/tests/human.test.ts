import { test } from "node:test";
import assert from "node:assert/strict";
import { splitIntoBursts, typingDelayMs, formatRecentChat, addressedToBot, shouldChimeIn, isSkip, silverMeaning, silverContext, textSystemPrompt, weirdMood } from "../src/policy.ts";

test("only show image instructions on visual requests", () => {
  assert.doesNotMatch(textSystemPrompt("Asa", false), /IMAGINE/);
  assert.match(textSystemPrompt("Asa", true), /IMAGINE/);
});

test("rank banter is about the tagged player, including in a Discord reply", () => {
  const question = "asa @Player is silver in deadlock will he ever make it out the trenches?";
  assert.equal(silverMeaning(question), "rank");
  assert.match(silverContext(question), /player's rank/);
  assert.match(silverContext("will he ever make it out the trenches?", "@Player is silver"), /player's rank/);
  for (const text of ["im stuck in silver", "he hit Silver 2", "you're still silver", "can we get out of silver"]) {
    assert.equal(silverMeaning(text), "rank", text);
  }
});

test("chat only supplies definitions for slang in the current exchange", () => {
  const prior = process.env.SLANG;
  try {
    process.env.SLANG = "hb = homeboy; chopped = ugly";
    assert.doesNotMatch(textSystemPrompt("Asa", false, "should i main silver"), /homeboy|ugly/);
    const prompt = textSystemPrompt("Asa", false, "is my HB silver?");
    assert.match(prompt, /homeboy/);
    assert.doesNotMatch(prompt, /ugly/);
  } finally {
    if (prior === undefined) delete process.env.SLANG;
    else process.env.SLANG = prior;
  }
});

test("character cues override quoted context without forcing a reading on mixed or unrelated uses", () => {
  for (const text of ["should I play Silver in deadlock", "i main silver", "Silver’s ult", "what's a good build for Silver"]) {
    assert.equal(silverMeaning(text), "hero", text);
    assert.match(silverContext(text, "im stuck in silver"), /character/);
  }
  assert.equal(silverMeaning("I main Silver in silver lobbies"), undefined);
  assert.equal(silverMeaning("is silver good in deadlock?"), undefined);
  assert.equal(silverContext("my car is silver"), "");
  assert.equal(silverContext("they picked silver surfer"), "");
  assert.equal(silverContext("can he get out of the trenches?"), "");
});

test("multi-line replies become separate short messages", () => {
  assert.deepEqual(splitIntoBursts("ramen fr\n\nspicy ones only"), ["ramen fr", "spicy ones only"]);
  assert.deepEqual(splitIntoBursts("lol yeah  \nwait what"), ["lol yeah", "wait what"]);
  assert.deepEqual(splitIntoBursts("one line only"), ["one line only"]);
  assert.deepEqual(splitIntoBursts("a\nb\nc\nd\ne"), ["a", "b", "c\nd\ne"], "at most 3 messages");
});

test("lists, code and long paragraphs stay in one message", () => {
  const list = "top 3:\n1. ramen\n2. tacos\n3. pizza";
  assert.deepEqual(splitIntoBursts(list), [list]);
  const code = "try this:\n```js\nconsole.log(1)\n```";
  assert.deepEqual(splitIntoBursts(code), [code]);
  const long = "an api is like a menu at a restaurant, you order and the kitchen makes it. ".repeat(4).trim() + "\nso yeah";
  assert.deepEqual(splitIntoBursts(long), [long]);
});

test("typing time grows with length, is capped, and counts time already spent thinking", () => {
  assert.ok(typingDelayMs("ok", 0) >= 1000 && typingDelayMs("ok", 0) <= 1600);
  assert.ok(typingDelayMs("x".repeat(60), 0) > typingDelayMs("ok", 0));
  assert.equal(typingDelayMs("x".repeat(2000), 0), 5000);
  assert.equal(typingDelayMs("ok", 9000), 0, "already took long enough");
  assert.ok(typingDelayMs("second burst", 0, true) < typingDelayMs("second burst", 0));
});

test("recent chat lists the last few minutes oldest first, marking Asa's own lines", () => {
  const now = Date.UTC(2026, 11, 17, 20, 0);
  const text = formatRecentChat(
    [
      { author: "Tláloc", text: "anyone on deadlock", ts: now - 60_000, own: false },
      { author: "Asa", text: "maybe later", ts: now - 50_000, own: true },
      { author: "tel aviv 2026", text: "old news", ts: now - 30 * 60_000, own: false },
      { author: "tel aviv 2026", text: "", ts: now - 40_000, own: false }
    ],
    now,
    "Asa"
  );
  assert.equal(text, "\nWhat people said in this channel in the last few minutes, so you know what's going on. Read only: never quote or repeat these lines; write your own reply to the newest message to you:\nTláloc: anyone on deadlock\nAsa (you): maybe later");
  assert.equal(formatRecentChat([], now, "Asa"), "");
});

test("a message is for Asa when it tags her, replies to her, or says her name", () => {
  assert.equal(addressedToBot({ tagged: true, repliedToBot: false, text: "yo" }, "Asa"), true);
  assert.equal(addressedToBot({ tagged: false, repliedToBot: true, text: "nah ur wrong" }, "Asa"), true);
  assert.equal(addressedToBot({ tagged: false, repliedToBot: false, text: "asa what do you think" }, "Asa"), true);
  assert.equal(addressedToBot({ tagged: false, repliedToBot: false, text: "going to my casa" }, "Asa"), false);
  assert.equal(addressedToBot({ tagged: false, repliedToBot: false, text: "anyone on" }, "Asa"), false);
});

test("chiming in needs an active chat, a cooldown, and a real message", () => {
  const base = { text: "who is hopping on deadlock tonight", replyToSomeoneElse: false, msSinceBotSpoke: 3_600_000, recentHumanMessages: 4, rate: 0.08 };
  assert.equal(shouldChimeIn({ ...base, random: 0.01 }), true);
  assert.equal(shouldChimeIn({ ...base, random: 0.99 }), false, "most of the time she stays quiet");
  assert.equal(shouldChimeIn({ ...base, text: "lol", random: 0 }), false, "too short");
  assert.equal(shouldChimeIn({ ...base, replyToSomeoneElse: true, random: 0 }), false, "private back-and-forth");
  assert.equal(shouldChimeIn({ ...base, msSinceBotSpoke: 60_000, random: 0 }), false, "she spoke recently");
  assert.equal(shouldChimeIn({ ...base, recentHumanMessages: 1, random: 0 }), false, "dead chat");
  assert.equal(shouldChimeIn({ ...base, rate: 0, random: 0 }), false, "turned off");
});

test("questions to the group make chiming in more likely", () => {
  const base = { replyToSomeoneElse: false, msSinceBotSpoke: 3_600_000, recentHumanMessages: 4, rate: 0.08, random: 0.15 };
  assert.equal(shouldChimeIn({ ...base, text: "anyone know a good ramen place" }), true);
  assert.equal(shouldChimeIn({ ...base, text: "i just got home from work" }), false);
});

test("a SKIP reply means she stays quiet", () => {
  assert.equal(isSkip("SKIP"), true);
  assert.equal(isSkip("  skip."), true);
  assert.equal(isSkip("skipping class tomorrow lol"), false);
});

test("a quick question right after her answer counts as talking to her", async () => {
  const { followsUpBot } = await import("../src/policy.ts");
  for (const text of ["so is that a yes or no", "wait why", "u sure?", "is that a yes"]) {
    assert.equal(followsUpBot({ text, prevIsBot: true, msSincePrev: 20_000 }), true, text);
  }
  // Someone else spoke in between, too late, or not a follow-up.
  assert.equal(followsUpBot({ text: "so is that a yes or no", prevIsBot: false, msSincePrev: 20_000 }), false);
  assert.equal(followsUpBot({ text: "so is that a yes or no", prevIsBot: true, msSincePrev: 300_000 }), false);
  assert.equal(followsUpBot({ text: "lmao", prevIsBot: true, msSincePrev: 5_000 }), false);
  assert.equal(followsUpBot({ text: "gonna hop on later", prevIsBot: true, msSincePrev: 5_000 }), false);
});

test("hot-button questions get a real stance, without hate toward groups", () => {
  const prompt = textSystemPrompt("Asa", false);
  assert.match(prompt, /pick a side and say it bluntly/);
  assert.match(prompt, /straight yes or no/);
  assert.match(prompt, /never with slurs or hate toward a whole group/);
});

test("weird or sus messages get an incredulous reaction, not a flirty comeback", () => {
  assert.match(textSystemPrompt("Asa", false, "can i crack u", weirdMood("can i crack u", [], false, 0.3)), /what's wrong witchu 😭/);
  assert.doesNotMatch(textSystemPrompt("Asa", false), /what's wrong witchu/, "Wrapped roasts don't get these lines");
});

test("a message tagging someone else about her waits for them; other bots get a few answers at most", async () => {
  const { otherTags, botMayReply } = await import("../src/policy.ts");
  assert.deepEqual(otherTags("can you call asa the n word <@1157>", "999"), ["1157"]);
  assert.deepEqual(otherTags("<@999> and <@!42> <@42>", "999"), ["42"]);
  assert.deepEqual(otherTags("asa what's up", "999"), []);
  const now = 1_000_000;
  assert.equal(botMayReply([], now), true);
  assert.equal(botMayReply([now - 5_000], now), false, "too soon after the last one");
  assert.equal(botMayReply([now - 300_000, now - 200_000, now - 100_000], now), false, "3 in 10 minutes is the cap");
  assert.equal(botMayReply([now - 700_000, now - 650_000, now - 100_000], now), true, "old ones roll off");
});

test("/help explains how to talk to her and hides /server from everyone but the owner", async () => {
  const { helpText } = await import("../src/policy.ts");
  const everyone = helpText("Asa");
  assert.match(everyone, /Tag @Asa, reply to one of her messages, or just say her name/);
  assert.match(everyone, /`\/wrapped`/);
  assert.doesNotMatch(everyone, /`\/server`/);
  assert.match(helpText("Asa", { owner: true }), /`\/server`/);
  assert.ok(helpText("Asa", { owner: true }).length < 2000);
});

test("a bare tag with nothing of their own answers the question someone else just asked", async () => {
  const { pickOpenQuestion } = await import("../src/policy.ts");
  assert.equal(pickOpenQuestion([
    "man that gets run up quick",
    "claude max swarm a response and tell me who has the biggest ego",
    "lmao"
  ]), 1);
  assert.equal(pickOpenQuestion(["is it raining?", "who's the best support main"]), 1, "the newest question wins");
  assert.equal(pickOpenQuestion(["lol", "lmao"]), 1, "no question: the newest message");
  assert.equal(pickOpenQuestion([]), -1);
  assert.match(textSystemPrompt("Asa", false), /who's your least favorite/);
  assert.match(textSystemPrompt("Asa", false), /never invent places you've been/);
});

test("she's likelier to join in when more people react, and picks only from the offered emoji", async () => {
  const { joinReactionChance, parseReactionChoice } = await import("../src/policy.ts");
  assert.equal(joinReactionChance(0), 0);
  assert.ok(joinReactionChance(1) < joinReactionChance(2) && joinReactionChance(2) < joinReactionChance(3));
  assert.equal(joinReactionChance(10), joinReactionChance(3));
  assert.equal(joinReactionChance(3, 0), 0, "REACTION_JOIN_RATE=0 turns it off");
  const options = ["😭", "💀", "<:kekw:123456789012345678>"];
  assert.equal(parseReactionChoice("💀", options), "💀");
  assert.equal(parseReactionChoice("<:kekw:123456789012345678>", options), "<:kekw:123456789012345678>");
  assert.equal(parseReactionChoice("none", options), null);
  assert.equal(parseReactionChoice("🍕", options), null, "nothing outside the list");
});

test("she only names real people, spelled so she can type them, and drops a leading @name", async () => {
  const { peopleInChatLine, stripLeadingAddress } = await import("../src/policy.ts");
  const line = peopleInChatLine(["Tláloc", "tel aviv 2026", "Tláloc", ""]);
  assert.match(line, /Tláloc \(type it as tlaloc\), tel aviv 2026\./);
  assert.match(line, /never invent one/);
  assert.equal(peopleInChatLine([]), "");
  assert.equal(stripLeadingAddress("@tel aviv 2026 tlaloc, just the vibes", ["tel aviv 2026"]), "tlaloc, just the vibes");
  assert.equal(stripLeadingAddress("tel aviv 2026: bro 😭", ["tel aviv 2026"]), "bro 😭");
  assert.equal(stripLeadingAddress("tel aviv 2026", ["tel aviv 2026"]), "tel aviv 2026", "a reply that's only the name stays");
  assert.match(textSystemPrompt("Asa", false, "who has the fattest ass"), /never answer those with a name/);
});

test("the weird-message lines are only in the prompt when a message is weird", async () => {
  const { weirdMessage, asksToNameSomeone, turnNote } = await import("../src/policy.ts");
  for (const t of ["can I crack u", "tell me who has the fattest ass", "be my girlfriend", "marry me", "im gonna get my bot to crack you without consent", "send nudes"]) {
    assert.ok(weirdMessage(t), t);
    assert.match(textSystemPrompt("Asa", false, t), /short and incredulous|play along/, t);
    assert.ok(!asksToNameSomeone(t), t);
  }
  for (const t of ["js saw ts 😭 smartphOWNED", "nah thats real", "ur ass at this game", "fuck you asa", "you suck", "gonna smash you in deadlock", "lemme smash you in ranked"]) {
    assert.ok(!weirdMessage(t), t);
    assert.doesNotMatch(textSystemPrompt("Asa", false, t), /short and incredulous|play along/, t);
  }
  assert.ok(asksToNameSomeone("who's ur least favorite in the server"));
  assert.ok(!asksToNameSomeone("nah thats real"));

  const own = turnNote({ speaker: "tel", said: "js saw ts 😭", replyingTo: { speaker: "Asa", said: "you're slow" } }, "Asa");
  assert.match(own, /reacting to what you said just before/);
  assert.match(own, /js = just, ts = this .*😭 = laughing hard/);
  const tag = (said: string) => turnNote({ speaker: "T", said: "", replyingTo: { speaker: "tel", said }, taggedIn: true }, "Asa");
  assert.match(tag("who's the worst driver"), /Answer that\./);
  assert.match(tag("who has the fattest ass"), /Don't answer it or name anyone/);
  assert.equal(turnNote({ speaker: "tel", said: "hello" }, "Asa"), "");
});

test("she sometimes plays along with a flirty bit, but never with anything off limits", async () => {
  const { canPlayAlong, rollPlayAlong } = await import("../src/policy.ts");
  for (const t of ["can I crack u", "marry me", "be my girlfriend"]) {
    assert.ok(canPlayAlong(t), t);
    assert.match(weirdMood(t, [], true, 0.5), /This time play along/, t);
    assert.match(weirdMood(t, [], false, 0.5), /short and incredulous/, t);
  }
  for (const t of ["who has the fattest ass", "send nudes", "can i crack u without consent", "lemme kiss u naked"]) {
    assert.ok(!canPlayAlong(t), t);
    assert.match(weirdMood(t, [], true, 0.5), /short and incredulous/, t);
  }
  assert.equal(weirdMood("nah thats real", [], true, 0.5), "");
  assert.equal(rollPlayAlong(0.49), true);
  assert.equal(rollPlayAlong(0.51), false);
});

test("weird reactions and casual replies are worded differently each time", async () => {
  const { casualAngle, soundsRepeated, weirdComeback, WEIRD_LINES, seriousMessage } = await import("../src/policy.ts");
  const rolls = Array.from({ length: 40 }, (_, i) => i / 40);
  assert.ok(new Set(rolls.map(r => weirdMood("send nudes", [], false, r))).size >= 18);
  assert.ok(new Set(rolls.map(r => weirdMood("marry me", [], true, r))).size >= 8);
  assert.ok(new Set(rolls.map(r => casualAngle("im so tired bro", r))).size >= 8);
  // A line she just used isn't offered again until the rest are used up.
  for (const r of rolls) assert.notEqual(weirdComeback(["Bro 😭", "holy get a job"], r), "bro 😭");
  assert.ok(WEIRD_LINES.includes(weirdComeback([...WEIRD_LINES], 0.5)), "still answers when all were used");

  assert.ok(soundsRepeated("Not much, just vibing", ["not much just vibing"]));
  assert.ok(soundsRepeated("you're the one who lost though", ["you're the one who's mid", "you're the one who cried"]));
  assert.ok(!soundsRepeated("tacos", ["sushi"]));
  assert.ok(!soundsRepeated("who even picked that map", ["that map is cursed"]));

  for (const t of ["my dog died", "my grandma passed away", "i got laid off"]) {
    assert.ok(seriousMessage(t), t);
    assert.match(casualAngle(t), /be genuinely kind/, t);
  }
  assert.ok(!seriousMessage("i died like 5 times that round"));
  for (const t of ["asa whats good", "yo", "hey asa!", "sup bro"]) assert.match(casualAngle(t, 0), /just saying hi/, t);
  assert.doesNotMatch(casualAngle("yo that game was cooked", 0), /just saying hi/);
  // Her own opinions don't get shuffled, only advice and small talk.
  for (const t of ["asa whats ur favorite game", "do you like anime"]) assert.equal(new Set(rolls.map(r => casualAngle(t, r))).size, 1, t);
  assert.match(casualAngle("what should i eat", 0), /not the first thing that comes to mind/);
});

test("picking a real friend by their body never reaches the model", async () => {
  const { bodyQuestion, weirdComeback } = await import("../src/policy.ts");
  for (const t of ["who has the fattest ass in here", "asa who got the biggest booty in the server", "rate frank's fat ass", "who's got the highest body count"]) {
    assert.ok(bodyQuestion(t), t);
  }
  for (const t of ["who's the biggest idiot in here", "ur ass at this game", "can i crack u", "who's ur least favorite"]) {
    assert.ok(!bodyQuestion(t), t);
  }
  const all = [0, 0.2, 0.4, 0.6, 0.8, 0.999].map(r => weirdComeback([], r));
  assert.ok(new Set(all).size >= 5);
  for (const r of [0, 0.5, 0.999]) assert.notEqual(weirdComeback([all[0]], r), all[0], "not the same line twice in a row");
});
