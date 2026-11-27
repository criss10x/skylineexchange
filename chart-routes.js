/* Skyline Private Charting API & Routing Module */
"use strict";

const express = require('express');
const path = require('node:path');
const db = require('./pos-db.js');

const router = express.Router();

// ==================== AUTH MIDDLEWARE ====================
function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  let token = null;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7);
  } else if (req.query && req.query.token) {
    token = req.query.token;
  }

  if (!token) {
    return res.status(401).json({ success: false, message: 'Autentikasi dibutuhkan. Silakan login terlebih dahulu.' });
  }

  const payload = db.verifyToken(token);
  if (!payload) {
    return res.status(401).json({ success: false, message: 'Sesi login telah berakhir atau tidak valid. Silakan login kembali.' });
  }

  req.user = payload;
  next();
}

// ==================== ENTRY POINT ====================
router.get(['/chart', '/chart/'], (req, res) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.join(__dirname, 'views', 'chart.html'));
});

// ==================== MARKET DATA HELPERS ====================
const VALID_INTERVALS = new Set(['5m', '15m', '1h', '4h', '1d', '1w']);
const INTERVAL_SECONDS = {
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
  '1w': 604800
};
const klineCache = new Map();
const quoteCache = new Map();
let binanceSymbolsCache = { ts: 0, list: [] };

const DEFAULT_WATCHLIST = [
  { symbol: 'BINANCE:BTCUSDT', label: 'BTC / USDT', category: 'Crypto' },
  { symbol: 'BINANCE:ETHUSDT', label: 'ETH / USDT', category: 'Crypto' },
  { symbol: 'BINANCE:SOLUSDT', label: 'SOL / USDT', category: 'Crypto' },
  { symbol: 'BINANCE:PAXGUSDT', label: 'PAXG / USDT (Gold)', category: 'Metal' },
  { symbol: 'YF:GC=F', label: 'Gold (COMEX)', category: 'Metal' },
  { symbol: 'YF:EURUSD=X', label: 'EUR / USD', category: 'Forex' },
  { symbol: 'YF:GBPUSD=X', label: 'GBP / USD', category: 'Forex' },
  { symbol: 'YF:JPY=X', label: 'USD / JPY', category: 'Forex' },
  { symbol: 'YF:USDIDR=X', label: 'USD / IDR', category: 'Forex' },
  { symbol: 'YF:AUDIDR=X', label: 'AUD / IDR', category: 'Forex' },
  { symbol: 'YF:SGDIDR=X', label: 'SGD / IDR', category: 'Forex' }
];

const CURATED_CATALOG = [
  ...DEFAULT_WATCHLIST,
  { symbol: 'BINANCE:BNBUSDT', label: 'BNB / USDT', category: 'Crypto' },
  { symbol: 'BINANCE:XRPUSDT', label: 'XRP / USDT', category: 'Crypto' },
  { symbol: 'BINANCE:DOGEUSDT', label: 'DOGE / USDT', category: 'Crypto' },
  { symbol: 'BINANCE:ADAUSDT', label: 'ADA / USDT', category: 'Crypto' },
  { symbol: 'BINANCE:AVAXUSDT', label: 'AVAX / USDT', category: 'Crypto' },
  { symbol: 'BINANCE:LINKUSDT', label: 'LINK / USDT', category: 'Crypto' },
  { symbol: 'BINANCE:SUIUSDT', label: 'SUI / USDT', category: 'Crypto' },
  { symbol: 'YF:EURIDR=X', label: 'EUR / IDR', category: 'Forex' },
  { symbol: 'YF:GBPIDR=X', label: 'GBP / IDR', category: 'Forex' },
  { symbol: 'YF:JPYIDR=X', label: 'JPY / IDR', category: 'Forex' },
  { symbol: 'YF:MYRIDR=X', label: 'MYR / IDR', category: 'Forex' },
  { symbol: 'YF:CNYIDR=X', label: 'CNY / IDR', category: 'Forex' },
  { symbol: 'YF:SI=F', label: 'Silver (COMEX)', category: 'Metal' },
  { symbol: 'YF:DX-Y.NYB', label: 'US Dollar Index (DXY)', category: 'Index' },
  { symbol: 'YF:^JKSE', label: 'IHSG (IDX Composite)', category: 'Index' },
  { symbol: 'YF:BBCA.JK', label: 'Bank Central Asia (BBCA)', category: 'IDX' },
  { symbol: 'YF:BBRI.JK', label: 'Bank Rakyat Indonesia (BBRI)', category: 'IDX' },
  { symbol: 'YF:NVDA', label: 'NVIDIA (NVDA)', category: 'US Stock' },
  { symbol: 'YF:AAPL', label: 'Apple (AAPL)', category: 'US Stock' }
];

