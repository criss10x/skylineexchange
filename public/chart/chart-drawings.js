/* Skyline Chart — Custom Drawing Engine for Lightweight Charts v5 */
(function (global) {
  'use strict';

  const FIB_LEVELS = [
    { ratio: 0, color: '#94a3b8' },
    { ratio: 0.236, color: '#ef4444' },
    { ratio: 0.382, color: '#f59e0b' },
    { ratio: 0.5, color: '#22c55e' },
    { ratio: 0.618, color: '#00e2de' },
    { ratio: 0.786, color: '#3b82f6' },
    { ratio: 1, color: '#94a3b8' },
    { ratio: 1.272, color: '#a855f7' },
    { ratio: 1.618, color: '#ec4899' }
  ];

  const TYPE_LABELS = {
    trendline: 'Trendline',
    ray: 'Ray Line',
    hline: 'Horizontal Line',
    vline: 'Vertical Line',
    rect: 'Zone / Box',
    fib: 'Fibonacci Retracement',
    text: 'Teks / Label',
    ruler: 'Ruler'
  };

  function uid() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return 'd_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 9);
  }

  function hexToRgba(hex, alpha) {
    const clean = String(hex || '#00E2DE').replace('#', '');
    if (clean.length === 3) {
      const r = parseInt(clean[0] + clean[0], 16);
      const g = parseInt(clean[1] + clean[1], 16);
      const b = parseInt(clean[2] + clean[2], 16);
      return `rgba(${r},${g},${b},${alpha})`;
    }
    if (clean.length === 6) {
      const r = parseInt(clean.slice(0, 2), 16);
      const g = parseInt(clean.slice(2, 4), 16);
      const b = parseInt(clean.slice(4, 6), 16);
      return `rgba(${r},${g},${b},${alpha})`;
    }
    return `rgba(0,226,222,${alpha})`;
  }

  function pointToSegmentDist(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function pointToRayDist(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = Math.max(0, t);
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function formatDuration(sec) {
    const abs = Math.abs(Math.round(sec));
    const days = Math.floor(abs / 86400);
    const hours = Math.floor((abs % 86400) / 3600);
    const mins = Math.floor((abs % 3600) / 60);
    if (days > 0) return `${days}h ${hours}j`;
    if (hours > 0) return `${hours}j ${mins}m`;
    return `${mins}m`;
  }

  class SkylineDrawingManager {
    constructor(opts) {
      this.chart = opts.chart;
      this.series = opts.series;
      this.container = opts.container;
      this.onChange = opts.onChange || (() => {});
      this.onSelect = opts.onSelect || (() => {});
      this.onSave = opts.onSave || (() => {});
      this.onDelete = opts.onDelete || (() => {});
      this.onToolChange = opts.onToolChange || (() => {});
      this.onHint = opts.onHint || (() => {});
      this.onRequestText = opts.onRequestText || null;

      this.bars = [];
      this.barStepSec = 3600;
      this.precision = 2;
      this.drawings = [];
      this.selectedUid = null;
      this.activeTool = 'select';
      this.magnet = false;
      this.hideAll = false;

      this.draft = null;
      this.ruler = null;
      this.dragState = null;
      this.requestUpdateFn = null;

      this.primitive = this._createPrimitive();
      this.series.attachPrimitive(this.primitive);
      this._bindEvents();
    }

    _createPrimitive() {
      const self = this;
      return {
        attached(param) {
          self.requestUpdateFn = param.requestUpdate;
        },
        detached() {
          self.requestUpdateFn = null;
        },
        paneViews() {
          return [{
            zOrder() {
              return 'top';
            },
            renderer() {
              return {
                draw(target) {
                  target.useMediaCoordinateSpace(scope => {
                    self._render(scope.context, scope.mediaSize);
                  });
                }
              };
            }
          }];
        }
      };
    }

    requestRedraw() {
      if (this.requestUpdateFn) this.requestUpdateFn();
    }

    setSeries(newSeries) {
      if (!newSeries || newSeries === this.series) return;
      try {
        if (this.series && typeof this.series.detachPrimitive === 'function') {
          this.series.detachPrimitive(this.primitive);
        }
      } catch (e) {}
      this.series = newSeries;
      this.series.attachPrimitive(this.primitive);
      this.requestRedraw();
    }

    setBars(bars, precision) {
      this.bars = Array.isArray(bars) ? bars : [];
      if (Number.isFinite(precision)) this.precision = precision;
      if (this.bars.length >= 2) {
        const diffs = [];
        const start = Math.max(1, this.bars.length - 40);
        for (let i = start; i < this.bars.length; i++) {
          const d = this.bars[i].time - this.bars[i - 1].time;
          if (d > 0) diffs.push(d);
        }
        if (diffs.length) {
          diffs.sort((a, b) => a - b);
          this.barStepSec = diffs[Math.floor(diffs.length / 2)] || 3600;
        }
      }
      this.requestRedraw();
    }

    setDrawings(list) {
      this.drawings = Array.isArray(list) ? list : [];
      if (this.selectedUid && !this.drawings.some(d => d.uid === this.selectedUid)) {
        this.selectedUid = null;
        this.onSelect(null);
      }
      this.requestRedraw();
      this.onChange(this.drawings);
    }

    getSelected() {
      return this.drawings.find(d => d.uid === this.selectedUid) || null;
    }

    setTool(tool) {
      this.activeTool = tool || 'select';
      this.draft = null;
      if (this.activeTool !== 'ruler') this.ruler = null;
      this.onToolChange(this.activeTool);
      this._updateHint();
      this._updateCursor();
      this.requestRedraw();
    }

    setMagnet(enabled) {
      this.magnet = !!enabled;
      this.requestRedraw();
    }

    setHideAll(hidden) {
      this.hideAll = !!hidden;
      if (hidden) {
        this.selectedUid = null;
        this.onSelect(null);
      }
      this.requestRedraw();
    }

    selectDrawing(drawingUid) {
      this.selectedUid = drawingUid || null;
      this.onSelect(this.getSelected());
      this.requestRedraw();
    }

    updateSelectedProps(patch) {
      const d = this.getSelected();
      if (!d) return;
      Object.assign(d, patch);
      this.requestRedraw();
      this.onSelect(d);
      this.onSave(d, true);
    }

    deleteSelected() {
      const d = this.getSelected();
      if (!d) return null;
      this.drawings = this.drawings.filter(item => item.uid !== d.uid);
      this.selectedUid = null;
      this.onSelect(null);
      this.onChange(this.drawings);
      this.onDelete(d);
      this.requestRedraw();
      return d;
    }

    cancelDraft() {
      if (this.draft) {
        this.draft = null;
        this._updateHint();
        this.requestRedraw();
        return true;
      }
      if (this.ruler) {
        this.ruler = null;
        this.requestRedraw();
        return true;
      }
      if (this.activeTool !== 'select') {
        this.setTool('select');
        return true;
      }
      if (this.selectedUid) {
        this.selectDrawing(null);
        return true;
      }
      return false;
    }

    _updateHint() {
      if (this.activeTool === 'select') {
        this.onHint('');
        return;
      }
      const label = TYPE_LABELS[this.activeTool] || this.activeTool;
      if (!this.draft) {
        if (this.activeTool === 'hline' || this.activeTool === 'vline' || this.activeTool === 'text') {
          this.onHint(`${label}: klik di chart untuk menempatkan (Esc batal)`);
        } else {
          this.onHint(`${label}: klik titik pertama (Esc batal)`);
        }
      } else {
        this.onHint(`${label}: klik titik kedua untuk selesai (Esc batal)`);
      }
    }

    _updateCursor() {
      if (this.activeTool !== 'select') {
        this.container.style.cursor = 'crosshair';
      } else {
        this.container.style.cursor = '';
      }
    }

    // ==================== COORDINATE HELPERS ====================
    timeToX(timeSec) {
      const ts = this.chart.timeScale();
      const direct = ts.timeToCoordinate(timeSec);
      if (direct !== null && Number.isFinite(direct)) return direct;
      if (!this.bars.length) return null;

      const first = this.bars[0].time;
      const last = this.bars[this.bars.length - 1].time;
      let logical;
      if (timeSec <= first) {
        logical = (timeSec - first) / this.barStepSec;
      } else if (timeSec >= last) {
        logical = (this.bars.length - 1) + (timeSec - last) / this.barStepSec;
      } else {
        let lo = 0;
        let hi = this.bars.length - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (this.bars[mid].time === timeSec) {
            logical = mid;
            break;
          }
          if (this.bars[mid].time < timeSec) lo = mid + 1;
          else hi = mid - 1;
        }
        if (logical === undefined) {
          const idx1 = Math.max(0, hi);
          const idx2 = Math.min(this.bars.length - 1, lo);
          const t1 = this.bars[idx1].time;
          const t2 = this.bars[idx2].time;
          const frac = t2 !== t1 ? (timeSec - t1) / (t2 - t1) : 0;
          logical = idx1 + frac;
        }
      }
      const coord = ts.logicalToCoordinate(logical);
      return Number.isFinite(coord) ? coord : null;
    }

    xToTime(x) {
      const ts = this.chart.timeScale();
      if (!this.bars.length) return Math.floor(Date.now() / 1000);
      const logical = ts.coordinateToLogical(x);
      if (logical === null || !Number.isFinite(logical)) return this.bars[this.bars.length - 1].time;

      const lastIdx = this.bars.length - 1;
      if (logical <= 0) {
        return Math.round(this.bars[0].time + logical * this.barStepSec);
      }
      if (logical >= lastIdx) {
        return Math.round(this.bars[lastIdx].time + (logical - lastIdx) * this.barStepSec);
      }
      const idx = Math.round(logical);
      return this.bars[Math.max(0, Math.min(lastIdx, idx))].time;
    }

    priceToY(price) {
      const y = this.series.priceToCoordinate(price);
      return Number.isFinite(y) ? y : null;
    }

    yToPrice(y) {
      const p = this.series.coordinateToPrice(y);
      return Number.isFinite(p) ? p : null;
    }

    pointFromXY(x, y, applyMagnet = true) {
      let time = this.xToTime(x);
      let price = this.yToPrice(y);
      if (price === null) return null;

      if (applyMagnet && this.magnet && this.bars.length) {
        const ts = this.chart.timeScale();
        const logical = ts.coordinateToLogical(x);
        if (logical !== null && Number.isFinite(logical)) {
          const idx = Math.max(0, Math.min(this.bars.length - 1, Math.round(logical)));
          const bar = this.bars[idx];
          const bx = this.timeToX(bar.time);
          if (bx !== null && Math.abs(bx - x) < 28) {
            time = bar.time;
            const candidates = [bar.high, bar.low, bar.open, bar.close];
            let bestPrice = price;
            let bestDist = Infinity;
            for (const c of candidates) {
              const cy = this.priceToY(c);
              if (cy !== null && Math.abs(cy - y) < bestDist) {
                bestDist = Math.abs(cy - y);
                bestPrice = c;
              }
            }
            price = bestPrice;
          }
        }
      }

      return { time, price };
    }

    _paneBounds() {
      const size = typeof this.chart.paneSize === 'function'
        ? this.chart.paneSize()
        : { width: this.container.clientWidth - 68, height: this.container.clientHeight - 28 };
      return size;
    }

    _getRelativeXY(evt) {
      const rect = this.container.getBoundingClientRect();
      return {
        x: evt.clientX - rect.left,
        y: evt.clientY - rect.top
      };
    }

    // ==================== HIT TESTING ====================
    _toScreenPoints(d) {
      return (d.points || []).map(pt => ({
        x: this.timeToX(pt.time),
        y: this.priceToY(pt.price)
      }));
    }

    _hitTest(x, y) {
      if (this.hideAll) return null;
      const bounds = this._paneBounds();

      // 1. Check handles of selected drawing first
      const sel = this.getSelected();
      if (sel && !sel.locked) {
        const pts = this._toScreenPoints(sel);
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i];
          if (p.x !== null && p.y !== null && Math.hypot(x - p.x, y - p.y) <= 11) {
            return { kind: 'handle', drawing: sel, handleIndex: i };
          }
        }
      }

      // 2. Check bodies top-to-bottom (reverse order)
      for (let i = this.drawings.length - 1; i >= 0; i--) {
        const d = this.drawings[i];
        const pts = this._toScreenPoints(d);
        if (!pts.length) continue;

        if (d.type === 'hline' && pts[0].y !== null) {
          if (Math.abs(y - pts[0].y) <= 7) return { kind: 'body', drawing: d };
        } else if (d.type === 'vline' && pts[0].x !== null) {
          if (Math.abs(x - pts[0].x) <= 7) return { kind: 'body', drawing: d };
        } else if (d.type === 'trendline' && pts.length >= 2) {
          const [a, b] = pts;
          if (a.x !== null && a.y !== null && b.x !== null && b.y !== null) {
            if (pointToSegmentDist(x, y, a.x, a.y, b.x, b.y) <= 8) return { kind: 'body', drawing: d };
          }
        } else if (d.type === 'ray' && pts.length >= 2) {
          const [a, b] = pts;
          if (a.x !== null && a.y !== null && b.x !== null && b.y !== null) {
            if (pointToRayDist(x, y, a.x, a.y, b.x, b.y) <= 8) return { kind: 'body', drawing: d };
          }
        } else if (d.type === 'rect' && pts.length >= 2) {
          const [a, b] = pts;
          if (a.x !== null && a.y !== null && b.x !== null && b.y !== null) {
            const minX = Math.min(a.x, b.x) - 5;
            const maxX = Math.max(a.x, b.x) + 5;
            const minY = Math.min(a.y, b.y) - 5;
            const maxY = Math.max(a.y, b.y) + 5;
            if (x >= minX && x <= maxX && y >= minY && y <= maxY) return { kind: 'body', drawing: d };
          }
        } else if (d.type === 'fib' && pts.length >= 2) {
          const [a, b] = pts;
          if (a.x !== null && a.y !== null && b.x !== null && b.y !== null) {
            const minX = Math.min(a.x, b.x) - 8;
            const maxX = Math.max(a.x, b.x, bounds.width * 0.25) + 8;
            if (x >= minX && x <= maxX) {
              const p0 = d.points[0].price;
              const p1 = d.points[1].price;
              for (const lvl of FIB_LEVELS) {
                const lp = p1 + (p0 - p1) * lvl.ratio;
                const ly = this.priceToY(lp);
                if (ly !== null && Math.abs(y - ly) <= 6) return { kind: 'body', drawing: d };
              }
            }
            if (pointToSegmentDist(x, y, a.x, a.y, b.x, b.y) <= 8) return { kind: 'body', drawing: d };
          }
        } else if (d.type === 'text' && pts[0].x !== null && pts[0].y !== null) {
          const boxW = Math.max(70, ((d.text || 'Label').length * 7.5) + 18);
          if (x >= pts[0].x - 6 && x <= pts[0].x + boxW && y >= pts[0].y - 16 && y <= pts[0].y + 14) {
            return { kind: 'body', drawing: d };
          }
        }
      }
      return null;
    }

    // ==================== EVENT HANDLERS ====================
    _bindEvents() {
      this._onMouseDown = (evt) => {
        if (evt.button !== 0) return;
        const { x, y } = this._getRelativeXY(evt);
        const bounds = this._paneBounds();
        if (x < 0 || y < 0 || x > bounds.width || y > bounds.height) return;

        // Placing a new drawing
        if (this.activeTool !== 'select') {
          evt.stopPropagation();
          evt.preventDefault();
          this._handleDrawClick(x, y);
          return;
        }

        // Selecting / Dragging an existing drawing
        const hit = this._hitTest(x, y);
        if (hit) {
          evt.stopPropagation();
          evt.preventDefault();
          this.selectDrawing(hit.drawing.uid);
          if (hit.drawing.locked) return;

          const startPoints = hit.drawing.points.map(p => ({ ...p }));
          const startCoords = this._toScreenPoints(hit.drawing);
          this.dragState = {
            kind: hit.kind,
            drawing: hit.drawing,
            handleIndex: hit.handleIndex,
            startX: x,
            startY: y,
            startPoints,
            startCoords,
            moved: false
          };
        } else if (this.selectedUid) {
          this.selectDrawing(null);
        }
      };

      this._onMouseMove = (evt) => {
        const { x, y } = this._getRelativeXY(evt);

        if (this.dragState) {
          const ds = this.dragState;
          const dx = x - ds.startX;
          const dy = y - ds.startY;
          if (Math.abs(dx) > 2 || Math.abs(dy) > 2) ds.moved = true;

          if (ds.kind === 'handle') {
            const pt = this.pointFromXY(x, y, true);
            if (pt) {
              ds.drawing.points[ds.handleIndex] = pt;
              this.requestRedraw();
            }
          } else if (ds.kind === 'body') {
            for (let i = 0; i < ds.drawing.points.length; i++) {
              const sc = ds.startCoords[i];
              if (sc && sc.x !== null && sc.y !== null) {
                const pt = this.pointFromXY(sc.x + dx, sc.y + dy, false);
                if (pt) ds.drawing.points[i] = pt;
              }
            }
            this.requestRedraw();
          }
          return;
        }

        if (this.draft) {
          const pt = this.pointFromXY(x, y, true);
          if (pt) {
            this.draft.points[1] = pt;
            this.requestRedraw();
          }
          return;
        }

        if (this.activeTool === 'select') {
          const bounds = this._paneBounds();
          if (x >= 0 && y >= 0 && x <= bounds.width && y <= bounds.height) {
            const hit = this._hitTest(x, y);
            this.container.style.cursor = hit
              ? (hit.kind === 'handle' ? 'crosshair' : (hit.drawing.locked ? 'pointer' : 'grab'))
              : '';
          }
        }
      };

      this._onMouseUp = () => {
        if (!this.dragState) return;
        const ds = this.dragState;
        this.dragState = null;
        if (ds.moved) {
          this.onSave(ds.drawing, true);
          this.onSelect(ds.drawing);
        }
      };

      this._onDblClick = (evt) => {
        if (this.activeTool !== 'select') return;
        const { x, y } = this._getRelativeXY(evt);
        const hit = this._hitTest(x, y);
        if (hit && this.onRequestText) {
          evt.stopPropagation();
          this.selectDrawing(hit.drawing.uid);
          this.onRequestText(hit.drawing.text || '', (val) => {
            this.updateSelectedProps({ text: val });
          });
        }
      };

      this.container.addEventListener('mousedown', this._onMouseDown, true);
      window.addEventListener('mousemove', this._onMouseMove);
      window.addEventListener('mouseup', this._onMouseUp);
      this.container.addEventListener('dblclick', this._onDblClick, true);
    }

    _handleDrawClick(x, y) {
      const pt = this.pointFromXY(x, y, true);
      if (!pt) return;

      const tool = this.activeTool;

      if (tool === 'hline' || tool === 'vline') {
        const drawing = {
          uid: uid(),
          type: tool,
          timeframe: 'ALL',
          points: [pt],
          color: tool === 'hline' ? '#00E2DE' : '#f59e0b',
          lineWidth: 2,
          lineStyle: tool === 'hline' ? 'solid' : 'dashed',
          text: '',
          locked: false
        };
        this._commitDrawing(drawing);
        return;
      }

      if (tool === 'text') {
        const finishText = (textValue) => {
          const clean = String(textValue || '').trim();
          if (!clean) {
            this.setTool('select');
            return;
          }
          const drawing = {
            uid: uid(),
            type: 'text',
            timeframe: 'ALL',
            points: [pt],
            color: '#00E2DE',
            lineWidth: 2,
            lineStyle: 'solid',
            text: clean,
            locked: false
          };
          this._commitDrawing(drawing);
        };
        if (this.onRequestText) {
          this.onRequestText('', finishText);
        } else {
          finishText('Catatan');
        }
        return;
      }

      // 2-point tools: trendline, ray, rect, fib, ruler
      if (!this.draft) {
        if (tool === 'ruler') this.ruler = null;
        this.draft = {
          uid: uid(),
          type: tool,
          timeframe: 'ALL',
          points: [pt, { ...pt }],
          color: tool === 'rect' ? '#3b82f6' : (tool === 'fib' ? '#00E2DE' : '#00E2DE'),
          lineWidth: 2,
          lineStyle: 'solid',
          text: '',
          locked: false
        };
        this._updateHint();
        this.requestRedraw();
      } else {
        this.draft.points[1] = pt;
        const completed = this.draft;
        this.draft = null;
        if (tool === 'ruler') {
          this.ruler = completed;
          this.setTool('select');
          this.requestRedraw();
          return;
        }
        this._commitDrawing(completed);
      }
    }

    _commitDrawing(drawing) {
      this.drawings.push(drawing);
      this.selectedUid = drawing.uid;
      this.setTool('select');
      this.onChange(this.drawings);
      this.onSelect(drawing);
      this.onSave(drawing, false);
      this.requestRedraw();
    }

    // ==================== CANVAS RENDERER ====================
    _applyLineDash(ctx, style) {
      if (style === 'dashed') ctx.setLineDash([7, 5]);
      else if (style === 'dotted') ctx.setLineDash([2, 4]);
      else ctx.setLineDash([]);
    }

    _formatPrice(val) {
      if (!Number.isFinite(val)) return '—';
      return val.toFixed(Math.min(8, Math.max(0, this.precision)));
    }

    _render(ctx, mediaSize) {
      const w = mediaSize.width;
      const h = mediaSize.height;
      ctx.save();

      if (!this.hideAll) {
        for (const d of this.drawings) {
          this._renderOne(ctx, d, w, h, d.uid === this.selectedUid);
        }
      }
      if (this.draft) {
        this._renderOne(ctx, this.draft, w, h, true);
      }
      if (this.ruler) {
        this._renderRuler(ctx, this.ruler, w, h);
      }

      ctx.restore();
    }

    _renderOne(ctx, d, w, h, isSelected) {
      const pts = this._toScreenPoints(d);
      if (!pts.length) return;
      const color = d.color || '#00E2DE';
      const lw = Number(d.lineWidth) || 2;

      ctx.save();
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = lw;
      this._applyLineDash(ctx, d.lineStyle || 'solid');

      if (d.type === 'hline' && pts[0].y !== null) {
        const y = Math.round(pts[0].y) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();

        // Price tag & optional label
        const priceTxt = this._formatPrice(d.points[0].price);
        ctx.setLineDash([]);
        ctx.font = '600 11px "JetBrains Mono", monospace';
        const tagText = d.text ? `${d.text} (${priceTxt})` : priceTxt;
        const tw = ctx.measureText(tagText).width + 12;
        ctx.fillStyle = color;
        ctx.fillRect(w - tw - 6, y - 10, tw, 20);
        ctx.fillStyle = '#04131c';
        ctx.textBaseline = 'middle';
        ctx.fillText(tagText, w - tw, y);
      } else if (d.type === 'vline' && pts[0].x !== null) {
        const x = Math.round(pts[0].x) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
        if (d.text) {
          ctx.setLineDash([]);
          ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
          const tw = ctx.measureText(d.text).width + 12;
          ctx.fillStyle = color;
          ctx.fillRect(x - tw / 2, 10, tw, 20);
          ctx.fillStyle = '#04131c';
          ctx.textBaseline = 'middle';
          ctx.fillText(d.text, x - tw / 2 + 6, 20);
        }
      } else if ((d.type === 'trendline' || d.type === 'ray') && pts.length >= 2) {
        const [a, b] = pts;
        if (a.x !== null && a.y !== null && b.x !== null && b.y !== null) {
          let endX = b.x;
          let endY = b.y;
          if (d.type === 'ray') {
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const len = Math.hypot(dx, dy);
            if (len > 0.5) {
              const mult = Math.max(w, h) * 3 / len;
              endX = a.x + dx * mult;
              endY = a.y + dy * mult;
            }
          }
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(endX, endY);
          ctx.stroke();

          if (d.text) {
            ctx.setLineDash([]);
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2 - 12;
            ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
            const tw = ctx.measureText(d.text).width + 10;
            ctx.fillStyle = 'rgba(4,13,22,0.85)';
            ctx.fillRect(mx - tw / 2, my - 9, tw, 18);
            ctx.fillStyle = color;
            ctx.textBaseline = 'middle';
            ctx.fillText(d.text, mx - tw / 2 + 5, my);
          }
        }
      } else if (d.type === 'rect' && pts.length >= 2) {
        const [a, b] = pts;
        if (a.x !== null && a.y !== null && b.x !== null && b.y !== null) {
          const rx = Math.min(a.x, b.x);
          const ry = Math.min(a.y, b.y);
          const rw = Math.abs(b.x - a.x);
          const rh = Math.abs(b.y - a.y);
          ctx.fillStyle = hexToRgba(color, 0.16);
          ctx.fillRect(rx, ry, rw, rh);
          ctx.strokeRect(rx, ry, rw, rh);
          if (d.text) {
            ctx.setLineDash([]);
            ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
            ctx.fillStyle = color;
            ctx.textBaseline = 'top';
            ctx.fillText(d.text, rx + 6, ry + 5);
          }
        }
      } else if (d.type === 'fib' && pts.length >= 2) {
        const [a, b] = pts;
        if (a.x !== null && a.y !== null && b.x !== null && b.y !== null) {
          const leftX = Math.min(a.x, b.x);
          const rightX = Math.max(a.x, b.x, leftX + 180);
          const p0 = d.points[0].price;
          const p1 = d.points[1].price;

          // Highlight golden pocket (0.382 - 0.618)
          const y382 = this.priceToY(p1 + (p0 - p1) * 0.382);
          const y618 = this.priceToY(p1 + (p0 - p1) * 0.618);
          if (y382 !== null && y618 !== null) {
            ctx.fillStyle = hexToRgba('#00E2DE', 0.08);
            ctx.fillRect(leftX, Math.min(y382, y618), rightX - leftX, Math.abs(y618 - y382));
          }

          // Diagonal guide
          ctx.save();
          ctx.strokeStyle = hexToRgba(color, 0.6);
          ctx.setLineDash([4, 4]);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          ctx.restore();

          ctx.font = '600 11px "JetBrains Mono", monospace';
          ctx.textBaseline = 'bottom';
          for (const lvl of FIB_LEVELS) {
            const lp = p1 + (p0 - p1) * lvl.ratio;
            const ly = this.priceToY(lp);
            if (ly === null) continue;
            ctx.strokeStyle = lvl.color;
            ctx.lineWidth = (lvl.ratio === 0.5 || lvl.ratio === 0.618 || lvl.ratio === 0 || lvl.ratio === 1) ? 1.5 : 1;
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.moveTo(leftX, Math.round(ly) + 0.5);
            ctx.lineTo(rightX, Math.round(ly) + 0.5);
            ctx.stroke();

            ctx.fillStyle = lvl.color;
            ctx.fillText(`${lvl.ratio} (${this._formatPrice(lp)})`, leftX + 4, ly - 2);
          }
        }
      } else if (d.type === 'text' && pts[0].x !== null && pts[0].y !== null) {
        const text = d.text || 'Label';
        ctx.setLineDash([]);
        ctx.font = '600 12px "Plus Jakarta Sans", sans-serif';
        const tw = ctx.measureText(text).width + 16;
        const bx = pts[0].x;
        const by = pts[0].y - 13;
        ctx.fillStyle = 'rgba(8,21,35,0.92)';
        ctx.strokeStyle = color;
        ctx.lineWidth = isSelected ? 2 : 1.2;
        ctx.fillRect(bx, by, tw, 24);
        ctx.strokeRect(bx, by, tw, 24);
        ctx.fillStyle = color;
        ctx.textBaseline = 'middle';
        ctx.fillText(text, bx + 8, by + 12);
      } else if (d.type === 'ruler') {
        this._renderRuler(ctx, d, w, h);
      }

      // Selection anchor handles
      if (isSelected && d.type !== 'ruler') {
        ctx.setLineDash([]);
        for (const p of pts) {
          if (p.x === null || p.y === null) continue;
          ctx.beginPath();
          ctx.arc(p.x, p.y, 5.5, 0, Math.PI * 2);
          ctx.fillStyle = '#040d16';
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = d.locked ? '#f59e0b' : '#00E2DE';
          ctx.stroke();
        }
      }

      ctx.restore();
    }

    _renderRuler(ctx, d, w, h) {
      const pts = this._toScreenPoints(d);
      if (pts.length < 2) return;
      const [a, b] = pts;
      if (a.x === null || a.y === null || b.x === null || b.y === null) return;

      const p1 = d.points[0];
      const p2 = d.points[1];
      const diff = p2.price - p1.price;
      const pct = p1.price !== 0 ? (diff / p1.price) * 100 : 0;
      const isUp = diff >= 0;
      const accent = isUp ? '#22c55e' : '#ef4444';

      const rx = Math.min(a.x, b.x);
      const ry = Math.min(a.y, b.y);
      const rw = Math.abs(b.x - a.x);
      const rh = Math.abs(b.y - a.y);

      ctx.save();
      ctx.fillStyle = hexToRgba(accent, 0.14);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.5;
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);

      // Estimate bars count
      const approxBars = Math.round(Math.abs(p2.time - p1.time) / (this.barStepSec || 3600));
      const line1 = `${diff >= 0 ? '+' : ''}${this._formatPrice(diff)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
      const line2 = `${approxBars} bar · ${formatDuration(p2.time - p1.time)}`;

      ctx.font = '600 11.5px "JetBrains Mono", monospace';
      const boxW = Math.max(ctx.measureText(line1).width, ctx.measureText(line2).width) + 18;
      const boxH = 40;
      let bx = Math.min(Math.max(8, rx + rw / 2 - boxW / 2), w - boxW - 8);
      let by = isUp ? Math.max(8, ry - boxH - 6) : Math.min(h - boxH - 8, ry + rh + 6);

      ctx.fillStyle = 'rgba(4, 13, 22, 0.94)';
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.strokeRect(bx, by, boxW, boxH);
      ctx.fillStyle = accent;
      ctx.textBaseline = 'top';
      ctx.fillText(line1, bx + 9, by + 6);
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '500 11px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(line2, bx + 9, by + 22);
      ctx.restore();
    }

    destroy() {
      this.container.removeEventListener('mousedown', this._onMouseDown, true);
      window.removeEventListener('mousemove', this._onMouseMove);
      window.removeEventListener('mouseup', this._onMouseUp);
      this.container.removeEventListener('dblclick', this._onDblClick, true);
    }
  }

  global.SkylineDrawingManager = SkylineDrawingManager;
  global.SKYLINE_DRAWING_LABELS = TYPE_LABELS;
})(window);
