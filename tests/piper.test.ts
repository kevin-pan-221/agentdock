import assert from "node:assert/strict";
import { test } from "node:test";
import { pickVoice, type CatalogVoice } from "../src/voice/piper.js";
import { detectLanguage, macVoicesFor, scriptLanguage } from "../src/voice/speech.js";

const voice = (key: string, quality = "medium"): [string, CatalogVoice] => {
  const code = key.split("-")[0]!;
  return [key, { key, quality, language: { family: code.split("_")[0]!, code } }];
};
const catalog = Object.fromEntries([
  voice("en_GB-alan-medium"),
  voice("en_US-amy-medium"),
  voice("en_US-lessac-medium"),
  voice("en_US-ryan-high", "high"),
  voice("en_US-joe-low", "low"),
  voice("zh_CN-chaowen-medium"),
  voice("zh_CN-huayan-medium"),
  voice("zh_CN-huayan-x_low", "x_low"),
  voice("es_MX-claude-high", "high"),
  voice("es_ES-davefx-medium"),
  voice("no_NO-talesyntese-medium"),
]);

test("each language gets its own voice: the usual one first, then others for other speakers", () => {
  assert.equal(pickVoice(catalog, "en"), "en_US-lessac-medium");
  assert.deepEqual([1, 2, 3, 4].map((index) => pickVoice(catalog, "en", index)), ["en_US-amy-medium", "en_US-ryan-high", "en_GB-alan-medium", "en_US-lessac-medium"], "US first, medium before high, low never");
  assert.equal(pickVoice(catalog, "zh"), "zh_CN-huayan-medium", "the one that needs no extra packages");
  assert.equal(pickVoice(catalog, "en", 0, new Set(["en_US-lessac-medium"])), "en_US-amy-medium", "a voice that failed is skipped");
  assert.equal(pickVoice(catalog, "es"), "es_ES-davefx-medium");
  assert.equal(pickVoice(catalog, "nb"), "no_NO-talesyntese-medium", "macOS says nb for Norwegian; Piper says no");
  assert.equal(pickVoice(catalog, "tl"), undefined);
  assert.equal(pickVoice(catalog, "en-GB"), "en_GB-alan-medium", "an asked-for accent keeps to its region");
  assert.equal(pickVoice(catalog, "en-IN"), undefined, "and is left to the Mac's voices when Piper has none there");
});

test("a line's script gives its language away, unless it's mostly Latin", () => {
  assert.equal(scriptLanguage("测试通过了，分支已经推送。"), "zh");
  assert.equal(scriptLanguage("テストは通りました。"), "ja", "kana means Japanese, though it uses Han too");
  assert.equal(scriptLanguage("테스트 통과했어요"), "ko");
  assert.equal(scriptLanguage("Тесты прошли успешно."), "ru");
  assert.equal(scriptLanguage("The tests pass"), undefined);
  assert.equal(scriptLanguage("I fixed the 登录 page and pushed the branch to GitHub"), undefined, "one word doesn't make it Chinese");
});

test("languages written in Latin letters are told apart on macOS, without the speaker's name", { skip: process.platform !== "darwin" }, async () => {
  assert.equal(await detectLanguage("Codex: Los tests pasan y la rama está subida."), "es");
  assert.equal(await detectLanguage("Claude Code: Die Tests laufen jetzt alle durch."), "de");
  assert.equal(await detectLanguage("Codex: the tests pass and the branch is pushed."), "en");
  assert.equal(await detectLanguage("Codex: 测试通过了"), "zh");
});

test("without Piper, the Mac speaks a line in its language's own voice", () => {
  const listed = [
    "Samantha            en_US    # Hello! My name is Samantha.",
    "Daniel              en_GB    # Hello! My name is Daniel.",
    "Bells               en_US    # Hello! My name is Bells.",
    "Flo (Japanese (Japan)) ja_JP    # こんにちは",
    "Grandma (Japanese (Japan)) ja_JP    # こんにちは",
    "Kyoko               ja_JP    # こんにちは! 私の名前はKyokoです。",
  ].join("\n");
  assert.deepEqual(macVoicesFor(listed, "en"), ["Samantha", "Daniel"], "no novelty voices");
  assert.deepEqual(macVoicesFor(listed, "ja"), ["Kyoko", "Flo (Japanese (Japan))", "Grandma (Japanese (Japan))"]);
  assert.deepEqual(macVoicesFor(listed, "tl"), []);
  assert.deepEqual(macVoicesFor(listed, "en-GB"), ["Daniel"], "a region keeps to its voices");
  assert.deepEqual(macVoicesFor(listed, "en-AU"), ["Samantha", "Daniel"], "or the language's, when the Mac has none there");
});
