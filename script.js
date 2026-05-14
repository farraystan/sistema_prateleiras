'use strict';
/* ================================================
   ShelfGrid · script.js
   Sistema visual de gerenciamento de prateleiras
   ================================================ */


// ──────────────────────────────────────────────────
// CONFIGURAÇÃO DE LAYOUT
// ──────────────────────────────────────────────────

const CFG = {
  PAD:      34,       // Margem externa do SVG
  LABEL_W:  54,       // Largura da coluna de identificadores de andar
  HEADER_H: 44,       // Altura do cabeçalho de colunas
  TITLE_H:  64,       // Altura da área do título
  CELL_W:   90,       // Largura de cada célula de bloco
  CELL_H:   74,       // Altura de cada célula de bloco
  FLOORS:   'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  ZOOM_MIN: 0.1,
  ZOOM_MAX: 5,
  ZOOM_WHEEL: 0.13,   // Step do zoom via scroll
  ZOOM_BTN:   0.25,   // Step do zoom via botão
};

// Estilos visuais por estado persistente de bloco
const BS = {
  normal:      { fill: '#1b1b1b', stroke: '#2a3a42', text: '#3e5562' },
  selected:    { fill: '#051d28', stroke: '#00b4d8', text: '#00cef5' },
  highlighted: { fill: '#201800', stroke: '#c8a832', text: '#dfc050' },
  reserved:    { fill: '#200808', stroke: '#c03030', text: '#de4040' },
};


// ──────────────────────────────────────────────────
// ESTADO GLOBAL
// ──────────────────────────────────────────────────

const S = {
  // Configuração atual
  corridorNumber: 1,
  shelfNumber:    1,
  columns:        5,
  floors:         4,

  /**
   * Mapa de blocos gerados.
   * chave: código (ex: "A1") → valor: BlockData
   *
   * BlockData = {
   *   prateleira: number,
   *   andar:      string,   ("A".."Z")
   *   coluna:     number,
   *   codigo:     string,   ("A1", "B3"…)
   *   persistentState: 'normal'|'selected'|'highlighted'|'reserved',
   *   svgX: number, svgY: number, svgW: number, svgH: number
   * }
   */
  blocks: new Map(),

  // Seleção temporária ativa (para operações de estado)
  active: new Set(),

  // Modo de seleção
  selMode: 'click',   // 'click' | 'drag' | 'multi'

  // Dimensões do SVG gerado
  svgW: 0,
  svgH: 0,

  // Viewport
  zoom: 1,    // 1 = conteúdo inteiro visível, >1 = ampliado
  vbX:  0,    // viewBox origin X
  vbY:  0,    // viewBox origin Y

  // Estado de interação
  spaceDown:   false,
  panning:     false,
  panOrigin:   null,
  panVbStart:  null,

  // Drag select
  downPos:      null,   // { x, y } posição do mousedown
  downBlock:    null,   // código do bloco sob o cursor no mousedown
  dragActive:   false,  // true quando a seleção por arraste está ativa
  dragStart:    null,   // posição onde o arraste começou

  // Flags
  ready:     false,
  genTimer:  null,
};


// ──────────────────────────────────────────────────
// CACHE DE ELEMENTOS DOM
// ──────────────────────────────────────────────────

const D = {};

function cacheDOM() {
  [
    'sidebar', 'sidebarToggle', 'sbOpenBtn',
    'corridorNumber', 'shelfNumber', 'columns', 'floors', 'generateBtn',
    'modeClick', 'modeDrag', 'modeMulti',
    'areaName', 'selBadge', 'selArea', 'selInfo', 'selInfoArea', 'clearBtn',
    'zoomOut', 'zoomIn', 'zoomPct', 'zoomProg', 'fitBtn',
    'expPng', 'expSvg',
    'shelfId', 'shelfMeta',
    'statusPill', 'statusDot', 'statusTxt',
    'emptyState', 'shelfSvg', 'stage', 'dragRect',
    'tooltip',
  ].forEach(id => { D[id] = document.getElementById(id); });
}


// ──────────────────────────────────────────────────
// UTILITÁRIOS SVG
// ──────────────────────────────────────────────────

const NS = 'http://www.w3.org/2000/svg';

/** Cria elemento SVG com atributos e texto opcional */
function svgEl(tag, attrs = {}, text) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text !== undefined) e.textContent = String(text);
  return e;
}

/** Cria <g> SVG */
function svgG(attrs = {}) { return svgEl('g', attrs); }


// ──────────────────────────────────────────────────
// STATUS
// ──────────────────────────────────────────────────

function setStatus(msg, type = 'ok') {
  D.statusTxt.textContent = msg;
  D.statusPill.className = `status-pill ${type}`;
}


