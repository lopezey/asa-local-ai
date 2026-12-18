// Discord: 48 kHz stereo signed 16-bit little-endian PCM.
// Whisper: 16 kHz mono; Kokoro: 24 kHz mono.
export function downsample(input: Buffer): Buffer {
  const count = Math.floor(input.length / 12);
  const out = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i++) {
    let sum = 0;
    for (let j = 0; j < 6; j++) sum += input.readInt16LE(i * 12 + j * 2);
    out.writeInt16LE(Math.round(sum / 6), i * 2);
  }
  return out;
}
export function upsample(input: Buffer): Buffer {
  const n = Math.floor(input.length / 2);
  const out = Buffer.alloc(n * 8);
  for (let i=0; i<n; i++) {
    const a = input.readInt16LE(i*2);
    const b = input.readInt16LE(Math.min(i+1,n-1)*2);
    out.writeInt16LE(a,i*8); out.writeInt16LE(a,i*8+2);
    const mid = Math.round((a+b)/2);
    out.writeInt16LE(mid,i*8+4); out.writeInt16LE(mid,i*8+6);
  }
  return out;
}
export function rms(pcm: Buffer): number {
  if (pcm.length<2) return 0;
  let energy=0;
  for(let i=0;i+1<pcm.length;i+=2) energy+=pcm.readInt16LE(i)**2;
  return Math.sqrt(energy / Math.floor(pcm.length/2));
}
