// The results map as a globe. The flat map stays in the page as it was drawn; this moves the same
// dots, labels and links onto a sphere, turns it under the pointer, and can put everything back.
// Each group of results sits on the sphere where it sat on the flat map: the map's centre is the
// near pole, and the farthest group is 84° from it. A link is an arc lifted off the surface.

const NS = 'http://www.w3.org/2000/svg';
const round = value => Math.round(value * 10) / 10;
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = v => { const length = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / length, v[1] / length, v[2] / length]; };
const reach = 84 * Math.PI / 180, steepest = 62 * Math.PI / 180, sway = .14;
const tilt = angle => Math.max(-steepest, Math.min(steepest, angle));

// One drawing of the map (the wide one or the tall one) and how to draw it as a globe.
function globeView({svg, dots, lines, labels}, results) {
  const flatBox = svg.getAttribute('viewBox');
  const [, , width, height] = flatBox.split(' ').map(Number);
  const tall = height > width;
  const box = tall ? [width, width + 70] : [width, height + 40];
  const radius = tall ? width / 2 - 52 : height / 2 - 28;
  const centre = [box[0] / 2, box[1] / 2];
  const spread = tall ? .62 : 1.15;
  const targetOf = index => results.nodes[index]?.[2] ?? -1;
  const flat = dots.map(dot => dot ? [Number(dot.getAttribute('cx')), Number(dot.getAttribute('cy')), Number(dot.getAttribute('r'))] : null);
  const flatLabels = labels.map(label => label.getAttribute('transform'));
  const labelSizes = labels.map(label => {
    const rect = label.querySelector('rect');
    return [Number(rect?.getAttribute('width')) || 80, Number(rect?.getAttribute('height')) || 30];
  });

  // Where each group is on the flat map, and from that where it is on the sphere.
  const groups = new Map();
  flat.forEach((at, index) => {
    if (!at) return;
    const group = groups.get(targetOf(index)) ?? {x:0, y:0, count:0, spread:0};
    group.x += at[0]; group.y += at[1]; group.count += 1;
    groups.set(targetOf(index), group);
  });
  let farthest = 1;
  for (const group of groups.values()) {
    group.x /= group.count; group.y /= group.count;
    farthest = Math.max(farthest, Math.hypot(group.x - width / 2, group.y - height / 2));
  }
  flat.forEach((at, index) => {
    if (!at) return;
    const group = groups.get(targetOf(index));
    group.spread = Math.max(group.spread, Math.hypot(at[0] - group.x, at[1] - group.y) + at[2]);
  });
  for (const group of groups.values()) {
    const dx = group.x - width / 2, dy = group.y - height / 2;
    const fromPole = Math.hypot(dx, dy) / farthest * reach, around = Math.atan2(dy, dx);
    group.centre = [Math.sin(fromPole) * Math.cos(around), -Math.sin(fromPole) * Math.sin(around), Math.cos(fromPole)];
    group.east = unit(cross([0, 1, 0], group.centre));
    group.north = cross(group.centre, group.east);
  }
  const points = flat.map((at, index) => {
    if (!at) return null;
    const group = groups.get(targetOf(index));
    const east = spread * (at[0] - group.x) / radius, north = -spread * (at[1] - group.y) / radius;
    return unit([0, 1, 2].map(axis => group.centre[axis] + east * group.east[axis] + north * group.north[axis]));
  });

  // The sphere itself: its edge, and meridians and parallels every 30°.
  const globe = document.createElementNS(NS, 'g'), edge = document.createElementNS(NS, 'circle'), grid = document.createElementNS(NS, 'path');
  globe.setAttribute('class', 'map-globe');
  globe.setAttribute('aria-hidden', 'true');
  edge.setAttribute('class', 'globe-edge');
  edge.setAttribute('cx', centre[0]); edge.setAttribute('cy', centre[1]); edge.setAttribute('r', radius);
  grid.setAttribute('class', 'globe-grid');
  globe.append(edge, grid);
  const gridLines = [];
  for (let meridian = 0; meridian < 180; meridian += 30) gridLines.push(Array.from({length:73}, (_, step) => {
    const a = step * 5 * Math.PI / 180, b = meridian * Math.PI / 180;
    return [Math.sin(a) * Math.sin(b), Math.cos(a), Math.sin(a) * Math.cos(b)];
  }));
  for (let parallel = -60; parallel <= 60; parallel += 30) gridLines.push(Array.from({length:73}, (_, step) => {
    const a = parallel * Math.PI / 180, b = step * 5 * Math.PI / 180;
    return [Math.cos(a) * Math.sin(b), Math.sin(a), Math.cos(a) * Math.cos(b)];
  }));

  // An arc for each link. It wears whatever the flat line wears (off, lit, flow), so replay and
  // lit groups need no second set of rules.
  const arcGroup = document.createElementNS(NS, 'g');
  arcGroup.setAttribute('class', 'map-arcs');
  const arcs = lines.map(() => arcGroup.appendChild(document.createElementNS(NS, 'path')));
  const behind = [];
  const dress = index => arcs[index].setAttribute('class', (lines[index].getAttribute('class') ?? '') + (behind[index] ? ' far' : ''));
  const watcher = 'MutationObserver' in window ? new MutationObserver(records => {
    for (const record of records) { const index = lines.indexOf(record.target); if (index >= 0) dress(index); }
  }) : null;

  function draw(yaw, pitch) {
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const turn = p => { const x = p[0] * cy + p[2] * sy, z = -p[0] * sy + p[2] * cy; return [x, p[1] * cp - z * sp, p[1] * sp + z * cp]; };
    const at = p => round(centre[0] + radius * p[0]) + ' ' + round(centre[1] - radius * p[1]);
    const turned = points.map((point, index) => {
      if (!point) return null;
      const p = turn(point), dot = dots[index];
      dot.setAttribute('cx', round(centre[0] + radius * p[0]));
      dot.setAttribute('cy', round(centre[1] - radius * p[1]));
      dot.setAttribute('r', round(flat[index][2] * spread * (.78 + .22 * p[2])));
      dot.classList.toggle('far', p[2] < 0);
      return p;
    });
    arcs.forEach((arc, index) => {
      const [from, to] = results.edges[index] ?? [], a = turned[from], b = turned[to];
      if (!a || !b) return;
      const angle = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
      const lifted = unit([a[0] + b[0], a[1] + b[1], a[2] + b[2]]).map(value => value * (1 + .24 * angle));
      const control = [0, 1, 2].map(axis => 2 * lifted[axis] - (a[axis] + b[axis]) / 2);
      arc.setAttribute('d', `M${at(a)}Q${at(control)} ${at(b)}`);
      const far = a[2] < 0 && b[2] < 0;
      if (far !== behind[index]) { behind[index] = far; dress(index); }
    });
    // A label stands outside its group, on the side away from the middle, and the labels then push each other apart.
    const placed = labels.map((label, index) => {
      const group = groups.get(Number(label.dataset.target));
      if (!group) return null;
      const [x, y, z] = turn(group.centre), [w, h] = labelSizes[index];
      const outX = x, outY = -y + Math.max(0, .45 - Math.hypot(x, y)) * 2, length = Math.hypot(outX, outY) || 1;
      const ux = outX / length, uy = outY / length;
      const gap = group.spread * spread * Math.max(Math.abs(z), .2) + 10 + Math.abs(ux) * w / 2 + Math.abs(uy) * h / 2;
      label.classList.toggle('far', z < -.12);
      if (z < -.12) return null;
      return {index, w, h, cx:Math.max(w / 2 + 2, Math.min(box[0] - w / 2 - 2, centre[0] + radius * x + ux * gap)), top:centre[1] - radius * y + uy * gap - h / 2};
    }).filter(Boolean);
    for (let pass = 0; pass < 6; pass += 1) for (const a of placed) for (const b of placed) {
      if (a.index >= b.index || Math.abs(a.cx - b.cx) >= (a.w + b.w) / 2 + 6) continue;
      const overlap = (a.h + b.h) / 2 + 5 - Math.abs(a.top - b.top);
      if (overlap <= 0) continue;
      const upper = a.top <= b.top ? a : b, lower = upper === a ? b : a;
      upper.top -= overlap / 2; lower.top += overlap / 2;
    }
    for (const {index, cx, top} of placed) labels[index].setAttribute('transform', `translate(${round(cx)},${round(top)})`);
    let path = '';
    for (const line of gridLines) line.forEach((point, step) => { path += (step ? 'L' : 'M') + at(turn(point)); });
    grid.setAttribute('d', path);
  }

  return {svg, tall, radius, draw,
    on() {
      svg.setAttribute('viewBox', `0 0 ${box[0]} ${box[1]}`);
      svg.prepend(globe);
      svg.querySelector('.map-links')?.after(arcGroup);
      lines.forEach((_, index) => dress(index));
      watcher?.observe(svg.querySelector('.map-links') ?? svg, {attributes:true, attributeFilter:['class'], subtree:true});
    },
    off() {
      watcher?.disconnect();
      svg.setAttribute('viewBox', flatBox);
      globe.remove();
      arcGroup.remove();
      dots.forEach((dot, index) => {
        if (!dot) return;
        dot.setAttribute('cx', flat[index][0]); dot.setAttribute('cy', flat[index][1]); dot.setAttribute('r', flat[index][2]);
        dot.classList.remove('far');
      });
      labels.forEach((label, index) => { label.setAttribute('transform', flatLabels[index]); label.classList.remove('far'); });
    },
    shown: () => svg.getClientRects().length > 0,
    scale: () => (svg.getBoundingClientRect().width || box[0]) / box[0]};
}