// ──────────────────────────────────────────────────
// VIEWPORT — ZOOM / PAN
// ──────────────────────────────────────────────────

/** Aplica vbX / vbY / zoom ao atributo viewBox do SVG */
function applyViewBox() {
  if (!S.ready) return;
  const vbW = S.svgW / S.zoom;
  const vbH = S.svgH / S.zoom;
  D.shelfSvg.setAttribute('viewBox', `${S.vbX} ${S.vbY} ${vbW} ${vbH}`);
  _updateZoomUI();
}

function _updateZoomUI() {
  const pct = Math.round(S.zoom * 100);
  D.zoomPct.textContent = `${pct}%`;
  const fill = Math.max(0, Math.min(100,
    ((S.zoom - CFG.ZOOM_MIN) / (CFG.ZOOM_MAX - CFG.ZOOM_MIN)) * 100));
  D.zoomProg.style.width = fill + '%';
}

/**
 * Converte coordenadas de tela (px) para coordenadas SVG (user units).
 * Usa getScreenCTM() que leva em conta preserveAspectRatio corretamente.
 */
function screenToSVG(sx, sy) {
  try {
    const pt = D.shelfSvg.createSVGPoint();
    pt.x = sx; pt.y = sy;
    const ctm = D.shelfSvg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    return pt.matrixTransform(ctm.inverse());
  } catch {
    return { x: 0, y: 0 };
  }
}

/**
 * Zoom para/de um ponto específico da tela.
 * O ponto sob o cursor permanece fixo após o zoom.
 */
function zoomAt(sx, sy, factor) {
  if (!S.ready) return;

  // Onde está o cursor em coords SVG ANTES do zoom
  const before = screenToSVG(sx, sy);

  const newZoom = Math.max(CFG.ZOOM_MIN, Math.min(CFG.ZOOM_MAX, S.zoom * factor));
  if (newZoom === S.zoom) return;
  S.zoom = newZoom;

  // Aplica novo viewBox temporariamente
  D.shelfSvg.setAttribute('viewBox',
    `${S.vbX} ${S.vbY} ${S.svgW / S.zoom} ${S.svgH / S.zoom}`);

  // Onde o mesmo ponto de tela está AGORA em coords SVG
  const after = screenToSVG(sx, sy);

  // Corrige vbX/vbY para que o cursor continue sobre o mesmo ponto
  S.vbX += before.x - after.x;
  S.vbY += before.y - after.y;

  applyViewBox();
}

/** Ajusta visualização para mostrar todo o conteúdo */
function fitToScreen() {
  if (!S.ready) return;
  S.zoom = 1;
  S.vbX  = 0;
  S.vbY  = 0;
  applyViewBox();
}


// ──────────────────────────────────────────────────
// GERAÇÃO DA PRATELEIRA
// ──────────────────────────────────────────────────

function generate() {
  // Lê e valida inputs
  S.corridorNumber = Math.max(1, parseInt(D.corridorNumber.value) || 1);
  S.shelfNumber    = Math.max(1, parseInt(D.shelfNumber.value) || 1);
  S.columns        = Math.max(1, Math.min(20, parseInt(D.columns.value) || 5));
  S.floors         = Math.max(1, Math.min(26, parseInt(D.floors.value) || 4));

  // Sincroniza campos
  D.corridorNumber.value = S.corridorNumber;
  D.shelfNumber.value    = S.shelfNumber;
  D.columns.value        = S.columns;
  D.floors.value         = S.floors;

  // Reseta seleção ativa
  clearActive(false);

  // Constrói SVG
  buildSVG();

  // Mostra SVG e oculta estado vazio
  S.ready = true;
  D.emptyState.style.display = 'none';
  D.shelfSvg.style.display   = 'block';
  D.shelfSvg.style.animation = 'none';
  // Força reflow para reiniciar animação
  void D.shelfSvg.offsetWidth;
  D.shelfSvg.style.animation = '';

  // Atualiza topbar
  D.shelfId.textContent   = `CORREDOR ${S.corridorNumber}  ·  PRATELEIRA ${S.shelfNumber}`;
  D.shelfMeta.textContent = `${S.columns} colunas  ×  ${S.floors} andares`;

  fitToScreen();
  updateSelUI();
  setStatus(`Prateleira ${S.shelfNumber} — pronta`);
}

