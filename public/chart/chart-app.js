/* Skyline Chart — Application Controller */
(function () {
  'use strict';

  const TOKEN_KEY = 'skyline_pos_token';
  const INDICATOR_DEFS = [
    { key: 'ema20', type: 'EMA', period: 20, color: '#00E2DE', label: 'EMA 20' },
    { key: 'ema50', type: 'EMA', period: 50, color: '#f59e0b', label: 'EMA 50' },
    { key: 'ema200', type: 'EMA', period: 200, color: '#a855f7', label: 'EMA 200' },
    { key: 'sma20', type: 'SMA', period: 20, color: '#22c55e', label: 'SMA 20' },
    { key: 'sma50', type: 'SMA', period: 50, color: '#ec4899', label: 'SMA 50' }
  ];

  const state = {
    token: localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY) || null,
    user: null,
    symbol: 'BINANCE:BTCUSDT',
    symbolLabel: 'BTC / USDT',
    timeframe: '1h',
    theme: 'dark',
    chartType: 'candle',
    autoScale: true,
    logScale: false,
    bars: [],
    barByTime: new Map(),
    precision: 2,
    minMove: 0.01,
    hasMoreHistory: true,
    loadingOlder: false,
    isLoadingChart: false,
    watchlist: [],
    quotes: {},
    drawingCounts: {},
    indicators: { volume: true, ema20: true, ema50: true, ema200: false, sma20: false, sma50: false, chartType: 'candle' },
    undoStack: [],
    ws: null,
    pollTimer: null,
    quoteTimer: null,
    searchTimer: null,
    searchCat: 'ALL'
  };

  let chart = null;
  let candleSeries = null;
  let priceLineSeries = null;
  let priceAreaSeries = null;
  let volumeSeries = null;
  const lineSeriesMap = new Map();
  let drawManager = null;
  let pendingTextCallback = null;

  // ==================== DOM HELPERS ====================
  const $ = (id) => document.getElementById(id);

  function showToast(msg, kind = 'ok') {
    const wrap = $('toast-wrap');
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = msg;
    wrap.appendChild(el);
    setTimeout(() => el.remove(), 3000);
  }

  async function api(url, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    const res = await fetch(url, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      openAuthOverlay();
      throw new Error(data.message || 'Sesi habis, silakan login ulang.');
    }
    if (!res.ok || data.success === false) {
      throw new Error(data.message || `HTTP ${res.status}`);
    }
    return data;
  }

  function formatNum(val, precision = state.precision) {
    if (!Number.isFinite(val)) return '—';
    return val.toFixed(Math.min(8, Math.max(0, precision)));
  }

  // ==================== INDICATOR & SERIES MATH ====================
  function calcSMA(bars, period) {
    const out = [];
    let sum = 0;
    for (let i = 0; i < bars.length; i++) {
      sum += bars[i].close;
      if (i >= period) sum -= bars[i - period].close;
      if (i >= period - 1) {
        out.push({ time: bars[i].time, value: sum / period });
      }
    }
    return out;
  }

  function calcEMA(bars, period) {
    const out = [];
    if (bars.length < period) return out;
    const k = 2 / (period + 1);
    let ema = 0;
    for (let i = 0; i < period; i++) ema += bars[i].close;
    ema /= period;
    out.push({ time: bars[period - 1].time, value: ema });
    for (let i = period; i < bars.length; i++) {
      ema = bars[i].close * k + ema * (1 - k);
      out.push({ time: bars[i].time, value: ema });
    }
    return out;
  }

  function calcHeikinAshi(bars) {
    const out = [];
    let prevOpen = 0;
    let prevClose = 0;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const haClose = (b.open + b.high + b.low + b.close) / 4;
      const haOpen = i === 0 ? (b.open + b.close) / 2 : (prevOpen + prevClose) / 2;
      const haHigh = Math.max(b.high, haOpen, haClose);
      const haLow = Math.min(b.low, haOpen, haClose);
      out.push({ time: b.time, open: haOpen, high: haHigh, low: haLow, close: haClose });
      prevOpen = haOpen;
      prevClose = haClose;
    }
    return out;
  }

  function rebuildBarIndex() {
    state.barByTime.clear();
    for (const b of state.bars) {
      state.barByTime.set(b.time, b);
    }
  }

  function getActiveMainSeries() {
    if (state.chartType === 'line') return priceLineSeries;
    if (state.chartType === 'area') return priceAreaSeries;
    return candleSeries;
  }

  function renderMainSeriesData() {
    if (!chart) return;
    const pf = { type: 'price', precision: state.precision, minMove: state.minMove };

    candleSeries.applyOptions({ visible: state.chartType === 'candle' || state.chartType === 'heikin', priceFormat: pf });
    priceLineSeries.applyOptions({ visible: state.chartType === 'line', priceFormat: pf });
    priceAreaSeries.applyOptions({ visible: state.chartType === 'area', priceFormat: pf });

    if (state.chartType === 'candle') {
      candleSeries.setData(state.bars);
      priceLineSeries.setData([]);
      priceAreaSeries.setData([]);
    } else if (state.chartType === 'heikin') {
      candleSeries.setData(calcHeikinAshi(state.bars));
      priceLineSeries.setData([]);
      priceAreaSeries.setData([]);
    } else if (state.chartType === 'line') {
      candleSeries.setData([]);
      priceLineSeries.setData(state.bars.map(b => ({ time: b.time, value: b.close })));
      priceAreaSeries.setData([]);
    } else if (state.chartType === 'area') {
      candleSeries.setData([]);
      priceLineSeries.setData([]);
      priceAreaSeries.setData(state.bars.map(b => ({ time: b.time, value: b.close })));
    }

    if (drawManager) {
      drawManager.setSeries(getActiveMainSeries());
    }
  }

  // ==================== AUTH ====================
  async function checkAuth() {
    if (!state.token) {
      await loadQuickCashiers();
      openAuthOverlay();
      return false;
    }
    try {
      const res = await api('/api/auth/me');
      state.user = res.user;
      $('user-display').textContent = res.user.displayName || res.user.username;
      $('auth-overlay').classList.add('hidden');
      return true;
    } catch (e) {
      await loadQuickCashiers();
      openAuthOverlay();
      return false;
    }
  }

  function openAuthOverlay() {
    $('auth-overlay').classList.remove('hidden');
    setTimeout(() => $('auth-username').focus(), 40);
  }

  async function loadQuickCashiers() {
    try {
      const res = await fetch('/api/auth/cashiers');
      const data = await res.json();
      const box = $('auth-quick-users');
      box.innerHTML = '';
      if (data && Array.isArray(data.data)) {
        for (const u of data.data) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'quick-user-pill';
          btn.textContent = u.displayName || u.username;
          btn.addEventListener('click', () => {
            $('auth-username').value = u.username;
            $('auth-password').focus();
          });
          box.appendChild(btn);
        }
      }
    } catch (e) {}
  }

  // ==================== CHART INITIALIZATION ====================
  function getChartColors(theme) {
    if (theme === 'light') {
      return {
        bg: '#ffffff',
        text: '#475569',
        grid: 'rgba(15, 23, 42, 0.06)',
        border: '#cbd5e1'
      };
    }
    return {
      bg: '#040d16',
      text: '#94a3b8',
      grid: 'rgba(138, 164, 186, 0.08)',
      border: '#16324a'
    };
  }

  function syncAutoScaleButton() {
    if (!chart) return;
    try {
      const opts = chart.priceScale('right').options();
      if (opts && typeof opts.autoScale === 'boolean') {
        state.autoScale = opts.autoScale;
        $('btn-scale-auto').classList.toggle('active', state.autoScale);
      }
    } catch (e) {}
  }

  function setAutoScale(enabled) {
    state.autoScale = !!enabled;
    $('btn-scale-auto').classList.toggle('active', state.autoScale);
    if (chart) {
      chart.priceScale('right').applyOptions({ autoScale: state.autoScale });
    }
  }

  function setDefaultVisibleRange() {
    if (!chart || !state.bars.length) return;
    const container = $('tv-chart');
    const visibleBars = Math.min(state.bars.length, Math.max(55, Math.floor((container.clientWidth || 900) / 9)));
    chart.timeScale().setVisibleLogicalRange({
      from: Math.max(0, state.bars.length - visibleBars),
      to: state.bars.length + 6
    });
  }

  function initChart() {
    const container = $('tv-chart');
    const c = getChartColors(state.theme);
    chart = LightweightCharts.createChart(container, {
      width: container.clientWidth,
      height: container.clientHeight,
      layout: {
        background: { type: LightweightCharts.ColorType.Solid, color: c.bg },
        textColor: c.text,
        fontFamily: '"Plus Jakarta Sans", sans-serif',
        fontSize: 12
      },
      grid: {
        vertLines: { color: c.grid },
        horzLines: { color: c.grid }
      },
      crosshair: {
        mode: LightweightCharts.CrosshairMode.Normal
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true
      },
      handleScale: {
        axisPressedMouseMove: true,
        mouseWheel: true,
        pinch: true
      },
      rightPriceScale: {
        borderColor: c.border,
        autoScale: true,
        scaleMargins: { top: 0.08, bottom: 0.22 }
      },
      timeScale: {
        borderColor: c.border,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 10,
        barSpacing: 9,
        minBarSpacing: 1.5,
        fixLeftEdge: false,
        fixRightEdge: false
      },
      localization: {
        locale: 'id-ID'
      }
    });

    candleSeries = chart.addSeries(LightweightCharts.CandlestickSeries, {
      upColor: '#22c55e',
      downColor: '#ef4444',
      borderVisible: true,
      borderUpColor: '#22c55e',
      borderDownColor: '#ef4444',
      wickUpColor: '#22c55e',
      wickDownColor: '#ef4444'
    });

    priceLineSeries = chart.addSeries(LightweightCharts.LineSeries, {
      color: '#00E2DE',
      lineWidth: 2,
      visible: false
    });

    priceAreaSeries = chart.addSeries(LightweightCharts.AreaSeries, {
      lineColor: '#00E2DE',
      topColor: 'rgba(0, 226, 222, 0.28)',
      bottomColor: 'rgba(0, 226, 222, 0.02)',
      lineWidth: 2,
      visible: false
    });

    volumeSeries = chart.addSeries(LightweightCharts.HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume'
    });
    chart.priceScale('volume').applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 }
    });

    for (const def of INDICATOR_DEFS) {
      const ls = chart.addSeries(LightweightCharts.LineSeries, {
        color: def.color,
        lineWidth: 1.5,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false
      });
      lineSeriesMap.set(def.key, ls);
    }

    chart.subscribeCrosshairMove((param) => {
      if (!state.bars.length) return;
      let bar = null;
      if (param && param.time) {
        bar = state.barByTime.get(param.time) || param.seriesData.get(getActiveMainSeries());
      }
      if (!bar || bar.open === undefined) bar = state.bars[state.bars.length - 1];
      updateLegendOHLC(bar, param);
    });

    // Infinite backward scroll pagination when user drags left past existing history
    chart.timeScale().subscribeVisibleLogicalRangeChange((logicalRange) => {
      if (!logicalRange || state.isLoadingChart || state.loadingOlder || !state.hasMoreHistory || !state.bars.length) {
        return;
      }
      if (logicalRange.from < 20) {
        loadOlderBars();
      }
    });

    // Sync Auto button if user manually drags/double-clicks the right price scale
    container.addEventListener('mouseup', () => setTimeout(syncAutoScaleButton, 0));
    container.addEventListener('touchend', () => setTimeout(syncAutoScaleButton, 0));
    container.addEventListener('dblclick', () => setTimeout(syncAutoScaleButton, 0));

    drawManager = new window.SkylineDrawingManager({
      chart,
      series: getActiveMainSeries(),
      container,
      onChange: (list) => {
        $('drawing-counter').textContent = `${list.length} garis`;
        state.drawingCounts[state.symbol] = list.length;
        renderWatchlist();
      },
      onSelect: (drawing) => renderInspector(drawing),
      onSave: async (drawing, isUpdate) => {
        try {
          if (isUpdate) {
            await api(`/api/chart/drawings/${encodeURIComponent(drawing.uid)}`, {
              method: 'PUT',
              body: JSON.stringify({ ...drawing, symbol: state.symbol })
            });
          } else {
            await api('/api/chart/drawings', {
              method: 'POST',
              body: JSON.stringify({ ...drawing, symbol: state.symbol })
            });
            state.undoStack.push({ action: 'create', uid: drawing.uid, drawing });
          }
        } catch (err) {
          showToast('Gagal menyimpan garis: ' + err.message, 'err');
        }
      },
      onDelete: async (drawing) => {
        try {
          await api(`/api/chart/drawings/${encodeURIComponent(drawing.uid)}`, { method: 'DELETE' });
          state.undoStack.push({ action: 'delete', drawing });
        } catch (err) {
          showToast('Gagal menghapus garis: ' + err.message, 'err');
        }
      },
      onToolChange: (tool) => {
        document.querySelectorAll('.tool-btn[data-tool]').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.tool === tool);
        });
      },
      onHint: (txt) => {
        const el = $('draw-hint');
        if (!txt) el.classList.add('hidden');
        else {
          el.textContent = txt;
          el.classList.remove('hidden');
        }
      },
      onRequestText: (initial, cb) => openTextModal(initial, cb)
    });

    const ro = new ResizeObserver(() => {
      if (chart) chart.resize(container.clientWidth, container.clientHeight);
    });
    ro.observe(container);
  }

  function applyTheme(theme) {
    state.theme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', state.theme);
    $('btn-theme').textContent = state.theme === 'dark' ? 'Terang' : 'Gelap';
    if (chart) {
      const c = getChartColors(state.theme);
      chart.applyOptions({
        layout: {
          background: { type: LightweightCharts.ColorType.Solid, color: c.bg },
          textColor: c.text
        },
        grid: {
          vertLines: { color: c.grid },
          horzLines: { color: c.grid }
        },
        rightPriceScale: { borderColor: c.border },
        timeScale: { borderColor: c.border }
      });
    }
  }

  // ==================== DATA LOADING, BACKWARD PAGINATION & LIVE UPDATES ====================
  function stopLiveFeed() {
    if (state.ws) {
      try { state.ws.close(); } catch (e) {}
      state.ws = null;
    }
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function startLiveFeed() {
    stopLiveFeed();
    const [source, ticker] = state.symbol.split(':');

    if (source === 'BINANCE' && ticker) {
      const stream = `${ticker.toLowerCase()}@kline_${state.timeframe}`;
      const ws = new WebSocket(`wss://data-stream.binance.vision/ws/${stream}`);
      state.ws = ws;
      ws.onopen = () => {
        const pill = $('feed-status');
        pill.textContent = 'Live WS';
        pill.classList.add('live');
      };
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (!msg || !msg.k) return;
          const k = msg.k;
          const bar = {
            time: Math.floor(Number(k.t) / 1000),
            open: Number(k.o),
            high: Number(k.h),
            low: Number(k.l),
            close: Number(k.c),
            volume: Number(k.v) || 0
          };
          applyRealtimeBar(bar);
        } catch (e) {}
      };
      ws.onerror = () => {
        if (state.ws === ws) startPollingFallback();
      };
    } else {
      startPollingFallback();
    }
  }

  function startPollingFallback() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    const pill = $('feed-status');
    pill.textContent = 'Auto 20s';
    pill.classList.remove('live');
    state.pollTimer = setInterval(() => {
      if (!document.hidden) loadLatestRefresh();
    }, 20000);
  }

  function applyRealtimeBar(bar) {
    if (!state.bars.length) return;
    const last = state.bars[state.bars.length - 1];
    if (bar.time === last.time) {
      state.bars[state.bars.length - 1] = bar;
    } else if (bar.time > last.time) {
      state.bars.push(bar);
    } else {
      return;
    }
    state.barByTime.set(bar.time, bar);

    if (state.chartType === 'candle') {
      candleSeries.update(bar);
    } else if (state.chartType === 'heikin') {
      candleSeries.setData(calcHeikinAshi(state.bars));
    } else if (state.chartType === 'line') {
      priceLineSeries.update({ time: bar.time, value: bar.close });
    } else if (state.chartType === 'area') {
      priceAreaSeries.update({ time: bar.time, value: bar.close });
    }

    if (state.indicators.volume) {
      volumeSeries.update({
        time: bar.time,
        value: bar.volume,
        color: bar.close >= bar.open ? 'rgba(34, 197, 94, 0.38)' : 'rgba(239, 68, 68, 0.38)'
      });
    }
    drawManager.setBars(state.bars, state.precision);
    updateIndicatorsSeries();
    updateTopQuoteFromBars();
    updateLegendOHLC(bar);
  }

  async function loadLatestRefresh() {
    try {
      const res = await api(`/api/chart/klines?symbol=${encodeURIComponent(state.symbol)}&interval=${encodeURIComponent(state.timeframe)}&limit=200`);
      const incoming = res.bars || [];
      if (!incoming.length) return;

      const map = new Map(state.bars.map(b => [b.time, b]));
      for (const b of incoming) map.set(b.time, b);
      state.bars = Array.from(map.values()).sort((a, b) => a.time - b.time);
      rebuildBarIndex();

      const prevRange = chart.timeScale().getVisibleLogicalRange();
      renderMainSeriesData();
      updateIndicatorsSeries();
      if (prevRange) chart.timeScale().setVisibleLogicalRange(prevRange);
      drawManager.setBars(state.bars, state.precision);
      updateTopQuoteFromBars();
    } catch (e) {}
  }

  async function loadOlderBars() {
    if (state.loadingOlder || !state.hasMoreHistory || !state.bars.length) return;
    state.loadingOlder = true;
    const oldestTime = state.bars[0].time;
    const reqSymbol = state.symbol;
    const reqTf = state.timeframe;

    const statusEl = $('feed-status');
    const prevStatus = statusEl.textContent;
    statusEl.textContent = 'Muat histori...';

    try {
      const res = await api(
        `/api/chart/klines?symbol=${encodeURIComponent(reqSymbol)}&interval=${encodeURIComponent(reqTf)}&limit=500&before=${oldestTime}`
      );
      if (reqSymbol !== state.symbol || reqTf !== state.timeframe) return;

      const older = (res.bars || []).filter(b => b.time < oldestTime);
      if (!older.length) {
        state.hasMoreHistory = false;
        return;
      }

      const prevRange = chart.timeScale().getVisibleLogicalRange();
      const map = new Map();
      for (const b of older) map.set(b.time, b);
      for (const b of state.bars) map.set(b.time, b);
      const merged = Array.from(map.values()).sort((a, b) => a.time - b.time);
      const added = merged.length - state.bars.length;

      if (added <= 0) {
        state.hasMoreHistory = false;
        return;
      }

      state.bars = merged;
      state.hasMoreHistory = !!res.hasMore;
      rebuildBarIndex();
      renderMainSeriesData();
      updateIndicatorsSeries();
      drawManager.setBars(state.bars, state.precision);

      if (prevRange) {
        chart.timeScale().setVisibleLogicalRange({
          from: prevRange.from + added,
          to: prevRange.to + added
        });
      }
    } catch (e) {
      // Keep current bars on transient error
    } finally {
      state.loadingOlder = false;
      if (statusEl.textContent === 'Muat histori...') {
        statusEl.textContent = prevStatus;
      }
    }
  }

  async function loadChart(symbol, timeframe, label) {
    state.symbol = symbol;
    state.timeframe = timeframe;
    state.isLoadingChart = true;
    state.hasMoreHistory = true;
    state.loadingOlder = false;

    if (label) state.symbolLabel = label;
    else {
      const found = state.watchlist.find(w => w.symbol === symbol);
      state.symbolLabel = found ? found.label : symbol.replace(/^(BINANCE:|YF:)/, '');
    }

    $('active-symbol-label').textContent = state.symbolLabel;
    $('active-symbol-code').textContent = state.symbol;
    $('leg-symbol').textContent = state.symbolLabel;
    $('leg-tf').textContent = state.timeframe.toUpperCase();
    document.querySelectorAll('.tf-btn').forEach(b => b.classList.toggle('active', b.dataset.tf === state.timeframe));
    renderWatchlist();

    const banner = $('chart-state-banner');
    $('chart-state-msg').textContent = 'Memuat data candlestick...';
    $('btn-retry-load').classList.add('hidden');
    banner.classList.remove('hidden');
    $('feed-status').textContent = 'Memuat...';
    $('feed-status').classList.remove('live');

    try {
      const [kRes, dRes] = await Promise.all([
        api(`/api/chart/klines?symbol=${encodeURIComponent(state.symbol)}&interval=${encodeURIComponent(state.timeframe)}&limit=500`),
        api(`/api/chart/drawings?symbol=${encodeURIComponent(state.symbol)}`)
      ]);

      state.bars = kRes.bars || [];
      state.hasMoreHistory = kRes.hasMore !== false;
      state.precision = kRes.meta?.precision ?? 2;
      state.minMove = kRes.meta?.minMove ?? 0.01;
      rebuildBarIndex();

      if (!state.bars.length) {
        $('chart-state-msg').textContent = `Belum ada data candlestick untuk ${state.symbol}.`;
        $('btn-retry-load').classList.remove('hidden');
        candleSeries.setData([]);
        priceLineSeries.setData([]);
        priceAreaSeries.setData([]);
        volumeSeries.setData([]);
      } else {
        banner.classList.add('hidden');
        renderMainSeriesData();
        updateIndicatorsSeries();
        setAutoScale(true);
        setDefaultVisibleRange();
        updateTopQuoteFromBars();
        updateLegendOHLC(state.bars[state.bars.length - 1]);
      }

      drawManager.setBars(state.bars, state.precision);
      drawManager.setDrawings(dRes.data || []);
      startLiveFeed();
      savePreferences();
    } catch (err) {
      $('chart-state-msg').textContent = err.message || 'Gagal memuat data.';
      $('btn-retry-load').classList.remove('hidden');
      banner.classList.remove('hidden');
      $('feed-status').textContent = 'Error';
    } finally {
      state.isLoadingChart = false;
    }
  }

  function updateIndicatorsSeries() {
    if (!state.bars.length) return;
    const hasVol = state.indicators.volume && state.bars.some(b => b.volume > 0);
    if (chart) {
      chart.priceScale('right').applyOptions({
        scaleMargins: { top: 0.08, bottom: hasVol ? 0.22 : 0.06 }
      });
    }

    if (hasVol) {
      volumeSeries.setData(state.bars.map(b => ({
        time: b.time,
        value: b.volume || 0,
        color: b.close >= b.open ? 'rgba(34, 197, 94, 0.38)' : 'rgba(239, 68, 68, 0.38)'
      })));
    } else {
      volumeSeries.setData([]);
    }

    let activeCount = state.indicators.volume ? 1 : 0;
    for (const def of INDICATOR_DEFS) {
      const series = lineSeriesMap.get(def.key);
      if (!series) continue;
      if (state.indicators[def.key]) {
        activeCount++;
        const pts = def.type === 'EMA' ? calcEMA(state.bars, def.period) : calcSMA(state.bars, def.period);
        series.setData(pts);
      } else {
        series.setData([]);
      }
    }
    $('ind-count-badge').textContent = String(activeCount);
  }

  function updateTopQuoteFromBars() {
    if (!state.bars.length) return;
    const last = state.bars[state.bars.length - 1];
    const prev = state.bars.length > 1 ? state.bars[state.bars.length - 2] : last;
    const pct = prev.close ? ((last.close - prev.close) / prev.close) * 100 : 0;
    $('top-price').textContent = formatNum(last.close);
    const chgEl = $('top-change');
    chgEl.textContent = `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
    chgEl.className = `change-pill ${pct >= 0 ? 'up' : 'down'}`;
  }

  function updateLegendOHLC(bar, param) {
    if (!bar) return;
    $('leg-o').textContent = formatNum(bar.open);
    $('leg-h').textContent = formatNum(bar.high);
    $('leg-l').textContent = formatNum(bar.low);
    $('leg-c').textContent = formatNum(bar.close);
    const diff = bar.close - bar.open;
    const pct = bar.open ? (diff / bar.open) * 100 : 0;
    const chgEl = $('leg-chg');
    chgEl.textContent = `${diff >= 0 ? '+' : ''}${formatNum(diff)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
    chgEl.style.color = diff >= 0 ? 'var(--up)' : 'var(--down)';

    const indParts = [];
    for (const def of INDICATOR_DEFS) {
      if (!state.indicators[def.key]) continue;
      const s = lineSeriesMap.get(def.key);
      let val = null;
      if (param && param.seriesData && s) {
        const d = param.seriesData.get(s);
        if (d && Number.isFinite(d.value)) val = d.value;
      }
      indParts.push(`<span style="color:${def.color}">${def.label}${val !== null ? ': ' + formatNum(val) : ''}</span>`);
    }
    $('leg-indicators').innerHTML = indParts.join('');
  }

  // ==================== DRAWING INSPECTOR ====================
  function renderInspector(drawing) {
    const el = $('drawing-inspector');
    if (!drawing) {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    $('insp-type').textContent = window.SKYLINE_DRAWING_LABELS[drawing.type] || drawing.type;
    $('insp-color-picker').value = drawing.color || '#00E2DE';
    $('insp-width').value = String(drawing.lineWidth || 2);
    $('insp-style').value = drawing.lineStyle || 'solid';
    $('insp-lock').classList.toggle('active', !!drawing.locked);
    $('insp-lock').textContent = drawing.locked ? 'Terkunci' : 'Kunci';

    document.querySelectorAll('#insp-swatches .swatch').forEach(sw => {
      sw.classList.toggle('active', sw.dataset.color.toLowerCase() === (drawing.color || '').toLowerCase());
    });
  }

  // ==================== WATCHLIST & PREFERENCES ====================
  async function loadPreferences() {
    try {
      const res = await api('/api/chart/preferences');
      const pref = res.data || {};
      state.watchlist = Array.isArray(pref.watchlist) ? pref.watchlist : [];
      state.symbol = pref.lastSymbol || 'BINANCE:BTCUSDT';
      state.timeframe = pref.lastTimeframe || '1h';
      if (pref.indicators) {
        state.indicators = { ...state.indicators, ...pref.indicators };
        if (pref.indicators.chartType) {
          state.chartType = pref.indicators.chartType;
          $('chart-type-select').value = state.chartType;
        }
      }
      applyTheme(pref.theme || 'dark');

      document.querySelectorAll('#indicators-popover input[data-ind]').forEach(inp => {
        inp.checked = !!state.indicators[inp.dataset.ind];
      });
    } catch (e) {}
  }

  async function savePreferences() {
    try {
      state.indicators.chartType = state.chartType;
      await api('/api/chart/preferences', {
        method: 'PUT',
        body: JSON.stringify({
          watchlist: state.watchlist,
          lastSymbol: state.symbol,
          lastTimeframe: state.timeframe,
          indicators: state.indicators,
          theme: state.theme
        })
      });
    } catch (e) {}
  }

  async function refreshWatchlistQuotes() {
    if (!state.watchlist.length) return;
    try {
      const [qRes, cRes] = await Promise.all([
        api('/api/chart/quotes', {
          method: 'POST',
          body: JSON.stringify({ symbols: state.watchlist.map(w => w.symbol) })
        }),
        api('/api/chart/drawings/counts')
      ]);
      state.quotes = qRes.data || {};
      state.drawingCounts = cRes.data || {};
      renderWatchlist();
    } catch (e) {}
  }

  function renderWatchlist() {
    const wrap = $('watchlist-items');
    wrap.innerHTML = '';
    for (const item of state.watchlist) {
      const row = document.createElement('div');
      row.className = `wl-item ${item.symbol === state.symbol ? 'active' : ''}`;
      row.tabIndex = 0;
      row.setAttribute('role', 'button');

      const q = state.quotes[item.symbol] || {};
      const cnt = state.drawingCounts[item.symbol] || 0;
      const pct = q.changePct;
      const pctCls = pct === null || pct === undefined ? '' : (pct >= 0 ? 'up' : 'down');
      const priceText = Number.isFinite(q.price) ? (q.price >= 100 ? q.price.toFixed(2) : q.price.toFixed(4)) : '—';
      const pctText = Number.isFinite(pct) ? `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%` : '—';

      row.innerHTML = `
        <div class="wl-left">
          <div class="wl-name">
            <span>${escapeHtml(item.label)}</span>
            ${cnt > 0 ? `<span class="wl-draw-badge">${cnt}</span>` : ''}
          </div>
          <div class="wl-sub">${escapeHtml(item.symbol)}</div>
        </div>
        <div class="wl-right">
          <div class="wl-price-col mono">
            <span class="wl-price">${priceText}</span>
            <span class="wl-pct ${pctCls}">${pctText}</span>
          </div>
          <button type="button" class="wl-remove" title="Hapus dari Watchlist">&times;</button>
        </div>
      `;

      row.addEventListener('click', (e) => {
        if (e.target.closest('.wl-remove')) return;
        loadChart(item.symbol, state.timeframe, item.label);
      });
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          loadChart(item.symbol, state.timeframe, item.label);
        }
      });
      row.querySelector('.wl-remove').addEventListener('click', (e) => {
        e.stopPropagation();
        state.watchlist = state.watchlist.filter(w => w.symbol !== item.symbol);
        renderWatchlist();
        savePreferences();
      });

      wrap.appendChild(row);
    }
  }

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  // ==================== SYMBOL SEARCH MODAL ====================
  function openSymbolModal() {
    $('symbol-modal').classList.remove('hidden');
    $('symbol-search-input').value = '';
    setTimeout(() => $('symbol-search-input').focus(), 30);
    runSymbolSearch('');
  }

  function closeSymbolModal() {
    $('symbol-modal').classList.add('hidden');
  }

  async function runSymbolSearch(query) {
    try {
      const res = await api(`/api/chart/search?q=${encodeURIComponent(query)}`);
      let list = res.data || [];
      if (state.searchCat !== 'ALL') {
        list = list.filter(i => {
          const cat = String(i.category || '').toUpperCase();
          if (state.searchCat === 'Index') return cat.includes('INDEX') || cat.includes('IDX') || cat.includes('STOCK') || cat.includes('EQUITY');
          return cat === state.searchCat.toUpperCase();
        });
      }
      renderSymbolResults(list);
    } catch (e) {
      $('symbol-search-results').innerHTML = `<div class="sym-row"><span>Gagal mencari simbol.</span></div>`;
    }
  }

  function renderSymbolResults(list) {
    const box = $('symbol-search-results');
    box.innerHTML = '';
    if (!list.length) {
      box.innerHTML = `<div class="sym-row"><span>Tidak ada simbol yang cocok.</span></div>`;
      return;
    }
    for (const item of list) {
      const inWl = state.watchlist.some(w => w.symbol === item.symbol);
      const row = document.createElement('div');
      row.className = 'sym-row';
      row.innerHTML = `
        <div class="sym-row-main">
          <div class="sym-row-title">${escapeHtml(item.label)}</div>
          <div class="sym-row-sub mono">${escapeHtml(item.symbol)}</div>
        </div>
        <span class="sym-row-cat">${escapeHtml(item.category || 'Market')}</span>
        <button type="button" class="sym-star-btn ${inWl ? 'saved' : ''}">${inWl ? 'Di Watchlist' : '+ Watchlist'}</button>
      `;
      row.querySelector('.sym-row-main').addEventListener('click', () => {
        closeSymbolModal();
        loadChart(item.symbol, state.timeframe, item.label);
      });
      row.querySelector('.sym-star-btn').addEventListener('click', (e) => {
        const exists = state.watchlist.some(w => w.symbol === item.symbol);
        if (exists) {
          state.watchlist = state.watchlist.filter(w => w.symbol !== item.symbol);
          e.target.textContent = '+ Watchlist';
          e.target.classList.remove('saved');
        } else {
          state.watchlist.push({ symbol: item.symbol, label: item.label, category: item.category });
          e.target.textContent = 'Di Watchlist';
          e.target.classList.add('saved');
        }
        renderWatchlist();
        savePreferences();
        refreshWatchlistQuotes();
      });
      box.appendChild(row);
    }
  }

  // ==================== TEXT MODAL ====================
  function openTextModal(initial, cb) {
    pendingTextCallback = cb;
    $('text-modal-input').value = initial || '';
    $('text-modal').classList.remove('hidden');
    setTimeout(() => $('text-modal-input').focus(), 30);
  }

  function closeTextModal() {
    $('text-modal').classList.add('hidden');
    pendingTextCallback = null;
  }

  // ==================== UI WIRING ====================
  function bindUI() {
    $('auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = $('auth-error');
      errBox.classList.add('hidden');
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: $('auth-username').value.trim(),
            password: $('auth-password').value,
            remember: true
          })
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || 'Login gagal');
        state.token = data.token;
        localStorage.setItem(TOKEN_KEY, data.token);
        state.user = data.user;
        $('user-display').textContent = data.user.displayName || data.user.username;
        $('auth-overlay').classList.add('hidden');
        await bootstrapData();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      }
    });

    $('btn-logout').addEventListener('click', () => {
      localStorage.removeItem(TOKEN_KEY);
      sessionStorage.removeItem(TOKEN_KEY);
      state.token = null;
      stopLiveFeed();
      openAuthOverlay();
    });

    // Timeframes
    document.querySelectorAll('.tf-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        if (btn.dataset.tf === state.timeframe) return;
        loadChart(state.symbol, btn.dataset.tf, state.symbolLabel);
      });
    });

    // Chart style selector
    $('chart-type-select').addEventListener('change', (e) => {
      state.chartType = e.target.value;
      const prevRange = chart ? chart.timeScale().getVisibleLogicalRange() : null;
      renderMainSeriesData();
      if (prevRange) chart.timeScale().setVisibleLogicalRange(prevRange);
      savePreferences();
    });

    // Drawing tool buttons
    document.querySelectorAll('.tool-btn[data-tool]').forEach(btn => {
      btn.addEventListener('click', () => drawManager.setTool(btn.dataset.tool));
    });

    $('btn-magnet').addEventListener('click', (e) => {
      const next = !drawManager.magnet;
      drawManager.setMagnet(next);
      e.currentTarget.classList.toggle('active', next);
      showToast(next ? 'Magnet OHLC aktif' : 'Magnet nonaktif');
    });

    $('btn-toggle-visibility').addEventListener('click', (e) => {
      const next = !drawManager.hideAll;
      drawManager.setHideAll(next);
      e.currentTarget.classList.toggle('active', next);
      showToast(next ? 'Semua garis disembunyikan' : 'Semua garis ditampilkan');
    });

    $('btn-undo').addEventListener('click', handleUndo);

    $('btn-clear-all').addEventListener('click', async () => {
      if (!drawManager.drawings.length) return;
      if (!confirm(`Hapus semua (${drawManager.drawings.length}) garis pada ${state.symbolLabel}?`)) return;
      try {
        await api(`/api/chart/drawings?symbol=${encodeURIComponent(state.symbol)}`, { method: 'DELETE' });
        drawManager.setDrawings([]);
        showToast('Semua garis dihapus');
      } catch (err) {
        showToast(err.message, 'err');
      }
    });

    // Inspector controls
    document.querySelectorAll('#insp-swatches .swatch').forEach(sw => {
      sw.addEventListener('click', () => drawManager.updateSelectedProps({ color: sw.dataset.color }));
    });
    $('insp-color-picker').addEventListener('input', (e) => {
      drawManager.updateSelectedProps({ color: e.target.value });
    });
    $('insp-width').addEventListener('change', (e) => {
      drawManager.updateSelectedProps({ lineWidth: Number(e.target.value) });
    });
    $('insp-style').addEventListener('change', (e) => {
      drawManager.updateSelectedProps({ lineStyle: e.target.value });
    });
    $('insp-edit-text').addEventListener('click', () => {
      const sel = drawManager.getSelected();
      if (!sel) return;
      openTextModal(sel.text || '', (val) => drawManager.updateSelectedProps({ text: val }));
    });
    $('insp-lock').addEventListener('click', () => {
      const sel = drawManager.getSelected();
      if (!sel) return;
      drawManager.updateSelectedProps({ locked: !sel.locked });
    });
    $('insp-delete').addEventListener('click', () => drawManager.deleteSelected());

    // Popovers (Indicators & Backup JSON)
    const togglePop = (btn, pop) => {
      const wasHidden = pop.classList.contains('hidden');
      document.querySelectorAll('.popover').forEach(p => p.classList.add('hidden'));
      if (wasHidden) {
        const rect = btn.getBoundingClientRect();
        pop.style.left = `${Math.max(8, Math.min(window.innerWidth - 225, rect.left))}px`;
        pop.classList.remove('hidden');
      }
    };
    $('btn-indicators').addEventListener('click', (e) => {
      e.stopPropagation();
      togglePop(e.currentTarget, $('indicators-popover'));
    });
    $('btn-backup-menu').addEventListener('click', (e) => {
      e.stopPropagation();
      togglePop(e.currentTarget, $('backup-popover'));
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.popover') && !e.target.closest('.dropdown-wrap')) {
        document.querySelectorAll('.popover').forEach(p => p.classList.add('hidden'));
      }
    });

    document.querySelectorAll('#indicators-popover input[data-ind]').forEach(inp => {
      inp.addEventListener('change', () => {
        state.indicators[inp.dataset.ind] = inp.checked;
        updateIndicatorsSeries();
        updateLegendOHLC(state.bars[state.bars.length - 1]);
        savePreferences();
      });
    });

    // Auto Scale, Log Scale, Fit, Theme, Screenshot, Watchlist toggle
    $('btn-scale-auto').addEventListener('click', () => {
      setAutoScale(!state.autoScale);
      showToast(state.autoScale ? 'Auto Scale aktif' : 'Auto Scale nonaktif (geser sumbu harga manual)');
    });

    $('btn-scale-log').addEventListener('click', (e) => {
      state.logScale = !state.logScale;
      e.currentTarget.classList.toggle('active', state.logScale);
      chart.priceScale('right').applyOptions({
        mode: state.logScale ? LightweightCharts.PriceScaleMode.Logarithmic : LightweightCharts.PriceScaleMode.Normal
      });
    });

    $('btn-scale-fit').addEventListener('click', () => {
      setAutoScale(true);
      setDefaultVisibleRange();
    });

    $('btn-theme').addEventListener('click', () => {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark');
      savePreferences();
    });

    $('btn-screenshot').addEventListener('click', () => {
      if (!chart || typeof chart.takeScreenshot !== 'function') return;
      const canvas = chart.takeScreenshot();
      const link = document.createElement('a');
      link.download = `Skyline_${state.symbol.replace(/[^A-Z0-9]/gi, '_')}_${state.timeframe}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    });

    $('btn-export-json').addEventListener('click', () => {
      const payload = {
        symbol: state.symbol,
        exportedAt: new Date().toISOString(),
        drawings: drawManager.drawings
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `drawings_${state.symbol.replace(/[^A-Z0-9]/gi, '_')}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    $('btn-import-json').addEventListener('click', () => $('input-import-json').click());
    $('input-import-json').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const list = Array.isArray(parsed) ? parsed : (parsed.drawings || []);
        await api('/api/chart/drawings/import', {
          method: 'POST',
          body: JSON.stringify({ symbol: state.symbol, drawings: list })
        });
        const dRes = await api(`/api/chart/drawings?symbol=${encodeURIComponent(state.symbol)}`);
        drawManager.setDrawings(dRes.data || []);
        showToast(`${list.length} gambar di-import`);
      } catch (err) {
        showToast('Gagal import JSON: ' + err.message, 'err');
      }
    });

    $('btn-toggle-watchlist').addEventListener('click', (e) => {
      const panel = $('watchlist-panel');
      const hidden = panel.classList.toggle('hidden');
      e.currentTarget.classList.toggle('active', !hidden);
      setTimeout(() => chart && chart.resize($('tv-chart').clientWidth, $('tv-chart').clientHeight), 20);
    });

    $('btn-retry-load').addEventListener('click', () => loadChart(state.symbol, state.timeframe, state.symbolLabel));

    // Symbol modal
    $('btn-symbol-search').addEventListener('click', openSymbolModal);
    $('btn-wl-add').addEventListener('click', openSymbolModal);
    $('btn-close-symbol-modal').addEventListener('click', closeSymbolModal);
    $('symbol-modal').addEventListener('click', (e) => {
      if (e.target === $('symbol-modal')) closeSymbolModal();
    });
    $('symbol-search-input').addEventListener('input', (e) => {
      clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(() => runSymbolSearch(e.target.value), 180);
    });
    document.querySelectorAll('.cat-chip').forEach(ch => {
      ch.addEventListener('click', () => {
        state.searchCat = ch.dataset.cat;
        document.querySelectorAll('.cat-chip').forEach(c => c.classList.toggle('active', c === ch));
        runSymbolSearch($('symbol-search-input').value);
      });
    });

    // Text modal
    $('btn-close-text-modal').addEventListener('click', closeTextModal);
    $('btn-cancel-text').addEventListener('click', closeTextModal);
    $('text-modal-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = $('text-modal-input').value;
      const cb = pendingTextCallback;
      closeTextModal();
      if (cb) cb(val);
    });

    // Global Keyboard Shortcuts
    document.addEventListener('keydown', (e) => {
      const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
      if (e.key === 'Escape') {
        if (!$('symbol-modal').classList.contains('hidden')) { closeSymbolModal(); return; }
        if (!$('text-modal').classList.contains('hidden')) { closeTextModal(); return; }
        drawManager && drawManager.cancelDraft();
        return;
      }
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (!$('auth-overlay').classList.contains('hidden')) return;

      if (e.key === '/') {
        e.preventDefault();
        openSymbolModal();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (drawManager && drawManager.getSelected()) {
          e.preventDefault();
          drawManager.deleteSelected();
        }
      } else if (e.key.toLowerCase() === 'a') {
        setAutoScale(!state.autoScale);
      } else {
        const map = {
          v: 'select',
          t: 'trendline',
          r: 'ray',
          h: 'hline',
          i: 'vline',
          b: 'rect',
          f: 'fib',
          m: 'ruler',
          x: 'text'
        };
        const tool = map[e.key.toLowerCase()];
        if (tool && drawManager) drawManager.setTool(tool);
        else if (e.key.toLowerCase() === 'g') $('btn-magnet').click();
      }
    });
  }

  async function handleUndo() {
    const item = state.undoStack.pop();
    if (!item) {
      showToast('Tidak ada aksi untuk di-undo');
      return;
    }
    try {
      if (item.action === 'create') {
        await api(`/api/chart/drawings/${encodeURIComponent(item.uid)}`, { method: 'DELETE' });
        drawManager.setDrawings(drawManager.drawings.filter(d => d.uid !== item.uid));
      } else if (item.action === 'delete' && item.drawing) {
        await api('/api/chart/drawings', {
          method: 'POST',
          body: JSON.stringify({ ...item.drawing, symbol: state.symbol })
        });
        drawManager.setDrawings([...drawManager.drawings, item.drawing]);
      }
    } catch (err) {
      showToast('Undo gagal: ' + err.message, 'err');
    }
  }

  async function bootstrapData() {
    await loadPreferences();
    if (!chart) initChart();
    await loadChart(state.symbol, state.timeframe);
    await refreshWatchlistQuotes();
    if (state.quoteTimer) clearInterval(state.quoteTimer);
    state.quoteTimer = setInterval(() => {
      if (!document.hidden && state.token) refreshWatchlistQuotes();
    }, 30000);
  }

  async function start() {
    bindUI();
    if (window.innerWidth <= 820) {
      $('watchlist-panel').classList.add('hidden');
      $('btn-toggle-watchlist').classList.remove('active');
    }
    const ok = await checkAuth();
    if (ok) {
      await bootstrapData();
    }
  }

  document.addEventListener('DOMContentLoaded', start);
})();
