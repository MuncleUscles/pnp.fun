// The results map as a globe, for ethpq.org. It redraws the map that is already on the page as a
// wire sphere: each target's group of dots sits on it with its label outside, and a link between
// two results is an arc lifted off the surface. At rest every group is on the near side, and the
// sphere sways a little so it reads as a solid; a drag turns it. A button puts the flat map back,
// and a phone starts there.
// The dots and labels are the map's own elements, so the replay, the tips and the lit groups work
// as they do on the flat map; the arcs copy the state of the flat map's lines.

const svgNS = 'http://www.w3.org/2000/svg';
const one = value => Math.round(value * 10) / 10;
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = v => { const length = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / length, v[1] / length, v[2] / length]; };
const reach = 84 * Math.PI / 180;    // how far round the sphere the edge of the flat map goes
const tilt = 62 * Math.PI / 180;     // how far the globe tips up or down
const sway = .14;                    // how far it swings each way at rest, in radians

// One of the two drawings (wide, or tall for a phone) and where each of its parts sits on the sphere.
function globeView(view, results) {
  const {svg, dots, lines, labels} = view;
  const flatBox = svg.getAttribute('viewBox'), [, , width, height] = flatBox.split(' ').map(Number);
  const tall = height > width;
  const box = tall ? [width, width + 70] : [width, height + 40];
  const radius = tall ? width / 2 - 52 : height / 2 - 28, middle = [box[0] / 2, box[1] / 2];
  const larger = tall ? .62 : 1.15;   // the groups and their dots, against their size on the flat map

  const flatDots = dots.map(dot => dot ? [Number(dot.getAttribute('cx')), Number(dot.getAttribute('cy')), Number(dot.getAttribute('r'))] : null);
  const flatLabels = labels.map(label => label.getAttribute('transform'));
  const labelSize = labels.map(label => { const rect = label.querySelector('rect'); return [Number(rect?.getAttribute('width')) || 80, Number(rect?.getAttribute('height')) || 30]; });

  // Each target's group keeps its shape: its centre goes on the sphere and its dots are laid on
  // the plane touching the sphere there.
  const groups = new Map();
  flatDots.forEach((dot, index) => {
    if (!dot) return;
    const target = results.nodes[index]?.[2] ?? -1, group = groups.get(target) ?? {x:0, y:0, count:0, spread:0};
    group.x += dot[0]; group.y += dot[1]; group.count += 1;
    groups.set(target, group);
  });
  let far = 1;
  for (const group of groups.values()) {
    group.x /= group.count; group.y /= group.count;
    far = Math.max(far, Math.hypot(group.x - width / 2, group.y - height / 2));
  }
  flatDots.forEach((dot, index) => {
    if (!dot) return;
    const group = groups.get(results.nodes[index]?.[2] ?? -1);
    group.spread = Math.max(group.spread, Math.hypot(dot[0] - group.x, dot[1] - group.y) + dot[2]);
  });
  for (const group of groups.values()) {
    const dx = group.x - width / 2, dy = group.y - height / 2, turn = Math.hypot(dx, dy) / far * reach, around = Math.atan2(dy, dx);
    group.centre = [Math.sin(turn) * Math.cos(around), -Math.sin(turn) * Math.sin(around), Math.cos(turn)];
    group.east = unit(cross([0, 1, 0], group.centre));
    group.north = cross(group.centre, group.east);
  }
  const dotPoints = flatDots.map((dot, index) => {
    if (!dot) return null;
    const group = groups.get(results.nodes[index]?.[2] ?? -1);
    const a = larger * (dot[0] - group.x) / radius, b = -larger * (dot[1] - group.y) / radius;
    return unit([0, 1, 2].map(axis => group.centre[axis] + a * group.east[axis] + b * group.north[axis]));
  });

  // The sphere: its edge, and lines of longitude and latitude that turn with it.
  const ground = document.createElementNS(svgNS, 'g'), edge = document.createElementNS(svgNS, 'circle'), grid = document.createElementNS(svgNS, 'path');
  ground.setAttribute('class', 'map-globe');
  ground.setAttribute('aria-hidden', 'true');
  edge.setAttribute('class', 'globe-edge');
  edge.setAttribute('cx', middle[0]); edge.setAttribute('cy', middle[1]); edge.setAttribute('r', radius);
  grid.setAttribute('class', 'globe-grid');
  ground.append(edge, grid);
  const gridLines = [];
  const onSphere = (latitude, longitude) => { const lat = latitude * Math.PI / 180, lon = longitude * Math.PI / 180; return [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)]; };
  // Six full circles through the poles, and five circles of latitude.
  for (let longitude = 0; longitude < 180; longitude += 30) gridLines.push(Array.from({length:73}, (_, step) => { const round = step * 5 * Math.PI / 180, lon = longitude * Math.PI / 180; return [Math.sin(round) * Math.sin(lon), Math.cos(round), Math.sin(round) * Math.cos(lon)]; }));
  for (let latitude = -60; latitude <= 60; latitude += 30) gridLines.push(Array.from({length:73}, (_, step) => onSphere(latitude, step * 5)));

  // The links, as arcs. Each copies the state (off, lit, flow) of the flat map's line it stands for.
  const arcs = document.createElementNS(svgNS, 'g');
  arcs.setAttribute('class', 'map-arcs');
  const arcPaths = lines.map(() => arcs.appendChild(document.createElementNS(svgNS, 'path'))), arcFar = [];
  const copy = index => arcPaths[index].setAttribute('class', (lines[index].getAttribute('class') ?? '') + (arcFar[index] ? ' far' : ''));
  const watcher = 'MutationObserver' in window ? new MutationObserver(changes => { for (const change of changes) { const index = lines.indexOf(change.target); if (index >= 0) copy(index); } }) : null;

  const draw = (yaw, pitch) => {
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const turn = point => { const x = point[0] * cy + point[2] * sy, z = -point[0] * sy + point[2] * cy; return [x, point[1] * cp - z * sp, point[1] * sp + z * cp]; };
    const flat = point => one(middle[0] + radius * point[0]) + ' ' + one(middle[1] - radius * point[1]);
    const turned = dotPoints.map((point, index) => {
      if (!point) return null;
      const at = turn(point), dot = dots[index];
      dot.setAttribute('cx', one(middle[0] + radius * at[0]));
      dot.setAttribute('cy', one(middle[1] - radius * at[1]));
      dot.setAttribute('r', one(flatDots[index][2] * larger * (.78 + .22 * at[2])));
      dot.classList.toggle('far', at[2] < 0);
      return at;
    });
    arcPaths.forEach((path, index) => {
      const [from, to] = results.edges[index] ?? [], a = turned[from], b = turned[to];
      if (!a || !b) return;
      // The arc passes through the midpoint of the two results, lifted off the sphere by how far apart they are.
      const apart = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
      const top = unit([a[0] + b[0], a[1] + b[1], a[2] + b[2]]).map(value => value * (1 + .24 * apart));
      const pull = [0, 1, 2].map(axis => 2 * top[axis] - (a[axis] + b[axis]) / 2);
      path.setAttribute('d', `M${flat(a)}Q${flat(pull)} ${flat(b)}`);
      const behind = a[2] < 0 && b[2] < 0;
      if (behind !== arcFar[index]) { arcFar[index] = behind; copy(index); }
    });
    const boxes = labels.map((label, index) => {
      const group = groups.get(Number(label.dataset.target));
      if (!group) return null;
      const [x, y, z] = turn(group.centre), [w, h] = labelSize[index];
      // The label stands outside its group, on the side away from the middle of the sphere; the
      // group in the middle has its label below.
      const out = Math.hypot(x, y), dx = x, dy = -y + Math.max(0, .45 - out) * 2, length = Math.hypot(dx, dy) || 1, ux = dx / length, uy = dy / length;
      const clear = group.spread * larger * Math.max(Math.abs(z), .2) + 10 + Math.abs(ux) * w / 2 + Math.abs(uy) * h / 2;
      const cx = Math.max(w / 2 + 2, Math.min(box[0] - w / 2 - 2, middle[0] + radius * x + ux * clear)), top = middle[1] - radius * y + uy * clear - h / 2;
      label.classList.toggle('far', z < -.12);
      return z < -.12 ? null : {index, cx, top, w, h};
    }).filter(Boolean);
    // Two labels that would overlap move apart, up and down.
    for (let pass = 0; pass < 6; pass += 1) for (const a of boxes) for (const b of boxes) {
      if (a.index >= b.index || Math.abs(a.cx - b.cx) >= (a.w + b.w) / 2 + 6) continue;
      const over = (a.h + b.h) / 2 + 5 - Math.abs(a.top - b.top);
      if (over <= 0) continue;
      const upper = a.top <= b.top ? a : b, lower = upper === a ? b : a;
      upper.top -= over / 2; lower.top += over / 2;
    }
    for (const {index, cx, top} of boxes) labels[index].setAttribute('transform', `translate(${one(cx)},${one(top)})`);
    let path = '';
    for (const line of gridLines) line.forEach((point, step) => { path += (step ? 'L' : 'M') + flat(turn(point)); });
    grid.setAttribute('d', path);
  };
  const on = () => {
    svg.setAttribute('viewBox', `0 0 ${box[0]} ${box[1]}`);
    svg.prepend(ground);
    svg.querySelector('.map-links')?.after(arcs);
    lines.forEach((_, index) => copy(index));
    watcher?.observe(svg.querySelector('.map-links') ?? svg, {attributes:true, attributeFilter:['class'], subtree:true});
  };
  const off = () => {
    watcher?.disconnect();
    svg.setAttribute('viewBox', flatBox);
    ground.remove(); arcs.remove();
    dots.forEach((dot, index) => { if (!dot) return; dot.setAttribute('cx', flatDots[index][0]); dot.setAttribute('cy', flatDots[index][1]); dot.setAttribute('r', flatDots[index][2]); dot.classList.remove('far'); });
    labels.forEach((label, index) => { label.setAttribute('transform', flatLabels[index]); label.classList.remove('far'); });
  };
  return {svg, tall, draw, on, off, radius, shown:() => svg.getClientRects().length > 0, scale:() => (svg.getBoundingClientRect().width || box[0]) / box[0]};
}