/** Constrói todos os elementos SVG da prateleira */
function buildSVG() {
  const { PAD, LABEL_W, HEADER_H, TITLE_H, CELL_W, CELL_H } = CFG;
  const cols = S.columns;
  const flrs = S.floors;

  // Posição e dimensões da grade
  const gX = PAD + LABEL_W;
  const gY = PAD + TITLE_H + HEADER_H;
  const gW = cols * CELL_W;
  const gH = flrs * CELL_H;

  S.svgW = PAD + LABEL_W + gW + PAD;
  S.svgH = PAD + TITLE_H + HEADER_H + gH + PAD;

  const svg = D.shelfSvg;
  svg.innerHTML = '';
  svg.setAttribute('viewBox', `0 0 ${S.svgW} ${S.svgH}`);
  S.blocks.clear();

  // ── 1. Fundo principal ──
  svg.appendChild(svgEl('rect', {
    x: 0, y: 0, width: S.svgW, height: S.svgH,
    fill: 'var(--svgBg)'
  }));

  // ── 2. Fundo da grade ──
  svg.appendChild(svgEl('rect', {
    x: gX, y: gY, width: gW, height: gH,
    fill: 'var(--svgGridBg)', stroke: 'none'
  }));

  // ── 3. Área do título ──
  _buildTitle(svg, gX, gW, PAD, TITLE_H, cols, flrs);

  // ── 4. Cabeçalhos de coluna ──
  _buildColumnHeaders(svg, gX, PAD, TITLE_H, HEADER_H, CELL_W, cols);

  // ── 5. Linhas estruturais (grade física) ──
  _buildStructureLines(svg, gX, gY, gW, gH, CELL_W, CELL_H, cols, flrs);

  // ── 6. Labels de andar + Blocos ──
  _buildBlocks(svg, gX, gY, PAD, LABEL_W, CELL_W, CELL_H, cols, flrs);
}

function _buildTitle(svg, gX, gW, PAD, TITLE_H, cols, flrs) {
  const cx = gX + gW / 2;
  const g  = svgG();

  // Linha decorativa superior
  g.appendChild(svgEl('line', {
    x1: gX + 12, y1: PAD + 14,
    x2: gX + gW - 12, y2: PAD + 14,
    stroke: 'var(--svgDivider)', 'stroke-width': '1'
  }));

  // Título principal
  g.appendChild(svgEl('text', {
    x: cx, y: PAD + TITLE_H / 2 - 6,
    'text-anchor': 'middle', 'dominant-baseline': 'central',
    fill: 'var(--svgTitleFill)',
    'font-size': '18',
    'font-family': '"Barlow Condensed","Arial Narrow",sans-serif',
    'font-weight': '700',
    'letter-spacing': '5'
  }, `CORREDOR ${S.corridorNumber}  ·  PRATELEIRA ${S.shelfNumber}`));

  // Subtítulo dimensões
  g.appendChild(svgEl('text', {
    x: cx, y: PAD + TITLE_H / 2 + 14,
    'text-anchor': 'middle', 'dominant-baseline': 'central',
    fill: 'var(--svgSubFill)',
    'font-size': '8.5',
    'font-family': '"JetBrains Mono","Courier New",monospace',
    'letter-spacing': '3'
  }, `${cols} COLUNAS  ·  ${flrs} ANDARES`));

  // Linha divisória abaixo do título
  g.appendChild(svgEl('line', {
    x1: gX + 20, y1: PAD + TITLE_H - 8,
    x2: gX + gW - 20, y2: PAD + TITLE_H - 8,
    stroke: 'var(--svgDivider)', 'stroke-width': '1'
  }));

  svg.appendChild(g);
}

function _buildColumnHeaders(svg, gX, PAD, TITLE_H, HEADER_H, CELL_W, cols) {
  const g = svgG({ id: 'col-headers' });

  for (let c = 0; c < cols; c++) {
    const cx = gX + c * CELL_W + CELL_W / 2;
    const cy = PAD + TITLE_H + HEADER_H / 2 + 1;

    g.appendChild(svgEl('text', {
      x: cx, y: cy,
      'text-anchor': 'middle', 'dominant-baseline': 'central',
      fill: 'var(--svgLabelFill)',
      'font-size': '11',
      'font-family': '"JetBrains Mono","Courier New",monospace',
      'font-weight': '700',
      'letter-spacing': '1'
    }, String(c + 1)));

    // Tick mark
    g.appendChild(svgEl('line', {
      x1: cx, y1: PAD + TITLE_H + HEADER_H - 8,
      x2: cx, y2: PAD + TITLE_H + HEADER_H,
      stroke: 'var(--svgColDiv)', 'stroke-width': '1'
    }));
  }

  svg.appendChild(g);
}