function parseSymbol(raw) {
  const clean = String(raw || '').trim().toUpperCase();
  if (!clean) return { source: 'BINANCE', ticker: 'BTCUSDT', canonical: 'BINANCE:BTCUSDT' };
  const idx = clean.indexOf(':');
  if (idx !== -1) {
    const source = clean.slice(0, idx);
    const ticker = clean.slice(idx + 1);
    return { source, ticker, canonical: `${source}:${ticker}` };
  }
  if (/^[A-Z0-9]{4,14}(USDT|USDC|BTC|ETH|FDUSD)$/.test(clean)) {
    return { source: 'BINANCE', ticker: clean, canonical: `BINANCE:${clean}` };
  }
  return { source: 'YF', ticker: clean, canonical: `YF:${clean}` };
}

function inferPrecision(bars, ticker) {
  if (/EURUSD|GBPUSD|AUDUSD|NZDUSD|USDCAD|USDCHF/i.test(ticker)) {
    return { precision: 5, minMove: 0.00001 };
  }
  if (/IDR=X|JPY=X|GC=F|PAXG/i.test(ticker)) {
    return { precision: 2, minMove: 0.01 };
  }
  const lastClose = bars.length ? bars[bars.length - 1].close : 100;
  if (lastClose >= 1000) return { precision: 2, minMove: 0.01 };
  if (lastClose >= 10) return { precision: 3, minMove: 0.001 };
  if (lastClose >= 1) return { precision: 4, minMove: 0.0001 };
  if (lastClose >= 0.01) return { precision: 5, minMove: 0.00001 };
  return { precision: 8, minMove: 0.00000001 };
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(id);
  }
}

async function fetchBinanceKlines(ticker, interval, limit, beforeSec) {
  const safeTicker = encodeURIComponent(ticker.replace(/[^A-Z0-9]/g, ''));
  const safeLimit = Math.min(Math.max(Number(limit) || 500, 50), 1000);
  const hosts = ['https://data-api.binance.vision', 'https://api.binance.com'];
  const endParam = Number.isFinite(beforeSec) && beforeSec > 0
    ? `&endTime=${Math.floor(beforeSec - 1) * 1000}`
    : '';

  let raw = null;
  let lastErr = null;
  for (const host of hosts) {
    try {
      raw = await fetchJsonWithTimeout(
        `${host}/api/v3/klines?symbol=${safeTicker}&interval=${encodeURIComponent(interval)}&limit=${safeLimit}${endParam}`
      );
      if (Array.isArray(raw)) break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!Array.isArray(raw)) {
    throw new Error(`Gagal memuat data Binance (${ticker}): ${lastErr ? lastErr.message : 'respons tidak valid'}`);
  }

  const bars = raw
    .map(k => ({
      time: Math.floor(Number(k[0]) / 1000),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]) || 0
    }))
    .filter(b => Number.isFinite(b.time) && Number.isFinite(b.open) && Number.isFinite(b.close))
    .filter(b => !Number.isFinite(beforeSec) || b.time < beforeSec);

  return {
    bars,
    hasMore: raw.length >= safeLimit,
    meta: {
      source: 'BINANCE',
      ticker,
      ...inferPrecision(bars, ticker)
    }
  };
}

function normalizeBucketTime(tsSec, interval) {
  if (interval === '1w') {
    // Align to Monday 00:00 UTC (1970-01-05 is Monday = 345600)
    const offset = 345600;
    return Math.floor((tsSec - offset) / 604800) * 604800 + offset;
  }
  const step = INTERVAL_SECONDS[interval] || 3600;
  return Math.floor(tsSec / step) * step;
}

