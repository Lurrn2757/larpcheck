import { analyseWithNeuralNetwork } from "./neural-engine.js";
import { loadEntries, saveEntry } from "./journal.js";
import { downloadCsv } from "./export.js";
import { watchCommunity } from "./community.js";
import { renderTrends } from "./trends.js";

const $ = (id) => document.getElementById(id);

function renderHistory(entries) {
  $("history").replaceChildren(...entries.map((e) => Object.assign(document.createElement("li"), { textContent: `${e.emotion}: ${e.text}` })));
}

$("analyse").addEventListener("click", async () => {
  const text = $("entry").value.trim();
  if (!text) return;
  $("mood").textContent = "Our neural network is reading your entry…";
  const { emotion, confidence } = await analyseWithNeuralNetwork(text);
  $("mood").textContent = `You feel ${emotion} (${confidence}% confidence)`;
  renderHistory(saveEntry({ text, emotion }));
});

$("export").addEventListener("click", () => downloadCsv(loadEntries()));

watchCommunity((count) => { $("community").textContent = `${count.toLocaleString()} people journaling now`; });
renderHistory(loadEntries());
renderTrends($("trends"));