function _buildStructureLines(svg, gX, gY, gW, gH, CELL_W, CELL_H, cols, flrs) {
  const g = svgG({ id: 'structure' });

  // ── Borda externa da grade ──
  g.appendChild(svgEl('rect', {
    x: gX, y: gY, width: gW, height: gH,
    fill: 'none', stroke: 'var(--svgDivider)', 'stroke-width': '1.5'
  }));

  // ── Prateleiras horizontais (divisores de andar) ──
  for (let f = 1; f < flrs; f++) {
    const y = gY + f * CELL_H;
    g.appendChild(svgEl('line', {
      x1: gX, y1: y, x2: gX + gW, y2: y,
      stroke: 'var(--svgFloor)', 'stroke-width': '2.5'
    }));
    // Sombra sutil da prateleira (linha mais clara acima)
    g.appendChild(svgEl('line', {
      x1: gX + 2, y1: y - 1, x2: gX + gW - 2, y2: y - 1,
      stroke: 'var(--svgFloor)', 'stroke-width': '0.5', opacity: '0.6'
    }));
  }

  // ── Divisores verticais de coluna ──
  for (let c = 1; c < cols; c++) {
    const x = gX + c * CELL_W;
    g.appendChild(svgEl('line', {
      x1: x, y1: gY, x2: x, y2: gY + gH,
      stroke: 'var(--svgColDiv)', 'stroke-width': '1'
    }));
  }

  svg.appendChild(g);
}

function _buildBlocks(svg, gX, gY, PAD, LABEL_W, CELL_W, CELL_H, cols, flrs) {
  const g = svgG({ id: 'blocks' });

  for (let f = 0; f < flrs; f++) {
    const letter = CFG.FLOORS[f];
    const midY   = gY + f * CELL_H + CELL_H / 2;

    // Label do andar (lateral esquerda) — letra + corredor
    g.appendChild(svgEl('text', {
      x: PAD + LABEL_W / 2, y: midY - 7,
      'text-anchor': 'middle', 'dominant-baseline': 'central',
      fill: 'var(--svgLabelFill)',
      'font-size': '14',
      'font-family': '"JetBrains Mono","Courier New",monospace',
      'font-weight': '700'
    }, letter));
    g.appendChild(svgEl('text', {
      x: PAD + LABEL_W / 2, y: midY + 9,
      'text-anchor': 'middle', 'dominant-baseline': 'central',
      fill: 'var(--svgColDiv)',
      'font-size': '8',
      'font-family': '"JetBrains Mono","Courier New",monospace',
      'font-weight': '500',
      'letter-spacing': '0.5'
    }, `C${S.corridorNumber}`));

    for (let c = 0; c < cols; c++) {
      const col   = c + 1;
      const code  = `${letter}${col}`;
      const bx    = gX + c * CELL_W;
      const by    = gY + f * CELL_H;

      // Registra dados do bloco no estado
      S.blocks.set(code, {
        prateleira:      S.shelfNumber,
        andar:           letter,
        coluna:          col,
        codigo:          code,
        persistentState: 'normal',
        svgX: bx, svgY: by,
        svgW: CELL_W,
        svgH: CELL_H,
      });

      g.appendChild(_makeBlockGroup(code, bx, by, CELL_W, CELL_H));
    }
  }

  svg.appendChild(g);
}

/** Cria o grupo SVG de um bloco individual */
function _makeBlockGroup(code, x, y, w, h) {
  const g = svgG({
    class:       'block-group',
    'data-code': code,
  });

  const p = 3; // padding interno
  const s = { fill: 'var(--svgCellFill)', stroke: 'var(--svgCellStroke)', text: 'var(--svgCellText)' };

  // Retângulo de fundo
  g.appendChild(svgEl('rect', {
    class:          'blk-bg',
    x:              x + p, y: y + p,
    width:          w - p * 2, height: h - p * 2,
    rx:             '2',
    fill:           s.fill,
    stroke:         s.stroke,
    'stroke-width': '1',
  }));

  // Camada de hover (branco translúcido, controlado via CSS)
  g.appendChild(svgEl('rect', {
    class:          'blk-hover',
    x:              x + p, y: y + p,
    width:          w - p * 2, height: h - p * 2,
    rx:             '2',
    fill:           'white',
    opacity:        '0',
    'pointer-events': 'none',
  }));

  // Texto do código (A1, B2, etc.)
  g.appendChild(svgEl('text', {
    class:              'blk-code',
    x:                  x + w / 2,
    y:                  y + h / 2,
    'text-anchor':      'middle',
    'dominant-baseline':'central',
    fill:               s.text,
    'font-size':        '12',
    'font-family':      '"JetBrains Mono","Courier New",monospace',
    'font-weight':      '600',
    'pointer-events':   'none',
    'letter-spacing':   '0.5',
  }, code));

  // Anel de seleção ativa (visível quando bloco está na seleção ativa)
  g.appendChild(svgEl('rect', {
    class:          'blk-ring',
    x:              x + 1, y: y + 1,
    width:          w - 2, height: h - 2,
    rx:             '3',
    fill:           'none',
    stroke:         '#00e0ff',
    'stroke-width': '2',
    opacity:        '0',
    'pointer-events': 'none',
  }));

  return g;
}