async function fetchYahooKlines(ticker, interval, limit, beforeSec) {
  const nowSec = Math.floor(Date.now() / 1000);
  const safeLimit = Math.min(Math.max(Number(limit) || 500, 50), 1000);

  const yfIntervalMap = {
    '5m': '5m',
    '15m': '15m',
    '1h': '1h',
    '4h': '1h',
    '1d': '1d',
    '1w': '1wk'
  };
  const yfInterval = yfIntervalMap[interval] || '1h';

  let queryParams;
  let reachedMaxHistory = false;

  if (Number.isFinite(beforeSec) && beforeSec > 0) {
    const period2 = Math.floor(beforeSec);
    let spanSec;
    let maxAgeSec = Infinity;
    if (interval === '5m' || interval === '15m') {
      spanSec = 20 * 86400;
      maxAgeSec = 58 * 86400;
    } else if (interval === '1h' || interval === '4h') {
      spanSec = 150 * 86400;
      maxAgeSec = 720 * 86400;
    } else if (interval === '1d') {
      spanSec = 5 * 365 * 86400;
    } else {
      spanSec = 12 * 365 * 86400;
    }

    const oldestAllowed = nowSec - maxAgeSec;
    if (period2 <= oldestAllowed) {
      return {
        bars: [],
        hasMore: false,
        meta: { source: 'YF', ticker, ...inferPrecision([], ticker) }
      };
    }
    const period1 = Math.max(0, oldestAllowed > 0 ? Math.max(oldestAllowed, period2 - spanSec) : period2 - spanSec);
    if (period1 <= oldestAllowed && Number.isFinite(maxAgeSec)) reachedMaxHistory = true;
    queryParams = `interval=${yfInterval}&period1=${period1}&period2=${period2}`;
  } else {
    const rangeMap = {
      '5m': '1mo',
      '15m': '1mo',
      '1h': '6mo',
      '4h': '1y',
      '1d': '5y',
      '1w': '10y'
    };
    queryParams = `interval=${yfInterval}&range=${rangeMap[interval] || '6mo'}`;
  }

  const encoded = encodeURIComponent(ticker);
  const hosts = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];

  let payload = null;
  let lastErr = null;
  for (const host of hosts) {
    try {
      payload = await fetchJsonWithTimeout(
        `${host}/v8/finance/chart/${encoded}?${queryParams}`,
        { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' } }
      );
      if (payload && payload.chart && Array.isArray(payload.chart.result) && payload.chart.result[0]) {
        break;
      }
    } catch (err) {
      lastErr = err;
    }
  }

  const result = payload && payload.chart && payload.chart.result && payload.chart.result[0];
  if (!result) {
    if (Number.isFinite(beforeSec)) {
      return { bars: [], hasMore: false, meta: { source: 'YF', ticker, ...inferPrecision([], ticker) } };
    }
    const yfErr = payload && payload.chart && payload.chart.error && payload.chart.error.description;
    throw new Error(yfErr || `Simbol "${ticker}" tidak ditemukan di Yahoo Finance (${lastErr ? lastErr.message : 'no data'}).`);
  }

  const timestamps = result.timestamp || [];
  const quote = (result.indicators && result.indicators.quote && result.indicators.quote[0]) || {};
  const opens = quote.open || [];
  const highs = quote.high || [];
  const lows = quote.low || [];
  const closes = quote.close || [];
  const volumes = quote.volume || [];

  // Bucket timestamps strictly onto the interval grid and enforce OHLC invariants
  const buckets = new Map();
  for (let i = 0; i < timestamps.length; i++) {
    const t = Number(timestamps[i]);
    const o = Number(opens[i]);
    const h = Number(highs[i]);
    const l = Number(lows[i]);
    const c = Number(closes[i]);
    const v = Number(volumes[i]) || 0;
    if (!Number.isFinite(t) || !Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) {
      continue;
    }
    if (o <= 0 || h <= 0 || l <= 0 || c <= 0) continue;

    const bucketTime = normalizeBucketTime(t, interval);
    if (Number.isFinite(beforeSec) && bucketTime >= beforeSec) continue;

    const fixedHigh = Math.max(o, h, l, c);
    const fixedLow = Math.min(o, h, l, c);
    const existing = buckets.get(bucketTime);
    if (!existing) {
      buckets.set(bucketTime, {
        time: bucketTime,
        open: o,
        high: fixedHigh,
        low: fixedLow,
        close: c,
        volume: v
      });
    } else {
      existing.high = Math.max(existing.high, fixedHigh);
      existing.low = Math.min(existing.low, fixedLow);
      existing.close = c;
      existing.volume += v;
    }
  }

  let bars = Array.from(buckets.values()).sort((a, b) => a.time - b.time);
  if (bars.length > safeLimit) {
    bars = bars.slice(bars.length - safeLimit);
  }

  const meta = result.meta || {};
  const prec = inferPrecision(bars, ticker);
  return {
    bars,
    hasMore: !reachedMaxHistory && bars.length > 0,
    meta: {
      source: 'YF',
      ticker,
      currency: meta.currency || '',
      exchangeName: meta.exchangeName || '',
      regularMarketPrice: Number(meta.regularMarketPrice) || (bars.length ? bars[bars.length - 1].close : null),
      ...prec
    }
  };
}

