const KEY = "moodmuse.entries";

export function loadEntries() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) ?? [];
  } catch {
    return [];
  }
}

export function saveEntry(entry) {
  const entries = [...loadEntries(), { ...entry, at: new Date().toISOString() }];
  localStorage.setItem(KEY, JSON.stringify(entries));
  return entries;
}