// ──────────────────────────────────────────────────
// ATUALIZAÇÃO VISUAL DE BLOCO
// ──────────────────────────────────────────────────

/** Atualiza o visual SVG de um bloco conforme estado persistente e seleção ativa */
function refreshBlock(code) {
  const b = S.blocks.get(code);
  if (!b) return;

  const g = D.shelfSvg.querySelector(`[data-code="${CSS.escape(code)}"]`);
  if (!g) return;

  const style   = BS[b.persistentState] || BS.normal;
  const isActive = S.active.has(code);

  g.querySelector('.blk-bg').setAttribute('fill',   style.fill);
  g.querySelector('.blk-bg').setAttribute('stroke', style.stroke);
  g.querySelector('.blk-code').setAttribute('fill', style.text);
  g.querySelector('.blk-ring').setAttribute('opacity', isActive ? '0.9' : '0');
}

/** Atualiza todos os blocos gerados */
function refreshAllBlocks() {
  for (const code of S.blocks.keys()) refreshBlock(code);
}


// ──────────────────────────────────────────────────
// GERENCIAMENTO DE SELEÇÃO ATIVA
// ──────────────────────────────────────────────────

function addActive(code) {
  if (!S.blocks.has(code)) return;
  S.active.add(code);
  refreshBlock(code);
}

function removeActive(code) {
  S.active.delete(code);
  refreshBlock(code);
}

function toggleActive(code) {
  S.active.has(code) ? removeActive(code) : addActive(code);
}

/** Limpa a seleção ativa. updateUI controla se atualiza o painel. */
function clearActive(updateUI = true) {
  const prev = [...S.active];
  S.active.clear();
  prev.forEach(refreshBlock);
  if (updateUI) updateSelUI();
}

/** Seleciona todos os blocos da prateleira */
function selectAll() {
  for (const code of S.blocks.keys()) {
    S.active.add(code);
    refreshBlock(code);
  }
  updateSelUI();
  setStatus(`Todos os ${S.active.size} blocos selecionados`);
}

/** Seleciona blocos que intersectam um retângulo em coordenadas SVG */
function selectInRect(rect) {
  const { x, y, w, h } = rect;
  for (const [code, b] of S.blocks) {
    const overlaps =
      b.svgX < x + w && b.svgX + b.svgW > x &&
      b.svgY < y + h && b.svgY + b.svgH > y;
    if (overlaps) addActive(code);
  }
}

/** Aplica estado persistente a todos os blocos da seleção ativa */
function applyStateToActive(state) {
  if (S.active.size === 0) {
    setStatus('Selecione ao menos um bloco primeiro', 'err');
    return;
  }
  for (const code of S.active) {
    const b = S.blocks.get(code);
    if (b) { b.persistentState = state; refreshBlock(code); }
  }
  const label = { normal:'Normal', selected:'Selecionado', highlighted:'Destaque', reserved:'Reservado' }[state] || state;
  setStatus(`"${label}" → ${S.active.size} bloco(s)`);
}

/** Atualiza o painel lateral com informações da seleção */
function updateSelUI() {
  const n = S.active.size;
  D.selBadge.textContent = String(n);

  if (n === 0) {
    D.selArea.innerHTML = '<span class="sel-empty">Nenhum bloco ativo</span>';
    D.selInfo.style.display = 'none';
  } else {
    const sorted = [...S.active].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    D.selArea.innerHTML = sorted.map(c => `<span class="chip">${c}</span>`).join('');

    D.selInfo.style.display = 'none';
  }
}


// ──────────────────────────────────────────────────
// HANDLER DE CLIQUE EM BLOCO
// ──────────────────────────────────────────────────

function handleBlockClick(code, e) {
  if (e.ctrlKey || e.metaKey || S.selMode === 'multi') {
    // Multi-select: toggle individual
    toggleActive(code);
  } else {
    // Clique simples
    if (S.active.size === 1 && S.active.has(code)) {
      // Segundo clique no mesmo bloco: deseleciona
      clearActive();
      return;
    }
    clearActive(false);
    addActive(code);
  }
  updateSelUI();
}


// ──────────────────────────────────────────────────
// PAN (Espaço + Drag ou botão do meio)
// ──────────────────────────────────────────────────

function startPan(sx, sy) {
  S.panning    = true;
  S.panOrigin  = { x: sx, y: sy };
  S.panVbStart = { x: S.vbX, y: S.vbY };
  D.stage.classList.add('panning');
}