// Turns the figure's drawings into globes, adds the button that switches back to the flat map, and
// keeps the globe moving: it drifts while in view, follows a drag, and coasts after one. With
// `still` (reduced motion) it moves only under the pointer. A phone, which shows the tall
// drawing, opens on the flat map.
export function resultsGlobe({figure, views, results, still = false}) {
  const bar = figure.querySelector('.map-bar');
  if (!results?.nodes?.length || !views?.length) return;
  const globes = views.map(view => globeView(view, results));
  let yaw = 0, pitch = .3, drift = 0, on = true, frame = 0, last = 0, inView = false, hovered = false, drag = null, dragged = false, spinYaw = 0, spinPitch = 0, restUntil = 0;
  const draw = () => { for (const globe of globes) if (globe.shown()) globe.draw(yaw + sway * Math.sin(drift / 3800), pitch); };
  const coasting = () => Math.abs(spinYaw) > 2e-5 || Math.abs(spinPitch) > 2e-5;
  const drifting = () => !still && inView && !hovered && !drag && performance.now() > restUntil;
  const moving = () => on && (drag || coasting() || drifting());
  const tick = now => {
    frame = 0;
    const elapsed = Math.min(50, now - last || 16);
    last = now;
    if (!drag && coasting()) {
      yaw += spinYaw * elapsed;
      pitch = tilt(pitch + spinPitch * elapsed);
      spinYaw *= Math.pow(.994, elapsed); spinPitch *= Math.pow(.994, elapsed);
    } else if (drifting()) drift += elapsed;
    draw();
    if (moving()) frame = requestAnimationFrame(tick);
  };
  const wake = () => { if (!frame && moving()) { last = performance.now(); frame = requestAnimationFrame(tick); } };

  for (const globe of globes) {
    const {svg} = globe;
    svg.addEventListener('pointerdown', event => {
      if (!on || (event.pointerType === 'mouse' && event.button !== 0)) return;
      drag = {id:event.pointerId, x:event.clientX, y:event.clientY, at:performance.now(), touch:event.pointerType !== 'mouse', perPixel:1 / (globe.radius * globe.scale())};
      dragged = false; spinYaw = 0; spinPitch = 0;
    });
    svg.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') hovered = true; });
    svg.addEventListener('pointerleave', event => {
      if (event.pointerType !== 'mouse') return;
      hovered = false; restUntil = performance.now() + 900;
      setTimeout(wake, 950);
    });
    // The click that ends a drag is not a click on a result.
    svg.addEventListener('click', event => { if (dragged) { dragged = false; event.stopPropagation(); event.preventDefault(); } }, true);
  }
  // A finger turns the globe sideways only, so the page still scrolls under it.
  window.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y, now = performance.now(), elapsed = Math.max(1, now - drag.at);
    if (!dragged && Math.hypot(dx, drag.touch ? 0 : dy) < 4) return;
    if (!dragged) { dragged = true; for (const globe of globes) globe.svg.classList.add('turning'); }
    yaw += dx * drag.perPixel; spinYaw = dx * drag.perPixel / elapsed;
    if (!drag.touch) { pitch = tilt(pitch + dy * drag.perPixel); spinPitch = dy * drag.perPixel / elapsed; }
    drag.x = event.clientX; drag.y = event.clientY; drag.at = now;
    wake();
  });
  const release = event => {
    if (!drag || event.pointerId !== drag.id) return;
    if (still || performance.now() - drag.at > 80) { spinYaw = 0; spinPitch = 0; }
    restUntil = performance.now() + 2500;
    drag = null;
    for (const globe of globes) globe.svg.classList.remove('turning');
    setTimeout(() => { dragged = false; }, 0);
    wake();
    setTimeout(wake, 2550);
  };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  window.addEventListener('resize', () => { if (on) draw(); });
  if ('IntersectionObserver' in window) new IntersectionObserver(entries => { inView = entries.some(entry => entry.isIntersecting); wake(); }, {threshold:.05}).observe(figure);
  else inView = true;

  const hint = document.createElement('p'), toggle = document.createElement('button');
  hint.className = 'map-hint';
  hint.textContent = 'Drag to rotate';
  toggle.type = 'button';
  toggle.className = 'map-view';
  const show = globeOn => {
    on = globeOn;
    figure.classList.toggle('globe', on);
    toggle.textContent = on ? 'Flat view' : 'Globe view';
    hint.hidden = !on;
    for (const globe of globes) on ? globe.on() : globe.off();
    if (on) { for (const globe of globes) globe.draw(yaw, pitch); wake(); }
  };
  toggle.addEventListener('click', () => show(!on));
  bar?.append(toggle);
  (figure.querySelector('.map-legend') ?? figure.lastElementChild)?.before(hint);
  show(!globes.some(globe => globe.tall && globe.shown()));
}
