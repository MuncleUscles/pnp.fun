// A drawing of one blueprint: its steps as dots, in columns by how many earlier steps each builds
// on, with a line from every step to the steps it needs. The page generator and the blueprint
// index both draw it, so the two cannot disagree.

export const stepStates = {ready:'open', pending:'waiting', claimed:'claimed', proved:'proved', decomposed:'split', refuted:'refuted'};

// gapX sets how far apart the columns sit; faded(node) draws a step faintly, for steps that belong
// to the same result but not to the problem being shown.
export function blueprintFigure(nodes, {gapX = 44, faded} = {}) {
  if (!Array.isArray(nodes) || !nodes.length) return '';
  const byId = new Map(nodes.map(node => [node.id, node])), depth = new Map();
  const depthOf = (id, seen = new Set()) => {
    if (depth.has(id)) return depth.get(id);
    const node = byId.get(id);
    if (!node || seen.has(id)) return 0;
    seen.add(id);
    const d = (node.dependsOn ?? []).filter(dep => byId.has(dep)).reduce((max, dep) => Math.max(max, depthOf(dep, seen) + 1), 0);
    depth.set(id, d);
    return d;
  };
  const columns = [];
  for (const node of nodes) (columns[depthOf(node.id)] ??= []).push(node);
  const tall = Math.max(...columns.map(column => column?.length ?? 0)), gapY = 20, at = new Map();
  columns.forEach((column, x) => column?.forEach((node, y) => at.set(node.id, [14 + x * gapX, 12 + (y + (tall - column.length) / 2) * gapY])));
  const lines = nodes.flatMap(node => (node.dependsOn ?? []).filter(dep => at.has(dep)).map(dep => {
    const [x1, y1] = at.get(dep), [x2, y2] = at.get(node.id);
    return `<path d="M${x1} ${y1}L${x2} ${y2}"/>`;
  })).join('');
  const dots = nodes.map(node => {
    const [x, y] = at.get(node.id);
    return `<circle class="step-${stepStates[node.status] ?? 'waiting'}${faded?.(node) ? ' step-faded' : ''}" cx="${x}" cy="${y}" r="5.5"/>`;
  }).join('');
  const w = 28 + (columns.length - 1) * gapX, h = 24 + (tall - 1) * gapY;
  return `<svg class="blueprint-dag" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true" focusable="false"><g class="dag-lines">${lines}</g>${dots}</svg>`;
}

export const blueprintKey = '<p class="blueprint-key" aria-hidden="true"><span><i class="step-open"></i>Open to claim</span><span><i class="step-waiting"></i>Waiting on earlier steps</span><span><i class="step-proved"></i>Proved</span></p>';