function updatePan(sx, sy) {
  if (!S.panning) return;
  const dx = sx - S.panOrigin.x;
  const dy = sy - S.panOrigin.y;
  const r  = D.shelfSvg.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return;
  S.vbX = S.panVbStart.x - (dx / r.width)  * (S.svgW / S.zoom);
  S.vbY = S.panVbStart.y - (dy / r.height) * (S.svgH / S.zoom);
  applyViewBox();
}

function endPan() {
  S.panning = false;
  D.stage.classList.remove('panning');
  D.stage.classList.remove('grabbing');
}


// ──────────────────────────────────────────────────
// DRAG SELECT (Borracha / rubber-band)
// ──────────────────────────────────────────────────

function updateDragRect(x1, y1, x2, y2) {
  const stageR = D.stage.getBoundingClientRect();
  D.dragRect.style.display = 'block';
  D.dragRect.style.left    = Math.min(x1, x2) - stageR.left + 'px';
  D.dragRect.style.top     = Math.min(y1, y2) - stageR.top  + 'px';
  D.dragRect.style.width   = Math.abs(x2 - x1) + 'px';
  D.dragRect.style.height  = Math.abs(y2 - y1) + 'px';
}

function finalizeDragSelect(ex, ey, ctrlKey) {
  S.dragActive = false;
  D.dragRect.style.display = 'none';

  const p1 = screenToSVG(S.dragStart.x, S.dragStart.y);
  const p2 = screenToSVG(ex, ey);

  const rect = {
    x: Math.min(p1.x, p2.x),
    y: Math.min(p1.y, p2.y),
    w: Math.abs(p2.x - p1.x),
    h: Math.abs(p2.y - p1.y),
  };

  // Só processa se o retângulo tiver tamanho mínimo significativo
  if (rect.w > 5 || rect.h > 5) {
    if (!ctrlKey) clearActive(false);
    selectInRect(rect);
    updateSelUI();
    setStatus(`${S.active.size} bloco(s) selecionado(s)`);
  }
}


// ──────────────────────────────────────────────────
// TOOLTIP
// ──────────────────────────────────────────────────

let _ttTimer = null;

function showTooltip(e, b) {
  clearTimeout(_ttTimer);
  _ttTimer = setTimeout(() => {
    const parts = [
      b.codigo,
      `Corr. ${S.corridorNumber}`,
      `Prat. ${b.prateleira}`,
      `Andar ${b.andar}`,
      `Col. ${b.coluna}`,
    ];
    D.tooltip.textContent = parts.join('  ·  ');
    D.tooltip.classList.add('show');
  }, 260);
  moveTooltip(e);
}

function moveTooltip(e) {
  D.tooltip.style.left = (e.clientX + 14) + 'px';
  D.tooltip.style.top  = (e.clientY - 34) + 'px';
}

function hideTooltip() {
  clearTimeout(_ttTimer);
  D.tooltip.classList.remove('show');
}


// ──────────────────────────────────────────────────
// EXPORTAÇÃO
// ──────────────────────────────────────────────────

/** Serializa o SVG atual com estado completo para exportação */
function _buildExportSVG() {
  const clone = D.shelfSvg.cloneNode(true);

  // Garante viewBox completo para exportação (ignora zoom/pan do usuário)
  clone.setAttribute('viewBox', `0 0 ${S.svgW} ${S.svgH}`);
  clone.setAttribute('width',   String(S.svgW));
  clone.setAttribute('height',  String(S.svgH));
  clone.removeAttribute('style');

  // Embute estilo mínimo para garantir renderização autônoma
  const style = document.createElementNS(NS, 'style');
  style.textContent = [
    '.block-group { cursor: default; }',
    'text { font-smooth: always; -webkit-font-smoothing: antialiased; }',
  ].join('\n');
  clone.insertBefore(style, clone.firstChild);

  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    new XMLSerializer().serializeToString(clone);
}

function _downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

function exportSVG() {
  if (!S.ready) { setStatus('Gere uma prateleira primeiro', 'err'); return; }

  const svgStr = _buildExportSVG();
  _downloadBlob(
    new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' }),
    `prateleira-${S.shelfNumber}.svg`
  );
  setStatus('SVG exportado com sucesso');
}

function exportPNG() {
  if (!S.ready) { setStatus('Gere uma prateleira primeiro', 'err'); return; }
  setStatus('Gerando PNG...');

  const SCALE = 2; // 2x para alta resolução / retina
  const svgStr = _buildExportSVG();
  const blob   = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
  const url    = URL.createObjectURL(blob);

  const img = new Image();

  img.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width  = S.svgW * SCALE;
    canvas.height = S.svgH * SCALE;

    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // Fundo sólido (evita transparência no PNG) — respeita tema atual
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--svgBg').trim() || '#111111';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    URL.revokeObjectURL(url);

    canvas.toBlob(pngBlob => {
      if (!pngBlob) { setStatus('Erro ao gerar PNG', 'err'); return; }
      _downloadBlob(pngBlob, `prateleira-${S.shelfNumber}.png`);
      setStatus('PNG exportado com sucesso');
    }, 'image/png');
  };

  img.onerror = () => {
    setStatus('Erro ao exportar PNG', 'err');
    URL.revokeObjectURL(url);
  };

  img.src = url;
}


