// @ts-check
// Flow Lens webview: renders the navigation graph as SVG with expandable nodes.
(function () {
  const vscode = acquireVsCodeApi();
  const byId = (id) => document.getElementById(id);
  const svg = /** @type {SVGSVGElement} */ (byId('canvas'));
  const emptyEl = byId('empty');
  const statusEl = byId('status');

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const NODE_H = 44;
  const V_SPACE = 96;
  const H_GAP = 150;
  const CHAR_W = 7.4;
  const MAX_LABEL = 26;
  const CLICK_SLOP = 4; // px of movement before a press becomes a drag
  const CORNER_R = 10; // rounded elbow corner radius
  const HOP_R = 6; // crossing-arc radius
  const MAX_LEVEL = 12;

  /** @type {{nodes: any[], edges: any[]}} */
  let graph = { nodes: [], edges: [] };
  /** First node from "Find All Flows". */
  let root = undefined;
  /** Current centre of the arrangement — the last expanded / focused node. */
  let focusId = undefined;
  let arrowStyle = 'curved';
  let crossingArcs = true;
  let autoArrange = true;
  let orientation = 'horizontal';
  let focusMode = false;
  let focusedEdgesOnly = true;
  let showBackEdges = true;
  let spacing = 1;
  let backLabels = new Set(['goBack', 'pop', 'popToTop', 'popTo']);
  let activeIds = new Set();
  /** Multi-selected node ids (shift+click) for connection reveal. */
  let selection = new Set();
  let uiState = 'empty';

  /** id -> level (centre = 0, forward grows right/down, back grows left/up) */
  let levels = new Map();
  let visible = new Set();
  let expanded = new Set();
  /** id -> {x, y, w, h} */
  let pos = new Map();
  /** id -> {x, y} pinned position for user-dragged nodes (survives re-layout) */
  let manual = new Map();

  let nodeById = new Map();
  // Adjacency index — built once per graph so expand/render never scan all edges.
  let adjOut = new Map();
  let adjIn = new Map();
  let nbSet = new Map();

  let view = { x: 0, y: 0, scale: 1 };

  // ── index ─────────────────────────────────────────────────────────────────

  function buildIndex() {
    nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    adjOut = new Map();
    adjIn = new Map();
    nbSet = new Map();
    const ensure = (id) => {
      if (!nbSet.has(id)) {
        adjOut.set(id, []);
        adjIn.set(id, []);
        nbSet.set(id, new Set());
      }
    };
    for (const n of graph.nodes) ensure(n.id);
    for (const e of graph.edges) {
      ensure(e.from);
      ensure(e.to);
      adjOut.get(e.from).push(e);
      adjIn.get(e.to).push(e);
      if (e.from !== e.to) {
        nbSet.get(e.from).add(e.to);
        nbSet.get(e.to).add(e.from);
      }
    }
  }

  function hiddenNeighborCount(id) {
    let n = 0;
    for (const nb of nbSet.get(id) ?? []) if (!visible.has(nb)) n++;
    return n;
  }

  // ── graph state ───────────────────────────────────────────────────────────

  // ── history (undo/redo of graph-mutating actions) ────────────────────────

  const HISTORY_MAX = 50;
  let undoStack = [];
  let redoStack = [];

  function snapshot() {
    return {
      levels: [...levels],
      visible: [...visible],
      expanded: [...expanded],
      manual: [...manual],
      focusId,
      spacing,
    };
  }

  /** Record the given (or current) state as undoable; clears the redo branch. */
  function pushHistory(snap) {
    undoStack.push(snap ?? snapshot());
    if (undoStack.length > HISTORY_MAX) undoStack.shift();
    redoStack = [];
    updateHistoryButtons();
  }

  function restore(s) {
    const alive = (id) => nodeById.has(id);
    levels = new Map(s.levels.filter(([id]) => alive(id)));
    visible = new Set(s.visible.filter(alive));
    expanded = new Set(s.expanded.filter(alive));
    manual = new Map(s.manual.filter(([id]) => alive(id)));
    focusId = alive(s.focusId) ? s.focusId : root;
    spacing = s.spacing;
    layout();
    render();
    updateHistoryButtons();
  }

  function historyBack() {
    if (!undoStack.length) return;
    redoStack.push(snapshot());
    restore(undoStack.pop());
  }

  function historyForward() {
    if (!redoStack.length) return;
    undoStack.push(snapshot());
    restore(redoStack.pop());
  }

  function clearHistory() {
    undoStack = [];
    redoStack = [];
    updateHistoryButtons();
  }

  function updateHistoryButtons() {
    byId('histBack').disabled = !undoStack.length;
    byId('histFwd').disabled = !redoStack.length;
  }

  /** Collapse everything and re-root the canvas at `target`. */
  function resetTo(target, opts) {
    if (target === undefined || !nodeById.has(target)) target = root;
    if (target === undefined) return;
    manual = new Map();
    levels = new Map([[target, 0]]);
    visible = new Set([target]);
    expanded = new Set();
    selection = new Set();
    focusId = target;
    expand(target);
    layout();
    render();
    if (opts && opts.keepScale) {
      centerOn(target); // keep the user's zoom, just centre the new root
    } else {
      fit();
    }
    setActive([...activeIds]); // re-apply highlight classes after re-render
  }

  function expand(id) {
    const lvl = levels.get(id) ?? 0;
    for (const e of adjOut.get(id) ?? []) {
      if (!visible.has(e.to)) {
        levels.set(e.to, lvl >= 0 ? lvl + 1 : lvl - 1);
        visible.add(e.to);
      }
    }
    for (const e of adjIn.get(id) ?? []) {
      if (!visible.has(e.from)) {
        levels.set(e.from, lvl >= 0 ? (lvl === 0 ? -1 : lvl + 1) : lvl - 1);
        visible.add(e.from);
      }
    }
    expanded.add(id);
    if (autoArrange) arrange();
  }

  /** True for edges that go "back" in the stack — they must not drive layering. */
  function isLayoutBack(e) {
    return !!e.synthetic || backLabels.has(e.label);
  }

  /**
   * Re-layer the visible nodes around the current focus node: BFS from it,
   * then relaxation passes that push each forward edge's target one level
   * past its source. Back edges (goBack/pop/popTo/synthetic) pull their
   * target to the left instead, so "where you came from" sits before you.
   */
  function arrange() {
    const start = focusId !== undefined && visible.has(focusId) ? focusId : root;
    if (start === undefined) return;
    const lvl = new Map([[start, 0]]);
    const queue = [start];
    while (queue.length) {
      const u = queue.shift();
      const lu = lvl.get(u);
      for (const e of adjOut.get(u) ?? []) {
        if (!visible.has(e.to) || lvl.has(e.to) || e.to === u) continue;
        lvl.set(e.to, isLayoutBack(e) ? lu - 1 : lu + 1);
        queue.push(e.to);
      }
      for (const e of adjIn.get(u) ?? []) {
        if (!visible.has(e.from) || lvl.has(e.from) || e.from === u) continue;
        lvl.set(e.from, isLayoutBack(e) ? lu + 1 : lu - 1);
        queue.push(e.from);
      }
    }
    for (const id of visible) if (!lvl.has(id)) lvl.set(id, levels.get(id) ?? 1);

    for (let pass = 0; pass < 4; pass++) {
      let changed = false;
      for (const id of visible) {
        for (const e of adjOut.get(id) ?? []) {
          if (!visible.has(e.to) || isLayoutBack(e) || e.to === id) continue;
          const a = lvl.get(id);
          const b = lvl.get(e.to);
          if (b > a) continue; // already flows forward
          if (e.to !== start && a >= 0 && b >= 0 && a < MAX_LEVEL) {
            lvl.set(e.to, a + 1);
            changed = true;
          } else if (id !== start && a < 0 && b <= 0 && b > -MAX_LEVEL) {
            lvl.set(id, b - 1);
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
    levels = lvl;
  }

  // ── layout ────────────────────────────────────────────────────────────────

  function labelFor(id) {
    return id.length > MAX_LABEL ? id.slice(0, MAX_LABEL - 1) + '…' : id;
  }

  function nodeWidth(id) {
    return Math.max(110, labelFor(id).length * CHAR_W + 32);
  }

  function layout() {
    pos = new Map();
    const horiz = orientation === 'horizontal';

    /** @type {Map<number, string[]>} */
    const byLevel = new Map();
    for (const id of visible) {
      const lvl = levels.get(id) ?? 0;
      if (!byLevel.has(lvl)) byLevel.set(lvl, []);
      byLevel.get(lvl).push(id);
    }
    const sortedLevels = [...byLevel.keys()].sort((a, b) => Math.abs(a) - Math.abs(b) || a - b);
    const allLvls = [...byLevel.keys()].sort((a, b) => a - b);

    // main-axis position per level
    const levelMain = new Map();
    levelMain.set(0, 0);
    if (horiz) {
      const hGap = H_GAP * spacing;
      const maxW = new Map();
      for (const [lvl, ids] of byLevel) maxW.set(lvl, Math.max(...ids.map(nodeWidth)));
      for (const lvl of allLvls.filter((l) => l > 0)) {
        const prev = levelMain.has(lvl - 1) ? lvl - 1 : 0;
        levelMain.set(lvl, (levelMain.get(prev) ?? 0) + (maxW.get(prev) ?? 110) / 2 + hGap + (maxW.get(lvl) ?? 110) / 2);
      }
      for (const lvl of allLvls.filter((l) => l < 0).sort((a, b) => b - a)) {
        const prev = levelMain.has(lvl + 1) ? lvl + 1 : 0;
        levelMain.set(lvl, (levelMain.get(prev) ?? 0) - (maxW.get(prev) ?? 110) / 2 - hGap - (maxW.get(lvl) ?? 110) / 2);
      }
    } else {
      const vGap = NODE_H + 92 * spacing;
      for (const lvl of allLvls) levelMain.set(lvl, lvl * vGap);
    }

    // cross-axis positions with barycenter ordering against placed neighbors
    const crossOf = new Map();
    for (const lvl of sortedLevels) {
      const ids = byLevel.get(lvl);
      if (lvl !== 0) {
        ids.sort((a, b) => bary(a) - bary(b) || a.localeCompare(b));
      }
      if (horiz) {
        const vGap = V_SPACE * spacing;
        ids.forEach((id, i) => {
          const cross = (i - (ids.length - 1) / 2) * vGap;
          crossOf.set(id, cross);
          pos.set(id, { x: levelMain.get(lvl) ?? 0, y: cross, w: nodeWidth(id), h: NODE_H });
        });
      } else {
        const gap = 36 * spacing;
        const widths = ids.map(nodeWidth);
        const total = widths.reduce((s, w) => s + w, 0) + gap * (ids.length - 1);
        let cursor = -total / 2;
        ids.forEach((id, i) => {
          const cross = cursor + widths[i] / 2;
          cursor += widths[i] + gap;
          crossOf.set(id, cross);
          pos.set(id, { x: cross, y: levelMain.get(lvl) ?? 0, w: widths[i], h: NODE_H });
        });
      }
    }

    // user-dragged nodes stay where they were put
    for (const [id, p] of manual) {
      const r = pos.get(id);
      if (r) {
        r.x = p.x;
        r.y = p.y;
      }
    }

    function bary(id) {
      let sum = 0;
      let n = 0;
      for (const nb of nbSet.get(id) ?? []) {
        if (crossOf.has(nb)) {
          sum += crossOf.get(nb);
          n++;
        }
      }
      return n ? sum / n : 0;
    }
  }

  // ── rendering ─────────────────────────────────────────────────────────────

  function el(tag, attrs, parent) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, String(v));
    if (parent) parent.appendChild(node);
    return node;
  }

  let raf = 0;
  function scheduleRender() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      render();
    });
  }

  /** Straight segments already drawn this render pass (for crossing hops). */
  let placedSegs = [];

  function render() {
    svg.innerHTML = '';
    placedSegs = [];
    const defs = el('defs', {}, svg);
    for (const variant of ['', 'focus', 'selected', 'dim']) {
      const marker = el('marker', {
        id: 'arrow' + (variant ? '-' + variant : ''), viewBox: '0 0 10 10', refX: 9, refY: 5,
        markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse',
      }, defs);
      el('path', {
        d: 'M 0 1 L 9 5 L 0 9',
        class: 'arrowhead' + (variant ? ' arrowhead-' + variant : ''),
      }, marker);
    }

    const g = el('g', { id: 'world' }, svg);
    applyView(g);

    const edgesG = el('g', {}, g);
    const nodesG = el('g', {}, g);

    const pairIndex = new Map();
    for (const id of visible) {
      for (const e of adjOut.get(id) ?? []) {
        if (!visible.has(e.to)) continue;
        const key = e.from < e.to ? e.from + '␟' + e.to : e.to + '␟' + e.from;
        const list = pairIndex.get(key) || [];
        list.push(e);
        pairIndex.set(key, list);
      }
    }

    for (const [, list] of pairIndex) {
      list.forEach((e, i) => drawEdge(edgesG, e, i, list.length));
    }
    for (const id of visible) drawNode(nodesG, id);
  }

  function anchor(rect, side, offset) {
    if (side === 'right') return { x: rect.x + rect.w / 2, y: rect.y + offset };
    if (side === 'left') return { x: rect.x - rect.w / 2, y: rect.y + offset };
    if (side === 'top') return { x: rect.x + offset, y: rect.y - rect.h / 2 };
    return { x: rect.x + offset, y: rect.y + rect.h / 2 };
  }

  function drawEdge(parent, e, index, siblings) {
    const s = pos.get(e.from);
    const t = pos.get(e.to);
    if (!s || !t) return;

    // Edge visibility & emphasis:
    //  - "Focused arrows only" hides edges not touching the focus node
    //  - a multi-selection (≥2 nodes) reveals edges between selected nodes in
    //    an accent colour and dims everything else
    if (!showBackEdges && e.synthetic) return;
    const touchesFocus = e.from === focusId || e.to === focusId;
    const bothSelected = selection.size >= 2 && selection.has(e.from) && selection.has(e.to);
    if (focusedEdgesOnly && !touchesFocus && !bothSelected) return;
    let variant = '';
    if (selection.size >= 2) variant = bothSelected ? 'selected' : 'dim';
    else if (touchesFocus) variant = 'focus';

    const horiz = orientation === 'horizontal';
    const fan = (index - (siblings - 1) / 2) * 16; // fan for parallel edges
    const sMain = horiz ? s.x : s.y;
    const tMain = horiz ? t.x : t.y;

    let d = '';
    let mid;

    if (Math.abs(tMain - sMain) > 1) {
      const forward = tMain > sMain;
      const outSide = horiz ? (forward ? 'right' : 'left') : forward ? 'bottom' : 'top';
      const inSide = horiz ? (forward ? 'left' : 'right') : forward ? 'top' : 'bottom';
      const p0 = anchor(s, outSide, fan);
      const p1 = anchor(t, inSide, fan);
      if (arrowStyle === 'curved') {
        const c1 = horiz
          ? { x: p0.x + (p1.x - p0.x) / 2, y: p0.y }
          : { x: p0.x, y: p0.y + (p1.y - p0.y) / 2 };
        const c2 = horiz
          ? { x: p1.x - (p1.x - p0.x) / 2, y: p1.y }
          : { x: p1.x, y: p1.y - (p1.y - p0.y) / 2 };
        d = `M ${p0.x} ${p0.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p1.x} ${p1.y}`;
        mid = cubicMid(p0, c1, c2, p1);
      } else {
        let pts;
        if (arrowStyle === 'elbow') {
          if (horiz) {
            const mx = p0.x + (p1.x - p0.x) / 2;
            pts = [p0, { x: mx, y: p0.y }, { x: mx, y: p1.y }, p1];
            mid = { x: mx, y: (p0.y + p1.y) / 2 };
          } else {
            const my = p0.y + (p1.y - p0.y) / 2;
            pts = [p0, { x: p0.x, y: my }, { x: p1.x, y: my }, p1];
            mid = { x: (p0.x + p1.x) / 2, y: my };
          }
        } else {
          pts = [p0, p1];
          mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
        }
        d = buildPath(pts, arrowStyle === 'elbow' ? CORNER_R : 0);
      }
    } else {
      // same level: loop out on the far side (below / right)
      const side = horiz ? 'bottom' : 'right';
      const p0 = anchor(s, side, 0);
      const p1 = anchor(t, side, 0);
      const drop = Math.max(s.h, t.h) + 36 + Math.abs(fan);
      let c1, c2;
      if (horiz) {
        const yOut = Math.max(p0.y, p1.y) + drop;
        c1 = { x: p0.x - 40, y: yOut };
        c2 = { x: p1.x + 40, y: yOut };
      } else {
        const xOut = Math.max(p0.x, p1.x) + drop + Math.max(s.w, t.w) / 2;
        c1 = { x: xOut, y: p0.y - 40 };
        c2 = { x: xOut, y: p1.y + 40 };
      }
      d = `M ${p0.x} ${p0.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p1.x} ${p1.y}`;
      mid = cubicMid(p0, c1, c2, p1);
    }

    const cls =
      'edge' + (e.synthetic ? ' synthetic' : '') + (variant ? ' edge-' + variant : '');
    const markerId = 'arrow' + (variant ? '-' + variant : '');
    el('path', { d, class: cls, 'marker-end': `url(#${markerId})` }, parent);

    const attrs = {
      x: mid.x,
      y: mid.y - 6,
      class: 'edge-label' + (variant ? ' label-' + variant : ''),
    };
    if (e.file) {
      attrs.class += ' clickable';
      attrs['data-file'] = e.file;
      attrs['data-line'] = e.line ?? 0;
    }
    const label = el('text', attrs, parent);
    label.textContent = e.label;
    const title = el('title', {}, label);
    title.textContent = `${e.from} → ${e.to} (${e.label})` + (e.file ? '\nclick to open call site' : '');
  }

  /**
   * Build a path along a polyline with rounded corners and, when enabled,
   * small arcs (hops) where segments cross previously drawn edges.
   */
  function buildPath(pts, cornerR) {
    const useHops = crossingArcs;
    const parts = [`M ${pts[0].x} ${pts[0].y}`];
    let cur = pts[0];
    const ownSegs = [];

    for (let i = 1; i < pts.length; i++) {
      const target = pts[i];
      const isCorner = i < pts.length - 1;
      const dx = target.x - cur.x;
      const dy = target.y - cur.y;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len;
      const uy = dy / len;

      let r = 0;
      if (isCorner && cornerR > 0) {
        const next = pts[i + 1];
        const nlen = Math.hypot(next.x - target.x, next.y - target.y) || 1;
        r = Math.min(cornerR, len / 2, nlen / 2);
      }
      const end = { x: target.x - ux * r, y: target.y - uy * r };

      if (useHops) {
        const hops = [];
        for (const seg of placedSegs) {
          const hit = segIntersect(cur, end, seg.a, seg.b);
          if (hit) hops.push(hit);
          if (hops.length >= 8) break; // dense areas: stop decorating
        }
        hops.sort((a, b) => a.t - b.t);
        let last = -1;
        for (const h of hops) {
          const along = h.t * len;
          if (along < HOP_R + 2 || along > len - HOP_R - 2 || along - last < HOP_R * 2) continue;
          last = along;
          parts.push(`L ${h.x - ux * HOP_R} ${h.y - uy * HOP_R}`);
          parts.push(`A ${HOP_R} ${HOP_R} 0 0 1 ${h.x + ux * HOP_R} ${h.y + uy * HOP_R}`);
        }
      }
      parts.push(`L ${end.x} ${end.y}`);
      ownSegs.push({ a: cur, b: end });

      if (isCorner && r > 0) {
        const next = pts[i + 1];
        const nlen = Math.hypot(next.x - target.x, next.y - target.y) || 1;
        const start = {
          x: target.x + ((next.x - target.x) / nlen) * r,
          y: target.y + ((next.y - target.y) / nlen) * r,
        };
        parts.push(`Q ${target.x} ${target.y} ${start.x} ${start.y}`);
        cur = start;
      } else {
        cur = target;
      }
    }
    placedSegs.push(...ownSegs);
    return parts.join(' ');
  }

  function segIntersect(a1, a2, b1, b2) {
    const d1x = a2.x - a1.x;
    const d1y = a2.y - a1.y;
    const d2x = b2.x - b1.x;
    const d2y = b2.y - b1.y;
    const den = d1x * d2y - d1y * d2x;
    if (Math.abs(den) < 1e-9) return null;
    const t = ((b1.x - a1.x) * d2y - (b1.y - a1.y) * d2x) / den;
    const u = ((b1.x - a1.x) * d1y - (b1.y - a1.y) * d1x) / den;
    if (t <= 0.03 || t >= 0.97 || u <= 0.03 || u >= 0.97) return null;
    return { x: a1.x + t * d1x, y: a1.y + t * d1y, t };
  }

  function cubicMid(p0, c1, c2, p1) {
    return {
      x: (p0.x + 3 * c1.x + 3 * c2.x + p1.x) / 8,
      y: (p0.y + 3 * c1.y + 3 * c2.y + p1.y) / 8,
    };
  }

  function drawNode(parent, id) {
    const r = pos.get(id);
    if (!r) return;
    const meta = nodeById.get(id) || {};
    const hidden = hiddenNeighborCount(id);

    const unresolved = !meta.pseudo && !meta.file;
    const gN = el('g', {
      class:
        'node' +
        (id === focusId ? ' root' : '') +
        (activeIds.has(id) ? ' active' : '') +
        (selection.has(id) ? ' selected' : '') +
        (meta.pseudo ? ' pseudo' : '') +
        (unresolved ? ' unresolved' : '') +
        (hidden > 0 ? ' expandable' : ''),
      'data-id': id,
      transform: `translate(${r.x - r.w / 2}, ${r.y - r.h / 2})`,
    }, parent);

    el('rect', { width: r.w, height: r.h, rx: 12, class: 'node-box' }, gN);
    const text = el('text', { x: r.w / 2, y: r.h / 2 + 4, class: 'node-label' }, gN);
    text.textContent = labelFor(id);

    if (hidden > 0) {
      const badge = el('g', { class: 'badge', transform: `translate(${r.w - 2}, 2)` }, gN);
      el('circle', { r: hidden > 99 ? 13 : 9 }, badge);
      const bt = el('text', { y: 3.5 }, badge);
      bt.textContent = hidden > 999 ? '999+' : String(hidden);
    }

    const title = el('title', {}, gN);
    title.textContent =
      id +
      (meta.file ? `\n${meta.file}` : '') +
      (unresolved
        ? '\n⚠ no screen registration found for this navigation target —\nif it is a real screen, add a flowLens.screenPatterns entry'
        : '') +
      (hidden > 0 ? `\n${hidden} hidden connection${hidden > 1 ? 's' : ''} — click to expand` : '') +
      '\n⌥+click or F = focus · ⇧+click = select' +
      (meta.file ? ' · ⌘/ctrl+click = open file' : '');
  }

  function setActive(ids) {
    activeIds = new Set(ids || []);
    for (const n of svg.querySelectorAll('.node')) {
      n.classList.toggle('active', activeIds.has(n.getAttribute('data-id')));
    }
  }

  // ── pan / zoom / drag ────────────────────────────────────────────────────

  function applyView(g) {
    (g || byId('world'))?.setAttribute(
      'transform',
      `translate(${view.x}, ${view.y}) scale(${view.scale})`
    );
  }

  function fit() {
    if (!pos.size) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const r of pos.values()) {
      minX = Math.min(minX, r.x - r.w / 2);
      maxX = Math.max(maxX, r.x + r.w / 2);
      minY = Math.min(minY, r.y - r.h / 2 - 40);
      maxY = Math.max(maxY, r.y + r.h / 2 + 60);
    }
    const vw = svg.clientWidth, vh = svg.clientHeight;
    const pad = 40;
    const scale = Math.min(1.4, (vw - pad * 2) / (maxX - minX || 1), (vh - pad * 2) / (maxY - minY || 1));
    view.scale = Math.max(0.15, scale);
    view.x = vw / 2 - ((minX + maxX) / 2) * view.scale;
    view.y = vh / 2 - ((minY + maxY) / 2) * view.scale;
    applyView();
  }

  /** Pan (keeping the current zoom) so the node sits in the viewport centre. */
  function centerOn(id) {
    const r = pos.get(id);
    if (!r) return;
    view.x = svg.clientWidth / 2 - r.x * view.scale;
    view.y = svg.clientHeight / 2 - r.y * view.scale;
    applyView();
  }

  /**
   * One pointer state machine for pan, node-drag, and click, because
   * setPointerCapture retargets events to the svg — per-element click
   * listeners silently stop firing (the cause of "dead" clicks).
   */
  let pointer = null;

  svg.addEventListener('pointerdown', (ev) => {
    // Left button only: capturing on right-click retargets the contextmenu
    // event to the svg, which killed the node context menu.
    if (ev.button !== 0) return;
    const target = /** @type {Element} */ (ev.target);
    const nodeEl = target.closest ? target.closest('.node') : null;
    if (nodeEl) {
      const id = nodeEl.getAttribute('data-id');
      const r = pos.get(id);
      if (!r) return;
      pointer = { mode: 'node', id, startX: ev.clientX, startY: ev.clientY, baseX: r.x, baseY: r.y, moved: false, target, preDrag: snapshot() };
    } else {
      pointer = { mode: 'pan', startX: ev.clientX, startY: ev.clientY, baseX: view.x, baseY: view.y, moved: false, target };
    }
    svg.setPointerCapture(ev.pointerId);
  });

  svg.addEventListener('pointermove', (ev) => {
    if (!pointer) return;
    const dx = ev.clientX - pointer.startX;
    const dy = ev.clientY - pointer.startY;
    if (!pointer.moved && Math.hypot(dx, dy) < CLICK_SLOP) return;
    pointer.moved = true;
    if (pointer.mode === 'pan') {
      view.x = pointer.baseX + dx;
      view.y = pointer.baseY + dy;
      applyView();
    } else {
      const r = pos.get(pointer.id);
      if (!r) return;
      r.x = pointer.baseX + dx / view.scale;
      r.y = pointer.baseY + dy / view.scale;
      manual.set(pointer.id, { x: r.x, y: r.y });
      scheduleRender();
    }
  });

  function endPointer(ev) {
    if (!pointer) return;
    const p = pointer;
    pointer = null;
    if (p.moved || ev.type === 'pointercancel') {
      // a completed node drag is an undoable action
      if (p.mode === 'node' && p.moved && p.preDrag) pushHistory(p.preDrag);
      return;
    }

    // A press without movement is a click — dispatch by what was pressed.
    const nodeEl = p.target.closest ? p.target.closest('.node') : null;
    if (nodeEl) {
      const id = nodeEl.getAttribute('data-id');
      const meta = nodeById.get(id) || {};
      if (ev.shiftKey) {
        // multi-select: reveal connections between selected nodes.
        // No re-arrangement — selection is purely a rendering overlay.
        if (selection.has(id)) selection.delete(id);
        else selection.add(id);
        render();
        return;
      }
      if (ev.altKey) {
        focusOnNode(id);
        return;
      }
      if ((ev.metaKey || ev.ctrlKey) && meta.file) {
        // Opening a file is the moment focus mode would yank the canvas —
        // the user is leaving the graph on purpose, so stand down.
        disableFocusMode('you opened a file');
        setActive([id]); // optimistic; the extension confirms via 'active'
        vscode.postMessage({ type: 'open', file: meta.file });
        return;
      }
      if (hiddenNeighborCount(id) > 0) {
        pushHistory();
        // Expanding re-centres the *arrangement* on this node (back edges
        // resolve left, forward edges right). Anchor it: shift the view by
        // the node's re-arrangement delta so IT stays put on screen and the
        // rest of the graph moves around it.
        const before = pos.get(id);
        focusId = id;
        // Sticky highlight: the expanded node keeps the blue outline until
        // the user switches to a different active file.
        activeIds = new Set([id]);
        expand(id);
        layout();
        const after = pos.get(id);
        if (before && after) {
          view.x += (before.x - after.x) * view.scale;
          view.y += (before.y - after.y) * view.scale;
        }
        render();
      }
      return;
    }
    const labelEl = p.target.closest ? p.target.closest('.edge-label.clickable') : null;
    if (labelEl) {
      disableFocusMode('you opened a call site');
      vscode.postMessage({
        type: 'open',
        file: labelEl.getAttribute('data-file'),
        line: Number(labelEl.getAttribute('data-line')) || 0,
      });
      return;
    }
    // plain click on empty canvas clears the multi-selection
    if (selection.size) {
      selection = new Set();
      render();
    }
  }
  svg.addEventListener('pointerup', endPointer);
  svg.addEventListener('pointercancel', endPointer);

  /** Node currently under the pointer, for keyboard shortcuts. */
  let hoverId;
  svg.addEventListener('pointerover', (ev) => {
    const n = /** @type {Element} */ (ev.target).closest?.('.node');
    hoverId = n ? n.getAttribute('data-id') : undefined;
  });
  svg.addEventListener('pointerleave', () => (hoverId = undefined));

  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && selection.size) {
      selection = new Set();
      render();
      return;
    }
    // F while hovering a node = focus on it (same as ⌥+click / right-click menu)
    if ((ev.key === 'f' || ev.key === 'F') && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      if (hoverId && uiState === 'graph') focusOnNode(hoverId);
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && (ev.key === 'z' || ev.key === 'Z')) {
      ev.preventDefault();
      if (ev.shiftKey) historyForward();
      else historyBack();
    }
  });

  function focusOnNode(id) {
    closeMenus();
    pushHistory();
    resetTo(id);
  }

  let snackTimer;
  function showSnack(msg) {
    const el = byId('snackbar');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(snackTimer);
    snackTimer = setTimeout(() => el.classList.remove('show'), 3500);
  }

  function disableFocusMode(reason) {
    if (!focusMode) return;
    focusMode = false;
    persist('focusMode', false);
    syncControls();
    showSnack(`Focus mode turned off — ${reason}. Click ◎ to re-enable.`);
  }

  function zoomBy(factor, cx, cy) {
    const next = Math.min(3, Math.max(0.1, view.scale * factor));
    const k = next / view.scale;
    view.x = cx - (cx - view.x) * k;
    view.y = cy - (cy - view.y) * k;
    view.scale = next;
    applyView();
  }

  svg.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    // Figma-style trackpad scheme: pinch zooms, two-finger scroll pans.
    // Browsers deliver pinch as wheel+ctrlKey; ⌘/Ctrl+scroll zooms for mice.
    const scale = ev.deltaMode === 1 ? 16 : 1; // line-mode wheels
    if (ev.ctrlKey || ev.metaKey) {
      // Exponential in the gesture delta so zoom speed tracks the gesture.
      const factor = Math.exp(-ev.deltaY * scale * 0.01);
      zoomBy(factor, ev.clientX, ev.clientY);
    } else {
      view.x -= ev.deltaX * scale;
      view.y -= ev.deltaY * scale;
      applyView();
    }
  }, { passive: false });

  // ── floating panels: drag + dock to any side ─────────────────────────────

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const persisted = (vscode.getState && vscode.getState()) || {};
  const docks = persisted.docks || {};
  const panelDefs = [
    { key: 'view', el: byId('panelView'), def: { side: 'top', along: 0.15 } },
    { key: 'arrange', el: byId('panelArrange'), def: { side: 'top', along: 0.55 } },
    { key: 'zoom', el: byId('panelZoom'), def: { side: 'top', along: 0.88 } },
  ];

  function saveState() {
    if (vscode.setState) vscode.setState({ docks });
  }

  function positionPanel(p) {
    const dock = docks[p.key] || p.def;
    const vert = dock.side === 'left' || dock.side === 'right';
    p.el.classList.toggle('vert', vert);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = p.el.offsetWidth;
    const h = p.el.offsetHeight;
    if (vert) {
      p.el.style.top = clamp(dock.along * vh - h / 2, 8, Math.max(8, vh - h - 8)) + 'px';
      p.el.style.left = (dock.side === 'left' ? 8 : Math.max(8, vw - w - 8)) + 'px';
    } else {
      p.el.style.left = clamp(dock.along * vw - w / 2, 8, Math.max(8, vw - w - 8)) + 'px';
      p.el.style.top = (dock.side === 'top' ? 8 : Math.max(8, vh - h - 8)) + 'px';
    }
  }

  function positionPanels() {
    for (const p of panelDefs) positionPanel(p);
    // Narrow viewports clamp pills toward the edge start — cascade same-side
    // pills so they never overlap.
    const bySide = {};
    for (const p of panelDefs) {
      const side = (docks[p.key] || p.def).side;
      (bySide[side] ??= []).push(p);
    }
    for (const side of Object.keys(bySide)) {
      const vert = side === 'left' || side === 'right';
      const list = bySide[side].sort((a, b) =>
        vert ? a.el.offsetTop - b.el.offsetTop : a.el.offsetLeft - b.el.offsetLeft
      );
      let cursor = 8;
      for (const p of list) {
        const start = vert ? p.el.offsetTop : p.el.offsetLeft;
        const shifted = Math.max(start, cursor);
        if (shifted !== start) {
          if (vert) p.el.style.top = shifted + 'px';
          else p.el.style.left = shifted + 'px';
        }
        cursor = shifted + (vert ? p.el.offsetHeight : p.el.offsetWidth) + 8;
      }
    }
  }

  for (const p of panelDefs) {
    const handle = p.el.querySelector('.handle');
    handle.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      try {
        handle.setPointerCapture(ev.pointerId);
      } catch {
        // synthetic pointers can't be captured — window listeners cover it
      }
      const rect = p.el.getBoundingClientRect();
      const grabX = ev.clientX - rect.left;
      const grabY = ev.clientY - rect.top;
      const move = (e) => {
        p.el.style.left = e.clientX - grabX + 'px';
        p.el.style.top = e.clientY - grabY + 'px';
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        const r = p.el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const dists = [['top', cy], ['bottom', vh - cy], ['left', cx], ['right', vw - cx]];
        dists.sort((a, b) => a[1] - b[1]);
        const side = dists[0][0];
        const along = side === 'left' || side === 'right' ? clamp(cy / vh, 0.05, 0.95) : clamp(cx / vw, 0.05, 0.95);
        docks[p.key] = { side, along };
        positionPanel(p);
        saveState();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
  }

  // ── menus ─────────────────────────────────────────────────────────────────

  const viewMenu = byId('viewMenu');
  const nodeMenu = byId('nodeMenu');
  /** Node id the context menu was opened on. */
  let ctxNodeId;

  function openMenu(menu, anchorBtn) {
    closeMenus();
    menu.hidden = false;
    const a = anchorBtn.getBoundingClientRect();
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = clamp(a.left, 8, Math.max(8, vw - mw - 8));
    let top = a.bottom + 6;
    if (top + mh > vh - 8) top = Math.max(8, a.top - mh - 6);
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
  }

  function closeMenus() {
    viewMenu.hidden = true;
    nodeMenu.hidden = true;
  }

  document.addEventListener('pointerdown', (ev) => {
    const t = /** @type {Element} */ (ev.target);
    if (t.closest && (t.closest('.menu') || t.closest('#viewBtn'))) return;
    closeMenus();
  }, true);

  byId('viewBtn').addEventListener('click', () => {
    if (viewMenu.hidden) openMenu(viewMenu, byId('viewBtn'));
    else closeMenus();
  });

  // right-click a node → context menu (Focus on this node / Open file)
  svg.addEventListener('contextmenu', (ev) => {
    const target = /** @type {Element} */ (ev.target);
    const nodeEl = target.closest ? target.closest('.node') : null;
    if (!nodeEl) return;
    ev.preventDefault();
    ctxNodeId = nodeEl.getAttribute('data-id');
    const meta = nodeById.get(ctxNodeId) || {};
    byId('ctxOpen').style.display = meta.file ? 'block' : 'none';
    closeMenus();
    nodeMenu.hidden = false;
    const mw = nodeMenu.offsetWidth;
    const mh = nodeMenu.offsetHeight;
    nodeMenu.style.left = clamp(ev.clientX, 8, Math.max(8, window.innerWidth - mw - 8)) + 'px';
    nodeMenu.style.top = clamp(ev.clientY, 8, Math.max(8, window.innerHeight - mh - 8)) + 'px';
  });

  byId('ctxFocus').addEventListener('click', () => {
    if (ctxNodeId === undefined) return;
    focusOnNode(ctxNodeId);
  });
  byId('ctxOpen').addEventListener('click', () => {
    closeMenus();
    const meta = nodeById.get(ctxNodeId) || {};
    if (meta.file) vscode.postMessage({ type: 'open', file: meta.file });
  });

  // ── controls ──────────────────────────────────────────────────────────────

  function persist(key, value) {
    vscode.postMessage({ type: 'setSetting', key, value });
  }

  function syncControls() {
    for (const b of byId('segArrow').querySelectorAll('button')) {
      b.classList.toggle('on', b.getAttribute('data-v') === arrowStyle);
    }
    for (const b of byId('segOrient').querySelectorAll('button')) {
      b.classList.toggle('on', b.getAttribute('data-v') === orientation);
    }
    /** @type {HTMLInputElement} */ (byId('optArcs')).checked = crossingArcs;
    /** @type {HTMLInputElement} */ (byId('optAuto')).checked = autoArrange;
    /** @type {HTMLInputElement} */ (byId('optFocusEdges')).checked = focusedEdgesOnly;
    /** @type {HTMLInputElement} */ (byId('optBackEdges')).checked = showBackEdges;
    byId('focusBtn').classList.toggle('on', focusMode);
  }

  byId('segArrow').addEventListener('click', (ev) => {
    const v = /** @type {Element} */ (ev.target).getAttribute?.('data-v');
    if (!v) return;
    arrowStyle = v;
    persist('arrowStyle', v);
    syncControls();
    render();
  });
  byId('segOrient').addEventListener('click', (ev) => {
    const v = /** @type {Element} */ (ev.target).getAttribute?.('data-v');
    if (!v) return;
    orientation = v;
    persist('orientation', v);
    syncControls();
    layout();
    render();
    fit();
  });
  byId('optArcs').addEventListener('change', (ev) => {
    crossingArcs = /** @type {HTMLInputElement} */ (ev.target).checked;
    persist('crossingArcs', crossingArcs);
    render();
  });
  byId('optFocusEdges').addEventListener('change', (ev) => {
    focusedEdgesOnly = /** @type {HTMLInputElement} */ (ev.target).checked;
    persist('focusedEdges', focusedEdgesOnly);
    render();
  });
  byId('optBackEdges').addEventListener('change', (ev) => {
    showBackEdges = /** @type {HTMLInputElement} */ (ev.target).checked;
    persist('showBackEdges', showBackEdges);
    render();
  });
  byId('optAuto').addEventListener('change', (ev) => {
    autoArrange = /** @type {HTMLInputElement} */ (ev.target).checked;
    persist('autoArrange', autoArrange);
    if (autoArrange) {
      arrange();
      layout();
      render();
    }
  });
  byId('focusBtn').addEventListener('click', () => {
    focusMode = !focusMode;
    persist('focusMode', focusMode);
    syncControls();
    if (focusMode) followActive();
  });

  byId('zoomOut').addEventListener('click', () => zoomBy(1 / 1.3, svg.clientWidth / 2, svg.clientHeight / 2));
  byId('zoomIn').addEventListener('click', () => zoomBy(1.3, svg.clientWidth / 2, svg.clientHeight / 2));
  byId('gapMinus').addEventListener('click', () => setSpacing(spacing - 0.25));
  byId('gapPlus').addEventListener('click', () => setSpacing(spacing + 0.25));
  byId('fit').addEventListener('click', () => fit());
  byId('rearrange').addEventListener('click', () => {
    pushHistory();
    manual = new Map(); // dragged pins are the whole point of re-arranging
    arrange();
    layout();
    render();
    fit();
  });
  byId('histBack').addEventListener('click', () => historyBack());
  byId('histFwd').addEventListener('click', () => historyForward());
  byId('rescanItem').addEventListener('click', () => {
    closeMenus();
    vscode.postMessage({ type: 'refresh' });
  });
  byId('findFlows').addEventListener('click', () => {
    vscode.postMessage({ type: 'findFlowsFromActiveEditor' });
  });
  byId('rootPick').addEventListener('change', (ev) => {
    const id = /** @type {HTMLSelectElement} */ (ev.target).value;
    if (id) vscode.postMessage({ type: 'setRoot', id });
  });

  function fillRootPick(screens) {
    const wrap = byId('pickWrap');
    const pick = /** @type {HTMLSelectElement} */ (byId('rootPick'));
    if (!screens || !screens.length) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    pick.innerHTML = '<option value="">— choose a screen —</option>';
    for (const id of screens) {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = id;
      pick.appendChild(opt);
    }
  }

  function setSpacing(next) {
    pushHistory();
    spacing = Math.min(3, Math.max(0.5, next));
    layout();
    render();
  }

  function applySettings(settings) {
    if (!settings) return;
    arrowStyle = settings.arrowStyle || arrowStyle;
    if (typeof settings.crossingArcs === 'boolean') crossingArcs = settings.crossingArcs;
    if (typeof settings.autoArrange === 'boolean') autoArrange = settings.autoArrange;
    if (typeof settings.focusMode === 'boolean') focusMode = settings.focusMode;
    if (typeof settings.focusedEdges === 'boolean') focusedEdgesOnly = settings.focusedEdges;
    if (typeof settings.showBackEdges === 'boolean') showBackEdges = settings.showBackEdges;
    if (settings.orientation) orientation = settings.orientation;
    if (Array.isArray(settings.backFunctions)) {
      backLabels = new Set([...settings.backFunctions, 'popTo']);
    }
    syncControls();
  }

  function setUiState(state) {
    uiState = state;
    emptyEl.style.display = state === 'empty' ? 'flex' : 'none';
    statusEl.style.display = state === 'scanning' ? 'flex' : 'none';
    svg.style.display = state === 'graph' ? 'block' : 'none';
    document.body.classList.toggle('has-graph', state === 'graph');
    if (state === 'graph') positionPanels();
  }

  // ── focus mode ────────────────────────────────────────────────────────────

  /**
   * Focus mode: the canvas always shows exactly the active screen's
   * neighbourhood — switching files prunes nodes unconnected to it.
   * Keeps the zoom level the user chose.
   */
  function followActive() {
    if (uiState !== 'graph' || !activeIds.size) return;
    const id = [...activeIds][0];
    if (!nodeById.has(id)) return;
    if (id === focusId && expanded.size === 1 && expanded.has(id)) {
      centerOn(id); // already showing exactly this neighbourhood
      return;
    }
    resetTo(id, { keepScale: true });
  }

  // ── messages ──────────────────────────────────────────────────────────────

  window.addEventListener('message', (event) => {
    const msg = event.data;
    switch (msg.type) {
      case 'init': {
        graph = msg.graph;
        root = msg.root;
        buildIndex();
        clearHistory();
        applySettings(msg.settings);
        if (root === undefined) {
          setUiState('empty');
          return;
        }
        setUiState('graph');
        resetTo(root);
        break;
      }
      case 'graph': {
        // Background refresh: swap the data, keep expansion/pins/view.
        graph = msg.graph;
        buildIndex();
        applySettings(msg.settings);
        if (msg.root !== undefined) root = msg.root;
        if (root === undefined || !nodeById.has(root)) {
          setUiState('empty');
          return;
        }
        for (const id of [...visible]) {
          if (!nodeById.has(id)) {
            visible.delete(id);
            expanded.delete(id);
            manual.delete(id);
            levels.delete(id);
          }
        }
        setUiState('graph');
        if (focusId === undefined || !nodeById.has(focusId)) focusId = root;
        if (!visible.has(root) && !visible.size) {
          resetTo(focusId);
        } else {
          if (autoArrange) arrange();
          layout();
          render();
        }
        break;
      }
      case 'settings': {
        applySettings(msg.settings);
        if (uiState === 'graph' && visible.size) {
          if (autoArrange) arrange();
          layout();
          render();
        }
        break;
      }
      case 'scanning': {
        setUiState('scanning');
        break;
      }
      case 'active': {
        setActive(msg.ids);
        if (focusMode) followActive();
        break;
      }
      case 'empty': {
        applySettings(msg.settings);
        fillRootPick(msg.screens);
        setUiState('empty');
        break;
      }
    }
  });

  window.addEventListener('resize', () => {
    positionPanels();
    if (uiState === 'graph') fit();
  });

  setUiState('empty');
  vscode.postMessage({ type: 'ready' });
})();
