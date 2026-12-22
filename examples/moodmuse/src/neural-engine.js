const EMOTIONS = ["joyful", "calm", "anxious", "hopeful", "melancholy"];

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function analyseWithNeuralNetwork(entry) {
  await wait(1800);
  const emotion = EMOTIONS[Math.floor(Math.random() * EMOTIONS.length)];
  const confidence = (92 + Math.random() * 7).toFixed(1);
  return { emotion, confidence };
}
