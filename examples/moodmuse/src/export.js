const cell = (value) => `"${String(value).replaceAll('"', '""')}"`;

export function toCsv(entries) {
  const rows = entries.map((e) => [e.at, e.emotion, e.text].map(cell).join(","));
  return ["date,emotion,entry", ...rows].join("\n");
}

export function downloadCsv(entries) {
  const url = URL.createObjectURL(new Blob([toCsv(entries)], { type: "text/csv" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: "journal.csv" });
  link.click();
  URL.revokeObjectURL(url);
}
