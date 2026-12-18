import { test } from "node:test";
import assert from "node:assert/strict";
import { parseImagineIntent, asksForVisual, conversationContext } from "../src/comfy.ts";

test("follow-up picture requests without a picture word are recognized", () => {
  for (const s of [
    "can you generate how that would look like?",
    "show me what he would look like with a beard",
    "generate that",
    "can u render it",
    "make how that looks"
  ]) {
    const intent = parseImagineIntent(s, false);
    assert.ok(intent, s);
    assert.equal(intent.mode, "generate", s);
    assert.equal(asksForVisual(s), true, s);
  }
});

test("ordinary questions about looks are not picture requests", () => {
  for (const s of ["what would that look like", "show me how to look good", "how do i make my room look nice", "make that make sense"]) {
    assert.equal(parseImagineIntent(s, false), null, s);
    assert.equal(asksForVisual(s), false, s);
  }
});

test("conversation context lists who said what, with picture descriptions", () => {
  const ctx = conversationContext(
    [
      { role: "user", content: JSON.stringify({ speaker: "tel aviv 2026", said: "is my hb chopped", picture_they_shared: "a man with glasses under a blanket" }) },
      { role: "assistant", content: "he lookin like dr house with a blanket" },
      { role: "user", content: JSON.stringify({ speaker: "tel aviv 2026", said: "how would he look as a pirate?" }) },
      { role: "assistant", content: "eyepatch and a parrot, still chopped" }
    ],
    "Asa"
  );
  assert.equal(
    ctx,
    [
      "tel aviv 2026: is my hb chopped [picture: a man with glasses under a blanket]",
      "Asa: he lookin like dr house with a blanket",
      "tel aviv 2026: how would he look as a pirate?",
      "Asa: eyepatch and a parrot, still chopped"
    ].join("\n")
  );
  assert.equal(conversationContext([], "Asa"), "");
});

test("a bare 'generate an image' is a request that takes its subject from the conversation", () => {
  for (const s of ["GENERATE AN IMAGE!", "generate an image", "make a pic", "can you make a picture?"]) {
    for (const hasSource of [false, true]) {
      const intent = parseImagineIntent(s, hasSource);
      assert.ok(intent, s);
      assert.equal(intent.mode, "generate", `${s} (source image: ${hasSource})`);
    }
  }
  assert.equal(parseImagineIntent("generate an image of a cat", false)?.prompt, "a cat");
});

test("a picture request in its own sentence after the subject is recognized", () => {
  const s = "who is the most chopped and broke person in here. Generate an image";
  const intent = parseImagineIntent(s, false);
  assert.ok(intent);
  assert.equal(intent.mode, "generate");
  // A bare "generate an image" draws what the whole message is about.
  assert.equal(intent.prompt, s);
  assert.equal(parseImagineIntent("lmao that's crazy. draw me a frog in a hoodie", false)?.prompt, "a frog in a hoodie");
  assert.equal(parseImagineIntent("who is the most broke person in here. be honest", false), null);
  assert.equal(parseImagineIntent("what does this meme mean. explain it", true), null);
});

test("sexual picture requests are refused, ordinary ones are not", async () => {
  const { sexualImageRequest, generateComfyImage, ImageRefusedError } = await import("../src/comfy.ts");
  for (const s of [
    "asa generate an image of twilight sparkle oiled up",
    "can you generate a picture of asuka and rei oiled up",
    "draw her naked",
    "make a nsfw pic",
    "generate her in a bikini",
    "draw a sexy maid"
  ]) assert.equal(sexualImageRequest(s), true, s);
  for (const s of [
    "draw a cat on a couch in a glass house",
    "make a meme saying frank is fat",
    "yo make me a pfp of a frog in a hoodie",
    "generate a bass guitar with a big button",
    "draw a brawl in class"
  ]) assert.equal(sexualImageRequest(s), false, s);
  await assert.rejects(generateComfyImage({ prompt: "a woman, oiled, glistening skin" }), ImageRefusedError);
});
