import type { CityFile } from "../src/types.ts";

export interface Plot { file: CityFile; x: number; z: number; w: number; d: number; h: number }
export interface District { x: number; z: number; w: number; d: number; depth: number }
interface Node { weight: number; file?: CityFile; children?: Map<string, Node> }
interface Rect { x: number; z: number; w: number; d: number }

/** Folders become districts and files become buildings: a treemap where height is lines of code. */
export function layoutCity(files: CityFile[]): { plots: Plot[]; districts: District[]; span: number } {
  const root: Node = { weight: 0, children: new Map() };
  for (const file of files) {
    let node = root;
    const parts = file.path.split("/");
    parts.slice(0, -1).forEach((part) => {
      if (!node.children!.has(part)) node.children!.set(part, { weight: 0, children: new Map() });
      node = node.children!.get(part)!;
    });
    node.children!.set(`${parts.at(-1)}\0`, { weight: 1 + Math.sqrt(file.lines) * 0.12, file });
  }
  weigh(root);
  const span = Math.min(58, Math.max(15, Math.sqrt(files.length) * 3.5));
  // Small repos get taller storeys, so they still read as a skyline.
  const storey = Math.min(2.1, Math.max(0.52, 10 / Math.sqrt(Math.max(...files.map((f) => f.lines), 1))));
  const plots: Plot[] = [], districts: District[] = [];
  place(root, { x: -span / 2, z: -span / 2, w: span, d: span }, 0);
  return { plots, districts, span };

  function weigh(node: Node): number {
    if (node.children) node.weight = [...node.children.values()].reduce((sum, child) => sum + weigh(child), 0);
    return node.weight;
  }
  function place(node: Node, r: Rect, depth: number) {
    if (node.file) {
      const gap = Math.min(0.45, Math.min(r.w, r.d) * 0.14);
      const w = Math.min(3.3, r.w - gap * 2), d = Math.min(3.3, r.d - gap * 2);
      plots.push({ file: node.file, x: r.x + r.w / 2, z: r.z + r.d / 2, w: Math.max(0.3, w), d: Math.max(0.3, d), h: Math.min(15, 0.7 + Math.sqrt(node.file.lines) * storey) });
      return;
    }
    districts.push({ x: r.x + r.w / 2, z: r.z + r.d / 2, w: r.w, d: r.d, depth });
    const pad = Math.min(0.4, Math.min(r.w, r.d) * 0.05);
    split([...node.children!.values()].sort((a, b) => b.weight - a.weight), { x: r.x + pad, z: r.z + pad, w: r.w - pad * 2, d: r.d - pad * 2 }, depth + 1);
  }
  function split(nodes: Node[], r: Rect, depth: number): void {
    if (nodes.length === 0) return;
    if (nodes.length === 1) return place(nodes[0], r, depth);
    const total = nodes.reduce((s, n) => s + n.weight, 0);
    let first = 0, cut = 0;
    while (cut < nodes.length - 1 && (cut === 0 || first + nodes[cut].weight / 2 < total / 2)) first += nodes[cut++].weight;
    const share = first / total;
    if (r.w >= r.d) {
      split(nodes.slice(0, cut), { ...r, w: r.w * share }, depth);
      split(nodes.slice(cut), { ...r, x: r.x + r.w * share, w: r.w * (1 - share) }, depth);
    } else {
      split(nodes.slice(0, cut), { ...r, d: r.d * share }, depth);
      split(nodes.slice(cut), { ...r, z: r.z + r.d * share, d: r.d * (1 - share) }, depth);
    }
  }
}