async function getKlinesCached(canonicalSymbol, interval, limit, beforeSec) {
  const { source, ticker, canonical } = parseSymbol(canonicalSymbol);
  const safeInterval = VALID_INTERVALS.has(interval) ? interval : '1h';
  const beforeKey = Number.isFinite(beforeSec) && beforeSec > 0 ? Math.floor(beforeSec) : 'latest';
  const cacheKey = `${canonical}:${safeInterval}:${limit || 500}:${beforeKey}`;
  const ttlMs = beforeKey !== 'latest'
    ? 120000
    : (source === 'BINANCE' ? (safeInterval === '5m' || safeInterval === '15m' ? 8000 : 20000) : 30000);

  const cached = klineCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < ttlMs) {
    return cached.data;
  }

  const data = source === 'BINANCE'
    ? await fetchBinanceKlines(ticker, safeInterval, limit, Number.isFinite(beforeSec) ? beforeSec : undefined)
    : await fetchYahooKlines(ticker, safeInterval, limit, Number.isFinite(beforeSec) ? beforeSec : undefined);

  klineCache.set(cacheKey, { ts: Date.now(), data });
  if (klineCache.size > 300) {
    const oldestKey = klineCache.keys().next().value;
    klineCache.delete(oldestKey);
  }
  return data;
}

