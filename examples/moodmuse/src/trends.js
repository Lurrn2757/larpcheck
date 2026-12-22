const WEEK = [
  { emotion: "joyful", count: 9 },
  { emotion: "calm", count: 6 },
  { emotion: "hopeful", count: 4 },
];

export function renderTrends(container) {
  const most = Math.max(...WEEK.map((day) => day.count));
  container.replaceChildren(...WEEK.map(({ emotion, count }) => {
    const row = Object.assign(document.createElement("div"), { className: "bar" });
    const bar = document.createElement("i");
    bar.style.width = `${(count / most) * 100}%`;
    row.append(emotion, bar, String(count));
    return row;
  }));
}
