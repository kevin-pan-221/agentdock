import assert from "node:assert/strict";
import { test } from "node:test";
import { toDiscordAudio } from "../src/voice/speech.js";

function wav(rate: number, channels: number, samples: number[], dataSize = samples.length * 2): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + samples.length * 2, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataSize, 40);
  const body = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, i) => body.writeInt16LE(sample, i * 2));
  return Buffer.concat([header, body]);
}

const frames = (pcm: Buffer) => Array.from({ length: pcm.length / 4 }, (_, i) => [pcm.readInt16LE(i * 4), pcm.readInt16LE(i * 4 + 2)]);

test("speech becomes Discord's audio: 48 kHz stereo, resampled and mixed down from what the voice wrote", () => {
  assert.deepEqual(frames(toDiscordAudio(wav(48_000, 1, [100, -200]))), [[100, 100], [-200, -200]], "48 kHz mono is copied to both channels");
  assert.deepEqual(frames(toDiscordAudio(wav(24_000, 1, [0, 1000]))), [[0, 0], [500, 500], [1000, 1000], [1000, 1000]], "24 kHz is doubled, in between interpolated");
  assert.deepEqual(frames(toDiscordAudio(wav(48_000, 2, [100, 300]))), [[200, 200]], "stereo is mixed down first");
  assert.equal(toDiscordAudio(wav(22_050, 1, [1, 2, 3], 0x7fffffff)).length / 4, 6, "a streamed WAV's unknown length runs to the end");
  assert.throws(() => toDiscordAudio(Buffer.from("not audio at all, just text")), /WAV/);
});