async function getQuickQuote(canonicalSymbol) {
  const { source, ticker, canonical } = parseSymbol(canonicalSymbol);
  const cached = quoteCache.get(canonical);
  if (cached && Date.now() - cached.ts < 20000) {
    return cached.data;
  }

  let quote = { symbol: canonical, price: null, changePct: null };
  try {
    if (source === 'BINANCE') {
      const data = await fetchJsonWithTimeout(
        `https://data-api.binance.vision/api/v3/ticker/24hr?symbol=${encodeURIComponent(ticker)}`,
        {},
        6000
      );
      quote = {
        symbol: canonical,
        price: Number(data.lastPrice) || null,
        changePct: Number.isFinite(Number(data.priceChangePercent)) ? Number(data.priceChangePercent) : null
      };
    } else {
      const payload = await fetchJsonWithTimeout(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=5d`,
        { headers: { 'User-Agent': 'Mozilla/5.0' } },
        6000
      );
      const res0 = payload && payload.chart && payload.chart.result && payload.chart.result[0];
      const meta = res0 && res0.meta;
      if (meta) {
        const price = Number(meta.regularMarketPrice);
        const prev = Number(meta.chartPreviousClose || meta.previousClose);
        const changePct = (Number.isFinite(price) && Number.isFinite(prev) && prev > 0)
          ? ((price - prev) / prev) * 100
          : null;
        quote = { symbol: canonical, price: Number.isFinite(price) ? price : null, changePct };
      }
    }
  } catch (e) {
    // Keep null quote on transient upstream errors
  }

  quoteCache.set(canonical, { ts: Date.now(), data: quote });
  return quote;
}

async function getBinanceSymbolList() {
  if (binanceSymbolsCache.list.length && Date.now() - binanceSymbolsCache.ts < 6 * 3600 * 1000) {
    return binanceSymbolsCache.list;
  }
  try {
    const info = await fetchJsonWithTimeout('https://data-api.binance.vision/api/v3/exchangeInfo?permissions=SPOT', {}, 8000);
    if (info && Array.isArray(info.symbols)) {
      const list = info.symbols
        .filter(s => s.status === 'TRADING' && (s.quoteAsset === 'USDT' || s.quoteAsset === 'USDC' || s.quoteAsset === 'BTC'))
        .map(s => ({
          symbol: `BINANCE:${s.symbol}`,
          label: `${s.baseAsset} / ${s.quoteAsset}`,
          category: 'Crypto'
        }));
      binanceSymbolsCache = { ts: Date.now(), list };
      return list;
    }
  } catch (e) {}
  return [];
}

// ==================== MARKET DATA ROUTES ====================
router.get('/api/chart/klines', requireAuth, async (req, res) => {
  try {
    const symbol = req.query.symbol || 'BINANCE:BTCUSDT';
    const interval = req.query.interval || '1h';
    const limit = Number(req.query.limit) || 500;
    const before = req.query.before !== undefined ? Number(req.query.before) : undefined;
    const result = await getKlinesCached(symbol, interval, limit, Number.isFinite(before) ? before : undefined);
    res.json({ success: true, symbol: parseSymbol(symbol).canonical, interval, ...result });
  } catch (err) {
    res.status(502).json({ success: false, message: err.message });
  }
});

router.post('/api/chart/quotes', requireAuth, async (req, res) => {
  try {
    const symbols = Array.isArray(req.body && req.body.symbols) ? req.body.symbols.slice(0, 40) : [];
    const results = await Promise.all(symbols.map(s => getQuickQuote(s)));
    const map = {};
    for (const q of results) {
      map[q.symbol] = q;
    }
    res.json({ success: true, data: map });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/api/chart/search', requireAuth, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    if (!q) {
      return res.json({ success: true, data: CURATED_CATALOG });
    }
    const qUpper = q.toUpperCase();
    const seen = new Set();
    const matches = [];
    const pushItem = (item) => {
      if (!item || !item.symbol || seen.has(item.symbol)) return;
      seen.add(item.symbol);
      matches.push(item);
    };

    for (const item of CURATED_CATALOG) {
      if (item.symbol.includes(qUpper) || item.label.toUpperCase().includes(qUpper) || item.category.toUpperCase().includes(qUpper)) {
        pushItem(item);
      }
    }

    const [binanceList, yfSearch] = await Promise.all([
      getBinanceSymbolList(),
      fetchJsonWithTimeout(
        `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=10&newsCount=0`,
        { headers: { 'User-Agent': 'Mozilla/5.0' } },
        5000
      ).catch(() => null)
    ]);

    for (const b of binanceList) {
      if (matches.length >= 30) break;
      if (b.symbol.includes(qUpper) || b.label.toUpperCase().includes(qUpper)) {
        pushItem(b);
      }
    }

    if (yfSearch && Array.isArray(yfSearch.quotes)) {
      for (const y of yfSearch.quotes) {
        if (matches.length >= 40) break;
        if (!y.symbol) continue;
        pushItem({
          symbol: `YF:${y.symbol.toUpperCase()}`,
          label: y.shortname || y.longname || y.symbol,
          category: y.quoteType || y.exchDisp || 'Market'
        });
      }
    }

    res.json({ success: true, data: matches.slice(0, 40) });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ==================== DRAWINGS PERSISTENCE (UNLIMITED) ====================
router.get('/api/chart/drawings/counts', requireAuth, (req, res) => {
  try {
    const rows = db.prepare(`
      SELECT symbol, COUNT(*) as cnt
      FROM chart_drawings
      WHERE user_id = ?
      GROUP BY symbol
    `).all(req.user.userId);
    const counts = {};
    for (const r of rows) counts[r.symbol] = r.cnt;
    res.json({ success: true, data: counts });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/api/chart/drawings', requireAuth, (req, res) => {
  try {
    const symbol = parseSymbol(req.query.symbol).canonical;
    const rows = db.prepare(`
      SELECT drawing_uid, symbol, timeframe, type, data, created_at, updated_at
      FROM chart_drawings
      WHERE user_id = ? AND symbol = ?
      ORDER BY id ASC
    `).all(req.user.userId, symbol);

    const parsed = rows.map(r => {
      let dataObj = {};
      try { dataObj = JSON.parse(r.data); } catch (e) {}
      return {
        uid: r.drawing_uid,
        symbol: r.symbol,
        timeframe: r.timeframe,
        type: r.type,
        ...dataObj,
        createdAt: r.created_at,
        updatedAt: r.updated_at
      };
    });
    res.json({ success: true, data: parsed });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/api/chart/drawings', requireAuth, (req, res) => {
  try {
    const { uid, symbol, timeframe, type, ...rest } = req.body || {};
    if (!uid || !symbol || !type) {
      return res.status(400).json({ success: false, message: 'uid, symbol, dan type wajib diisi.' });
    }
    const canonical = parseSymbol(symbol).canonical;
    const now = new Date().toISOString();
    const payloadJson = JSON.stringify(rest);
    db.prepare(`
      INSERT INTO chart_drawings (user_id, drawing_uid, symbol, timeframe, type, data, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, drawing_uid) DO UPDATE SET
        timeframe = excluded.timeframe,
        type = excluded.type,
        data = excluded.data,
        updated_at = excluded.updated_at
    `).run(req.user.userId, String(uid), canonical, String(timeframe || 'ALL'), String(type), payloadJson, now, now);

    res.json({ success: true, uid: String(uid) });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/api/chart/drawings/:uid', requireAuth, (req, res) => {
  try {
    const drawingUid = String(req.params.uid || '').trim();
    const existing = db.prepare('SELECT id, data, timeframe, type FROM chart_drawings WHERE user_id = ? AND drawing_uid = ?')
      .get(req.user.userId, drawingUid);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Drawing tidak ditemukan.' });
    }
    const { timeframe, type, symbol, uid, createdAt, updatedAt, ...rest } = req.body || {};
    const now = new Date().toISOString();
    db.prepare(`
      UPDATE chart_drawings
      SET timeframe = ?, type = ?, data = ?, updated_at = ?
      WHERE user_id = ? AND drawing_uid = ?
    `).run(
      String(timeframe || existing.timeframe),
      String(type || existing.type),
      JSON.stringify(rest),
      now,
      req.user.userId,
      drawingUid
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/api/chart/drawings/import', requireAuth, (req, res) => {
  try {
    const { symbol, drawings } = req.body || {};
    if (!symbol || !Array.isArray(drawings)) {
      return res.status(400).json({ success: false, message: 'symbol dan array drawings wajib diisi.' });
    }
    const canonical = parseSymbol(symbol).canonical;
    const now = new Date().toISOString();
    const stmt = db.prepare(`
      INSERT INTO chart_drawings (user_id, drawing_uid, symbol, timeframe, type, data, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, drawing_uid) DO UPDATE SET
        timeframe = excluded.timeframe,
        type = excluded.type,
        data = excluded.data,
        updated_at = excluded.updated_at
    `);
    let count = 0;
    db.exec('BEGIN');
    try {
      for (const d of drawings) {
        if (!d || !d.uid || !d.type) continue;
        const { uid, symbol: _s, timeframe, type, createdAt: _c, updatedAt: _u, ...rest } = d;
        stmt.run(req.user.userId, String(uid), canonical, String(timeframe || 'ALL'), String(type), JSON.stringify(rest), now, now);
        count++;
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    res.json({ success: true, imported: count });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/api/chart/drawings/:uid', requireAuth, (req, res) => {
  try {
    const drawingUid = String(req.params.uid || '').trim();
    db.prepare('DELETE FROM chart_drawings WHERE user_id = ? AND drawing_uid = ?')
      .run(req.user.userId, drawingUid);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/api/chart/drawings', requireAuth, (req, res) => {
  try {
    const symbol = req.query.symbol ? parseSymbol(req.query.symbol).canonical : null;
    if (!symbol) {
      return res.status(400).json({ success: false, message: 'Parameter symbol wajib diisi.' });
    }
    db.prepare('DELETE FROM chart_drawings WHERE user_id = ? AND symbol = ?')
      .run(req.user.userId, symbol);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ==================== USER PREFERENCES & WATCHLIST ====================
const DEFAULT_INDICATORS = {
  volume: true,
  ema20: true,
  ema50: true,
  ema200: false,
  sma20: false,
  sma50: false,
  chartType: 'candle'
};

router.get('/api/chart/preferences', requireAuth, (req, res) => {
  try {
    const row = db.prepare('SELECT * FROM chart_preferences WHERE user_id = ?').get(req.user.userId);
    if (!row) {
      return res.json({
        success: true,
        data: {
          watchlist: DEFAULT_WATCHLIST,
          lastSymbol: 'BINANCE:BTCUSDT',
          lastTimeframe: '1h',
          indicators: DEFAULT_INDICATORS,
          theme: 'dark'
        }
      });
    }
    let watchlist = DEFAULT_WATCHLIST;
    let indicators = DEFAULT_INDICATORS;
    try { watchlist = JSON.parse(row.watchlist); } catch (e) {}
    try { indicators = { ...DEFAULT_INDICATORS, ...JSON.parse(row.indicators) }; } catch (e) {}
    // Replace legacy broken YF:XAUUSD=X entry if present
    if (Array.isArray(watchlist)) {
      watchlist = watchlist.map(w => (
        w && w.symbol === 'YF:XAUUSD=X'
          ? { symbol: 'BINANCE:PAXGUSDT', label: 'PAXG / USDT (Gold)', category: 'Metal' }
          : w
      ));
    }
    res.json({
      success: true,
      data: {
        watchlist: Array.isArray(watchlist) && watchlist.length ? watchlist : DEFAULT_WATCHLIST,
        lastSymbol: row.last_symbol === 'YF:XAUUSD=X' ? 'YF:GC=F' : (row.last_symbol || 'BINANCE:BTCUSDT'),
        lastTimeframe: row.last_timeframe || '1h',
        indicators,
        theme: row.theme === 'light' ? 'light' : 'dark'
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/api/chart/preferences', requireAuth, (req, res) => {
  try {
    const body = req.body || {};
    const existing = db.prepare('SELECT * FROM chart_preferences WHERE user_id = ?').get(req.user.userId);
    const watchlist = Array.isArray(body.watchlist)
      ? JSON.stringify(body.watchlist.slice(0, 60))
      : (existing ? existing.watchlist : JSON.stringify(DEFAULT_WATCHLIST));
    const lastSymbol = body.lastSymbol
      ? parseSymbol(body.lastSymbol).canonical
      : (existing ? existing.last_symbol : 'BINANCE:BTCUSDT');
    const lastTimeframe = VALID_INTERVALS.has(body.lastTimeframe)
      ? body.lastTimeframe
      : (existing ? existing.last_timeframe : '1h');
    const indicators = body.indicators && typeof body.indicators === 'object'
      ? JSON.stringify(body.indicators)
      : (existing ? existing.indicators : JSON.stringify(DEFAULT_INDICATORS));
    const theme = body.theme === 'light' || body.theme === 'dark'
      ? body.theme
      : (existing ? existing.theme : 'dark');
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO chart_preferences (user_id, watchlist, last_symbol, last_timeframe, indicators, theme, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        watchlist = excluded.watchlist,
        last_symbol = excluded.last_symbol,
        last_timeframe = excluded.last_timeframe,
        indicators = excluded.indicators,
        theme = excluded.theme,
        updated_at = excluded.updated_at
    `).run(req.user.userId, watchlist, lastSymbol, lastTimeframe, indicators, theme, now);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