// ──────────────────────────────────────────────────
// ATALHOS DE TECLADO
// ──────────────────────────────────────────────────

function onKeyDown(e) {
  const isInput = ['input', 'textarea'].includes(
    document.activeElement?.tagName?.toLowerCase()
  );

  // Espaço (ativar modo pan)
  if (e.code === 'Space' && !isInput) {
    e.preventDefault();
    if (!S.spaceDown) {
      S.spaceDown = true;
      if (S.ready) D.stage.classList.add('panning');
    }
    return;
  }

  if (isInput) return;

  // Ctrl+A — selecionar todos
  if (e.ctrlKey && e.code === 'KeyA') {
    e.preventDefault();
    if (S.ready) selectAll();
    return;
  }

  switch (e.code) {
    case 'Escape':
      clearActive();
      break;

    case 'KeyF':
      fitToScreen();
      break;

    case 'Tab':
      e.preventDefault();
      D.sidebar.classList.toggle('collapsed');
      break;

    case 'Equal':
    case 'NumpadAdd': {
      e.preventDefault();
      const cx = D.stage.clientWidth / 2;
      const cy = D.stage.clientHeight / 2;
      zoomAt(cx, cy, 1 + CFG.ZOOM_BTN);
      break;
    }

    case 'Minus':
    case 'NumpadSubtract': {
      e.preventDefault();
      const cx = D.stage.clientWidth / 2;
      const cy = D.stage.clientHeight / 2;
      zoomAt(cx, cy, 1 / (1 + CFG.ZOOM_BTN));
      break;
    }
  }
}

function onKeyUp(e) {
  if (e.code === 'Space') {
    S.spaceDown = false;
    if (!S.panning) D.stage.classList.remove('panning');
  }
}


// ──────────────────────────────────────────────────
// TOGGLE SIDEBAR
// ──────────────────────────────────────────────────

function toggleSidebar() {
  D.sidebar.classList.toggle('collapsed');
}


// ──────────────────────────────────────────────────
// INICIALIZAÇÃO DE EVENTOS
// ──────────────────────────────────────────────────

function initEvents() {

  // ── Botão gerar ──
  D.generateBtn.addEventListener('click', generate);

  // ── Auto-gerar ao mudar campos (debounced) ──
  ['corridorNumber', 'shelfNumber', 'columns', 'floors'].forEach(id => {
    D[id].addEventListener('input', () => {
      clearTimeout(S.genTimer);
      if (S.ready) {
        S.genTimer = setTimeout(generate, 700);
      }
    });
    // Enter no campo também gera
    D[id].addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); generate(); }
    });
  });

  // ── Modos de seleção ──
  ['modeClick', 'modeDrag', 'modeMulti'].forEach(id => {
    D[id].addEventListener('click', () => {
      S.selMode = D[id].dataset.mode;
      document.querySelectorAll('.mtab').forEach(b => b.classList.remove('active'));
      D[id].classList.add('active');
      setStatus(`Modo: ${S.selMode}`);
    });
  });

  // Armazena data-mode nos botões
  D.modeClick.dataset.mode = 'click';
  D.modeDrag.dataset.mode  = 'drag';
  D.modeMulti.dataset.mode = 'multi';

  // ── Botões de estado de bloco ──
  document.querySelectorAll('.sbtn').forEach(btn => {
    btn.addEventListener('click', () => applyStateToActive(btn.dataset.state));
  });

  // ── Limpar seleção ──
  D.clearBtn.addEventListener('click', () => clearActive());

  // ── Zoom ──
  D.zoomIn.addEventListener('click', () => {
    if (!S.ready) return;
    const cx = D.stage.clientWidth / 2;
    const cy = D.stage.clientHeight / 2;
    zoomAt(cx, cy, 1 + CFG.ZOOM_BTN);
  });

  D.zoomOut.addEventListener('click', () => {
    if (!S.ready) return;
    const cx = D.stage.clientWidth / 2;
    const cy = D.stage.clientHeight / 2;
    zoomAt(cx, cy, 1 / (1 + CFG.ZOOM_BTN));
  });

  D.fitBtn.addEventListener('click', fitToScreen);

  // ── Scroll = zoom ──
  D.stage.addEventListener('wheel', e => {
    e.preventDefault();
    if (!S.ready) return;
    const factor = e.deltaY < 0
      ? (1 + CFG.ZOOM_WHEEL)
      : 1 / (1 + CFG.ZOOM_WHEEL);
    zoomAt(e.clientX, e.clientY, factor);
  }, { passive: false });

  // ── Exportar ──
  D.expPng.addEventListener('click', exportPNG);
  D.expSvg.addEventListener('click', exportSVG);

  // ── Sidebar toggles ──
  D.sidebarToggle.addEventListener('click', toggleSidebar);
  D.sbOpenBtn.addEventListener('click', toggleSidebar);

  // ── Interação do palco (mouse down) ──
  D.stage.addEventListener('mousedown', onStageMouseDown);

  // ── Mouse move (global para capturar fora do palco) ──
  document.addEventListener('mousemove', onDocMouseMove);

  // ── Mouse up (global) ──
  document.addEventListener('mouseup', onDocMouseUp);

  // ── Tooltip: sai do SVG ──
  D.shelfSvg.addEventListener('mouseleave', hideTooltip);

  // ── Impede menu de contexto no palco ──
  D.stage.addEventListener('contextmenu', e => e.preventDefault());

  // ── Teclado ──
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('keyup',   onKeyUp);
}