export function resultsGlobe({figure, views, results, still = false}) {
  const bar = figure.querySelector('.map-bar');
  if (!results?.nodes?.length || !views?.length) return;
  const globes = views.map(view => globeView(view, results));
  let yaw = 0, pitch = .3, swing = 0, globe = true, frame = 0, last = 0;
  let inView = false, over = false, drag = null, dragged = false, spin = 0, lift = 0, restAt = 0;

  const draw = () => { for (const view of globes) if (view.shown()) view.draw(yaw + sway * Math.sin(swing / 3800), pitch); };
  const coasting = () => Math.abs(spin) > .00002 || Math.abs(lift) > .00002;
  const swaying = () => !still && inView && !over && !drag && performance.now() > restAt;
  const turning = () => globe && (drag || coasting() || swaying());
  const step = now => {
    frame = 0;
    const passed = Math.min(50, now - last || 16);
    last = now;
    if (!drag && coasting()) {
      yaw += spin * passed; pitch = Math.max(-tilt, Math.min(tilt, pitch + lift * passed));
      spin *= Math.pow(.994, passed); lift *= Math.pow(.994, passed);
    } else if (swaying()) swing += passed;
    draw();
    if (turning()) frame = requestAnimationFrame(step);
  };
  const wake = () => { if (!frame && turning()) { last = performance.now(); frame = requestAnimationFrame(step); } };

  for (const view of globes) {
    const {svg} = view;
    svg.addEventListener('pointerdown', event => {
      if (!globe || (event.pointerType === 'mouse' && event.button !== 0)) return;
      drag = {id:event.pointerId, x:event.clientX, y:event.clientY, at:performance.now(), touch:event.pointerType !== 'mouse', perPixel:1 / (view.radius * view.scale())};
      dragged = false; spin = 0; lift = 0;
    });
    svg.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') over = true; });
    svg.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') { over = false; restAt = performance.now() + 900; setTimeout(wake, 950); } });
    // A drag that ends over a dot is not a click on it.
    svg.addEventListener('click', event => { if (dragged) { dragged = false; event.stopPropagation(); event.preventDefault(); } }, true);
  }
  window.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y, now = performance.now(), passed = Math.max(1, now - drag.at);
    // On a touch screen an up-and-down drag scrolls the page, so only the sideways part turns the globe.
    if (!dragged && Math.hypot(dx, drag.touch ? 0 : dy) < 4) return;
    if (!dragged) { dragged = true; for (const view of globes) view.svg.classList.add('turning'); }
    yaw += dx * drag.perPixel;
    spin = dx * drag.perPixel / passed;
    if (!drag.touch) { pitch = Math.max(-tilt, Math.min(tilt, pitch + dy * drag.perPixel)); lift = dy * drag.perPixel / passed; }
    drag.x = event.clientX; drag.y = event.clientY; drag.at = now;
    wake();
  });
  const release = event => {
    if (!drag || event.pointerId !== drag.id) return;
    if (still || performance.now() - drag.at > 80) { spin = 0; lift = 0; }
    restAt = performance.now() + 2500;
    drag = null;
    for (const view of globes) view.svg.classList.remove('turning');
    // The click that follows a drag clears `dragged`; with no click, clear it here.
    setTimeout(() => { dragged = false; }, 0);
    wake();
    setTimeout(wake, 2550);
  };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  window.addEventListener('resize', () => { if (globe) draw(); });
  if ('IntersectionObserver' in window) new IntersectionObserver(entries => { inView = entries.some(entry => entry.isIntersecting); wake(); }, {threshold:.05}).observe(figure);
  else inView = true;

  const hint = document.createElement('p'), toggle = document.createElement('button');
  hint.className = 'map-hint';
  hint.textContent = 'Drag to rotate';
  toggle.type = 'button';
  toggle.className = 'map-view';
  const set = next => {
    globe = next;
    figure.classList.toggle('globe', globe);
    toggle.textContent = globe ? 'Flat view' : 'Globe view';
    hint.hidden = !globe;
    for (const view of globes) { if (globe) view.on(); else view.off(); }
    if (globe) { for (const view of globes) view.draw(yaw, pitch); wake(); }
  };
  toggle.addEventListener('click', () => set(!globe));
  bar?.append(toggle);
  (figure.querySelector('.map-legend') ?? figure.lastElementChild)?.before(hint);
  // A phone starts on the flat map, which is drawn for a narrow screen; the globe is one tap away.
  set(!globes.some(view => view.tall && view.shown()));
}
