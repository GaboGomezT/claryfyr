/** 16-bit mono WAV, with the silence around the speech cut to a short breath. */
export function toWav(samples, rate) {
  const quiet = 0.004;
  let start = 0;
  let end = samples.length;
  while (start < end && Math.abs(samples[start]) < quiet) start++;
  while (end > start && Math.abs(samples[end - 1]) < quiet) end--;
  const speech = samples.subarray(Math.max(0, start - rate * 0.03), Math.min(samples.length, end + rate * 0.08));
  const buffer = Buffer.alloc(44 + speech.length * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + speech.length * 2, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(speech.length * 2, 40);
  for (let i = 0; i < speech.length; i++) buffer.writeInt16LE(Math.round(Math.max(-1, Math.min(1, speech[i])) * 32767), 44 + i * 2);
  return buffer;
}