// ──────────────────────────────────────────────────
// HANDLERS DE MOUSE
// ──────────────────────────────────────────────────

function onStageMouseDown(e) {
  if (!S.ready) return;

  // Botão do meio OU Espaço pressionado → pan
  if (e.button === 1 || (S.spaceDown && e.button === 0)) {
    e.preventDefault();
    startPan(e.clientX, e.clientY);
    D.stage.classList.add('grabbing');
    return;
  }

  if (e.button !== 0) return;

  // Registra posição do mousedown e bloco sob o cursor
  S.downPos   = { x: e.clientX, y: e.clientY };
  S.downBlock = e.target.closest('[data-code]')?.dataset?.code || null;
  S.dragActive  = false;
}

function onDocMouseMove(e) {
  if (S.panning) {
    updatePan(e.clientX, e.clientY);
    return;
  }

  // Verifica se deve iniciar drag select
  if (S.downPos && !S.dragActive && !S.panning) {
    const dist = Math.hypot(e.clientX - S.downPos.x, e.clientY - S.downPos.y);
    // Inicia drag se: moveu suficiente E (modo drag OU cursor no vazio)
    const canDrag = S.selMode === 'drag' || !S.downBlock;
    if (dist > 6 && canDrag) {
      S.dragActive = true;
      S.dragStart  = { ...S.downPos };
    }
  }

  if (S.dragActive) {
    updateDragRect(S.dragStart.x, S.dragStart.y, e.clientX, e.clientY);
    return;
  }

  // Tooltip
  if (S.ready && !S.panning) {
    const blockEl = e.target.closest('[data-code]');
    if (blockEl) {
      const block = S.blocks.get(blockEl.dataset.code);
      if (block) { showTooltip(e, block); return; }
    }
    hideTooltip();
    if (D.tooltip.classList.contains('show')) moveTooltip(e);
  }
}

function onDocMouseUp(e) {
  // Finaliza pan
  if (S.panning) {
    endPan();
    S.downPos   = null;
    S.downBlock = null;
    return;
  }

  // Finaliza drag select
  if (S.dragActive) {
    finalizeDragSelect(e.clientX, e.clientY, e.ctrlKey || e.metaKey);
    S.dragActive = false;
    S.downPos    = null;
    S.downBlock  = null;
    return;
  }

  // Clique simples (sem arrastar)
  if (S.downPos && e.button === 0 && S.ready) {
    const blockEl = e.target.closest('[data-code]');

    if (blockEl && blockEl.dataset.code === S.downBlock) {
      // Clique num bloco
      handleBlockClick(blockEl.dataset.code, e);
    } else if (!blockEl && !S.downBlock) {
      // Clique no vazio → limpa seleção (exceto Ctrl)
      if (!e.ctrlKey && !e.metaKey) clearActive();
    }
  }

  S.downPos   = null;
  S.downBlock = null;
}


// ──────────────────────────────────────────────────
// INICIALIZAÇÃO
// ──────────────────────────────────────────────────

function initTheme() {
  document.querySelectorAll('.ttab').forEach(btn => {
    btn.addEventListener('click', () => {
      const theme = btn.dataset.theme;
      document.documentElement.setAttribute('data-theme', theme === 'dark' ? '' : theme);
      document.querySelectorAll('.ttab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      setStatus(`Tema: ${btn.textContent}`);
    });
  });
}

function init() {
  cacheDOM();
  initEvents();
  initTheme();

  // Gera prateleira inicial automaticamente
  generate();

  setStatus('Pronto');
}

// Aguarda DOM carregar
document.addEventListener('DOMContentLoaded', init);
