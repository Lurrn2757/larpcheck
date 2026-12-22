/** Every sound is made here in code, so there are no audio files to load. */
let audio: AudioContext | null = null, out: GainNode | null = null, muted = false;

/** Browsers only allow sound after a click, so call this from one. */
export function wake() {
  try {
    if (!audio) { audio = new AudioContext(); out = audio.createGain(); out.gain.value = muted ? 0 : 0.5; out.connect(audio.destination); }
    void audio.resume();
  } catch { /* No sound, then. */ }
}
export function mute(value: boolean) { muted = value; if (out) out.gain.value = value ? 0 : 0.5; }

function tone(from: number, to: number, at: number, length: number, volume: number, type: OscillatorType = "sine") {
  if (!audio || !out) return;
  const start = audio.currentTime + at, osc = audio.createOscillator(), gain = audio.createGain();
  osc.type = type; osc.frequency.setValueAtTime(from, start); osc.frequency.exponentialRampToValueAtTime(to, start + length);
  gain.gain.setValueAtTime(0.0001, start); gain.gain.exponentialRampToValueAtTime(volume, start + 0.012); gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  osc.connect(gain).connect(out); osc.start(start); osc.stop(start + length + 0.05);
}
function noise(at: number, length: number, volume: number, from: number, to: number) {
  if (!audio || !out) return;
  const start = audio.currentTime + at, buffer = audio.createBuffer(1, Math.ceil(audio.sampleRate * length), audio.sampleRate), data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const source = audio.createBufferSource(), filter = audio.createBiquadFilter(), gain = audio.createGain();
  source.buffer = buffer; filter.type = "lowpass"; filter.frequency.setValueAtTime(from, start); filter.frequency.exponentialRampToValueAtTime(to, start + length);
  gain.gain.setValueAtTime(volume, start); gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  source.connect(filter).connect(gain).connect(out); source.start(start);
}

export const sounds = {
  launch() { noise(0, 1.1, 0.16, 300, 3200); tone(90, 420, 0, 1.1, 0.12, "sawtooth"); },
  scan() { tone(1500, 900, 0, 0.07, 0.035, "square"); },
  crash() { noise(0, 0.9, 0.7, 2600, 90); tone(130, 32, 0, 0.85, 0.8); noise(0.24, 0.5, 0.35, 1500, 120); noise(0.45, 0.35, 0.2, 900, 120); },
  key() { tone(1900, 1500, 0, 0.025, 0.012, "square"); },
  fail() { tone(210, 150, 0, 0.28, 0.14, "sawtooth"); tone(160, 95, 0.18, 0.4, 0.14, "sawtooth"); },
  rise() { noise(0, 1.3, 0.12, 200, 5000); tone(60, 480, 0, 1.3, 0.16, "sawtooth"); [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, f, 1.15 + i * 0.085, 1.5, 0.2, "triangle")); },
};
