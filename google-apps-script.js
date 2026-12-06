/**
 * SKYLINE EXCHANGE - GOOGLE APPS SCRIPT WEBHOOK SINKRONISASI
 *
 * Script ini dipasang di Google Sheets (Extensions -> Apps Script).
 * Menerima data transaksi dari POS Skyline Exchange dan mencatatnya
 * otomatis ke tab sheet sesuai tanggal transaksi ("1", "2", ..., "31").
 *
 * Mendukung dua format sheet secara otomatis per tab:
 * 1. Format Kasir Harian (BUY & SELL FOREIGN CURRENCY, template Oktober MC Skyline)
 * 2. Format Database Lengkap (DATE, CUSTOMER NAME, ..., INVOICE NUMBER, CURRENCY, AMOUNT, BUY RATE, TOTAL IDR, dst.)
 */

var SCRIPT_VERSION = 'v2.3';

var CORE_HEADERS = [
  'DATE',
  'CUSTOMER NAME',
  'PHONE NUMBER',
  'ID NUMBER',
  'NPWP',
  'COUNTRY',
  'OCCUPATION',
  'GENDER',
  'ADDRESS',
  'INVOICE NUMBER',
  'CURRENCY',
  'AMOUNT',
  'BUY RATE',
  'TOTAL IDR',
  'TYPE',
  'TELLER',
  'PEP',
  'UNDERLYING',
  'PAYMENT METHOD',
  'PAYMENT REF',
  'SOURCE OF FUNDS',
  'PURPOSE',
  'NOTES'
];

var MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
var PAYMENT_LABELS = {
  TUNAI: 'Tunai',
  TRANSFER: 'Transfer Bank',
  QRIS: 'QRIS',
  DEBIT: 'Kartu Debit',
  KREDIT: 'Kartu Kredit',
  EWALLET: 'E-Wallet'
};

function doGet(e) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheets = ss.getSheets().map(function(s) { return s.getName(); });
  return jsonResponse({
    success: true,
    status: 'ONLINE',
    script_version: SCRIPT_VERSION,
    spreadsheet_title: ss.getName(),
    spreadsheet_id: ss.getId(),
    available_tabs: sheets,
    message: 'Skyline Exchange POS Webhook siap menerima sinkronisasi per tab tanggal [' + SCRIPT_VERSION + '].'
  });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ success: false, message: 'Tidak ada data POST yang diterima.' });
    }

    var payload = JSON.parse(e.postData.contents);
    var action = payload.action || 'sync';
    var ss = SpreadsheetApp.getActiveSpreadsheet();

    // 1. PING / TEST CONNECTION
    if (action === 'ping' || action === 'test') {
      var sheets = ss.getSheets().map(function(s) { return s.getName(); });
      return jsonResponse({
        success: true,
        status: 'CONNECTED',
        script_version: SCRIPT_VERSION,
        spreadsheet_title: ss.getName(),
        spreadsheet_id: ss.getId(),
        total_tabs: sheets.length,
        tabs: sheets.slice(0, 15),
        message: 'Koneksi ke Google Sheets "' + ss.getName() + '" Berhasil! [' + SCRIPT_VERSION + ']'
      });
    }

    // 2. SINKRONISASI TRANSAKSI KE TAB SESUAI TANGGAL
    var txList = [];
    if (payload.transactions && Array.isArray(payload.transactions)) {
      txList = payload.transactions;
    } else if (payload.transaction) {
      txList = [payload.transaction];
    } else if (payload.items && payload.receipt_no) {
      txList = [payload];
    }

    if (txList.length === 0) {
      return jsonResponse({ success: false, message: 'Daftar transaksi kosong.' });
    }

    var totalRowsProcessed = 0;
    var tabsAffected = {};

    for (var i = 0; i < txList.length; i++) {
      var res = processSingleTransaction(ss, txList[i]);
      totalRowsProcessed += res.processed;
      if (res.tab) {
        tabsAffected[res.tab] = (tabsAffected[res.tab] || 0) + res.processed;
      }
    }

    var tabNames = Object.keys(tabsAffected);
    var tabSummary = tabNames.map(function(t) {
      return 'Tab "' + t + '": ' + tabsAffected[t] + ' baris';
    }).join(', ');

    return jsonResponse({
      success: true,
      script_version: SCRIPT_VERSION,
      processed: totalRowsProcessed,
      sheet_name: tabNames.join(', '),
      tabs_summary: tabSummary,
      message: 'Berhasil mencatat ' + totalRowsProcessed + ' baris transaksi ke Google Sheets (' + tabSummary + ') [' + SCRIPT_VERSION + '].'
    });
  } catch (error) {
    return jsonResponse({
      success: false,
      message: 'Error Google Apps Script: ' + error.toString()
    });
  }
}

/**
 * Menentukan nomor tab tanggal ("1"-"31") dan string tanggal dari payload POS (WITA)
 * tanpa terpengaruh perbedaan zona waktu server/script.
 */
function resolveDateInfo(tx) {
  var yyyy, mm, dd;

  if (tx.store_day && /^(\d{4})-(\d{2})-(\d{2})/.test(String(tx.store_day))) {
    var mStore = String(tx.store_day).match(/^(\d{4})-(\d{2})-(\d{2})/);
    yyyy = Number(mStore[1]);
    mm = Number(mStore[2]);
    dd = Number(mStore[3]);
  } else if (tx.date && /^(\d{1,2})-([A-Za-z]{3})-(\d{4})/.test(String(tx.date))) {
    var mText = String(tx.date).match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})/);
    dd = Number(mText[1]);
    var monIdx = -1;
    for (var k = 0; k < MONTH_NAMES.length; k++) {
      if (MONTH_NAMES[k].toLowerCase() === mText[2].toLowerCase()) {
        monIdx = k;
        break;
      }
    }
    mm = monIdx >= 0 ? monIdx + 1 : 1;
    yyyy = Number(mText[3]);
  } else if (tx.created_at && /^(\d{4})-(\d{2})-(\d{2})/.test(String(tx.created_at))) {
    var mIso = String(tx.created_at).match(/^(\d{4})-(\d{2})-(\d{2})/);
    yyyy = Number(mIso[1]);
    mm = Number(mIso[2]);
    dd = Number(mIso[3]);
  } else {
    var dObj = tx.created_at ? new Date(tx.created_at) : new Date();
    if (isNaN(dObj.getTime())) dObj = new Date();
    yyyy = dObj.getFullYear();
    mm = dObj.getMonth() + 1;
    dd = dObj.getDate();
  }

  if (tx.day_tab && /^\d{1,2}$/.test(String(tx.day_tab).trim())) {
    dd = Number(String(tx.day_tab).trim());
  }

  var ddPad = ('0' + dd).slice(-2);
  var mmPad = ('0' + mm).slice(-2);
  var mmm = MONTH_NAMES[Math.max(0, Math.min(11, mm - 1))];

  return {
    dayNumber: String(dd),
    dayPadded: ddPad,
    dateDisplay: (tx.date && String(tx.date).trim()) ? String(tx.date).trim() : (ddPad + '-' + mmm + '-' + yyyy),
    dateDmy: ddPad + '/' + mmPad + '/' + yyyy
  };
}

/**
 * Mengambil tab sesuai tanggal ("1"-"31" atau "01"-"31"), atau membuat tab baru jika belum ada
 */
function getOrCreateDateTab(ss, dateInfo) {
  var sheet = ss.getSheetByName(dateInfo.dayNumber) || ss.getSheetByName(dateInfo.dayPadded);
  if (sheet) return sheet;
  return createDateTab(ss, dateInfo.dayNumber);
}

/**
 * Mendeteksi apakah sheet memakai layout harian BUY/SELL (Oktober MC Skyline) atau tabel database datar
 */
function isBuySellTemplateSheet(sheet) {
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow === 0 || lastCol === 0) return false;

  var scanRows = Math.min(lastRow, 50);
  var scanCols = Math.min(lastCol, 8);
  var values = sheet.getRange(1, 1, scanRows, scanCols).getValues();

  var row1A = String(values[0][0] || '').trim().toUpperCase();
  var row1B = String(values[0][1] || '').trim().toUpperCase();
  var row1C = String(values[0][2] || '').trim().toUpperCase();

  if (row1B === 'CUSTOMER NAME') return false;
  if (row1A === 'DATE' && row1B === 'NAME' && row1C === 'CURRENCY') return true;

  for (var r = 0; r < values.length; r++) {
    var colA = String(values[r][0] || '').trim().toUpperCase();
    if (colA.indexOf('SELL FOREIGN') !== -1 || colA.indexOf('MODAL AWAL') !== -1) {
      return true;
    }
  }
  return false;
}

/**
 * Memproses 1 transaksi dan menulis ke tab tanggalnya
 */
function processSingleTransaction(ss, tx) {
  var dateInfo = resolveDateInfo(tx);
  var sheet = getOrCreateDateTab(ss, dateInfo);
  var tabName = sheet.getName();

  var processed = isBuySellTemplateSheet(sheet)
    ? processBuySellTransaction(sheet, tx, dateInfo)
    : processDatabaseTransaction(sheet, tx, dateInfo);

  return { processed: processed, tab: tabName };
}

function normalizeItems(tx) {
  var items = tx.items || [];
  if (items.length === 0 && tx.currency_code) {
    items = [{
      currency_code: tx.currency_code,
      amount: tx.amount,
      rate: tx.rate,
      subtotal_idr: tx.subtotal_idr || tx.total_idr
    }];
  }
  return items;
}

/**
 * Mode 1: Menulis ke tab tanggal format database (header kolom fleksibel mengikuti Row 1)
 */
function processDatabaseTransaction(sheet, tx, dateInfo) {
  ensureDatabaseHeaderRow(sheet);

  var items = normalizeItems(tx);
  var lastCol = Math.max(sheet.getLastColumn(), CORE_HEADERS.length);
  var headerValues = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var headers = [];
  for (var h = 0; h < headerValues.length; h++) {
    var hdr = String(headerValues[h] || '').trim().toUpperCase();
    if (!hdr) break;
    headers.push(hdr);
  }
  if (headers.length === 0) headers = CORE_HEADERS.slice();

  var invColIdx = headers.indexOf('INVOICE NUMBER');
  var currColIdx = headers.indexOf('CURRENCY');
  if (invColIdx < 0) invColIdx = 9;
  if (currColIdx < 0) currColIdx = 10;

  var invoiceNo = String(tx.receipt_no || '').trim();
  var pmCode = String(tx.payment_method || 'TUNAI').toUpperCase().trim();
  var pmLabel = PAYMENT_LABELS[pmCode] || pmCode || 'Tunai';

  var baseFields = {
    'DATE': dateInfo.dateDisplay,
    'CUSTOMER NAME': String(tx.customer_name || 'CASH').toUpperCase().trim(),
    'PHONE NUMBER': String(tx.customer_phone || '').trim(),
    'ID NUMBER': String(tx.customer_id_no || '').trim(),
    'NPWP': String(tx.customer_npwp || '').trim(),
    'COUNTRY': String(tx.customer_nationality || 'INDONESIA').toUpperCase().trim(),
    'OCCUPATION': String(tx.customer_job || '').toUpperCase().trim(),
    'GENDER': String(tx.customer_gender || '').toUpperCase().trim(),
    'ADDRESS': String(tx.customer_address || '').toUpperCase().trim(),
    'INVOICE NUMBER': invoiceNo,
    'TYPE': String(tx.type || 'BELI').toUpperCase().trim(),
    'TRANSACTION TYPE': String(tx.type || 'BELI').toUpperCase().trim(),
    'TELLER': String(tx.teller_name || '').trim(),
    'PEP': tx.is_pep ? 'YA' : 'TIDAK',
    'UNDERLYING': tx.is_underlying ? (tx.underlying_type || 'YA') : 'TIDAK',
    'PAYMENT METHOD': pmLabel,
    'PAYMENT REF': String(tx.payment_ref || '').trim(),
    'SOURCE OF FUNDS': String(tx.source_of_funds || '').trim(),
    'PURPOSE': String(tx.transaction_purpose || '').trim(),
    'NOTES': String(tx.notes || '').trim()
  };

  var lastRow = sheet.getLastRow();
  var existingData = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, headers.length).getValues() : [];

  var amtCol = headers.indexOf('AMOUNT') + 1;
  var rateCol = headers.indexOf('BUY RATE') + 1;
  if (rateCol <= 0) rateCol = headers.indexOf('RATE') + 1;
  var totalCol = headers.indexOf('TOTAL IDR') + 1;
  if (totalCol <= 0) totalCol = headers.indexOf('TOTAL (RP)') + 1;

  var count = 0;
  for (var j = 0; j < items.length; j++) {
    var item = items[j];
    var curr = String(item.currency_code || '').toUpperCase().trim();
    var amount = Number(item.amount) || 0;
    var rate = Number(item.rate) || 0;
    var totalIdr = Number(item.subtotal_idr || (amount * rate)) || 0;

    var rowValues = [];
    for (var c = 0; c < headers.length; c++) {
      var colName = headers[c];
      if (colName === 'CURRENCY') rowValues.push(curr);
      else if (colName === 'AMOUNT') rowValues.push(amount);
      else if (colName === 'BUY RATE' || colName === 'RATE' || colName === 'KURS') rowValues.push(rate);
      else if (colName === 'TOTAL IDR' || colName === 'TOTAL (RP)') rowValues.push(totalIdr);
      else rowValues.push(baseFields.hasOwnProperty(colName) ? baseFields[colName] : '');
    }

    var duplicateRowIndex = -1;
    for (var r = 0; r < existingData.length; r++) {
      var rowInv = String(existingData[r][invColIdx] || '').trim();
      var rowCurr = String(existingData[r][currColIdx] || '').trim();
      if (invoiceNo && rowInv === invoiceNo && rowCurr === curr) {
        duplicateRowIndex = r + 2;
        break;
      }
    }

    var targetRowIdx;
    var isNewRow = duplicateRowIndex <= 0;
    if (!isNewRow) {
      targetRowIdx = duplicateRowIndex;
    } else {
      sheet.appendRow(rowValues);
      targetRowIdx = sheet.getLastRow();
      existingData.push(rowValues);
    }

    writeDatabaseRow(sheet, targetRowIdx, rowValues, isNewRow);

    if (amtCol > 0) sheet.getRange(targetRowIdx, amtCol).setNumberFormat(numFormatFor(amount)).setHorizontalAlignment('right');
    if (rateCol > 0) sheet.getRange(targetRowIdx, rateCol).setNumberFormat(numFormatFor(rate)).setHorizontalAlignment('right');
    if (totalCol > 0) sheet.getRange(targetRowIdx, totalCol).setNumberFormat('#,##0').setHorizontalAlignment('right');
    count++;
  }

  return count;
}

function numFormatFor(val) {
  var n = Number(val) || 0;
  return (Math.round(n) !== n) ? '#,##0.00' : '#,##0';
}

function clearBoldStyle(range, colCount) {
  range.setFontWeight('normal');
  var weights = [];
  for (var i = 0; i < colCount; i++) weights.push('normal');
  if (typeof range.setFontWeights === 'function') {
    range.setFontWeights([weights]);
  }
  try {
    if (typeof SpreadsheetApp !== 'undefined' && typeof SpreadsheetApp.newTextStyle === 'function' && typeof range.setTextStyle === 'function') {
      range.setTextStyle(SpreadsheetApp.newTextStyle().setBold(false).build());
    }
  } catch (e) {
    // Abaikan bila sel bukan teks standar
  }
}

function writeDatabaseRow(sheet, rowIdx, rowValues, isNewRow) {
  var range = sheet.getRange(rowIdx, 1, 1, rowValues.length);
  if (!isNewRow) range.setValues([rowValues]);
  clearBoldStyle(range, rowValues.length);
  var inheritedBg = String(range.getBackground() || '').toLowerCase();
  if (isNewRow || inheritedBg === '#134e4a') {
    range.setBackground(null);
    range.setFontColor('#000000');
    range.setHorizontalAlignment('left');
  }
}

function ensureDatabaseHeaderRow(sheet) {
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(CORE_HEADERS);
    var headerRange = sheet.getRange(1, 1, 1, CORE_HEADERS.length);
    headerRange.setFontWeight('bold');
    headerRange.setBackground('#134E4A');
    headerRange.setFontColor('#FFFFFF');
    headerRange.setHorizontalAlignment('center');
    sheet.setFrozenRows(1);
  }
}

/**
 * Mode 2: Menulis ke tab tanggal format template BUY / SELL FOREIGN CURRENCY
 */
function processBuySellTransaction(sheet, tx, dateInfo) {
  var customerDisplay = String(tx.customer_name || 'CASH').trim();
  if (tx.customer_id_no && String(tx.customer_id_no).trim() !== '') {
    customerDisplay += ' (' + String(tx.customer_id_no).trim() + ')';
  }

  var isBuy = String(tx.type || 'BELI').toUpperCase() === 'BELI';
  var items = normalizeItems(tx);
  var count = 0;

  for (var j = 0; j < items.length; j++) {
    var item = items[j];
    var rowData = {
      date: dateInfo.dateDmy,
      name: customerDisplay,
      currency: String(item.currency_code || '').toUpperCase().trim(),
      rate: Number(item.rate) || 0,
      amount: Number(item.amount) || 0,
      total_rp: Number(item.subtotal_idr || (Number(item.amount) * Number(item.rate))) || 0,
      notes: String(tx.notes || '').trim(),
      receipt_no: String(tx.receipt_no || '').trim(),
      komisi: ''
    };
    if (isBuy) {
      writeBuyRow(sheet, rowData);
    } else {
      writeSellRow(sheet, rowData);
    }
    count++;
  }
  return count;
}

function isSameBuySellRow(cellNote, existingNotes, existingName, existingCurr, existingAmount, data) {
  if (data.receipt_no && cellNote && cellNote.indexOf(data.receipt_no) !== -1 && existingCurr === data.currency) {
    return true;
  }
  if (data.receipt_no && existingNotes && existingNotes.indexOf(data.receipt_no) !== -1 && existingCurr === data.currency) {
    return true;
  }
  if (!cellNote && existingName === data.name && existingCurr === data.currency && existingAmount === data.amount) {
    return true;
  }
  return false;
}

function writeTemplateRow(sheet, rowIdx, values, receiptNo, clearBg) {
  var range = sheet.getRange(rowIdx, 1, 1, values.length);
  var formats = ['@', '@', '@', numFormatFor(values[3]), numFormatFor(values[4]), '#,##0', '@'];
  if (values.length >= 8) formats.push('@');
  if (typeof range.setNumberFormats === 'function') {
    range.setNumberFormats([formats.slice(0, values.length)]);
  }
  range.setValues([values]);
  clearBoldStyle(range, values.length);
  sheet.getRange(rowIdx, 1).setNumberFormat('@').setHorizontalAlignment('left');
  sheet.getRange(rowIdx, 2).setNumberFormat('@').setHorizontalAlignment('left');
  sheet.getRange(rowIdx, 3).setNumberFormat('@').setHorizontalAlignment('center');
  sheet.getRange(rowIdx, 4).setNumberFormat(numFormatFor(values[3])).setHorizontalAlignment('right');
  sheet.getRange(rowIdx, 5).setNumberFormat(numFormatFor(values[4])).setHorizontalAlignment('right');
  sheet.getRange(rowIdx, 6).setNumberFormat('#,##0').setHorizontalAlignment('right');
  if (clearBg) range.setBackground(null);
  if (receiptNo) sheet.getRange(rowIdx, 1).setNote(receiptNo);
}

function writeBuyRow(sheet, data) {
  var lastRow = sheet.getLastRow();
  var dataRange = sheet.getRange(1, 1, Math.max(lastRow, 30), 8).getValues();
  var values = [data.date, data.name, data.currency, data.rate, data.amount, data.total_rp, data.notes, data.komisi];

  var totalRowIdx = -1;
  for (var r = 0; r < dataRange.length; r++) {
    var colA = String(dataRange[r][0] || '').trim().toUpperCase();
    if (colA === 'TOTAL' || colA.indexOf('SELL FOREIGN') !== -1) {
      totalRowIdx = r + 1;
      break;
    }
  }

  var searchEnd = totalRowIdx > 0 ? totalRowIdx - 1 : Math.min(lastRow, 25);
  var notesCol = sheet.getRange(1, 1, Math.max(searchEnd, 1), 1).getNotes();
  for (var i = 1; i < searchEnd; i++) {
    if (i < dataRange.length) {
      var cellNote = (notesCol[i] && notesCol[i][0]) ? String(notesCol[i][0]) : '';
      if (isSameBuySellRow(cellNote, String(dataRange[i][6] || ''), String(dataRange[i][1] || '').trim(), String(dataRange[i][2] || '').trim(), Number(dataRange[i][4]) || 0, data)) {
        writeTemplateRow(sheet, i + 1, values, data.receipt_no, false);
        return;
      }
    }
  }

  var emptySlotIdx = -1;
  for (var k = 1; k < searchEnd; k++) {
    if (k < dataRange.length) {
      var cVal = String(dataRange[k][2] || '').trim();
      var nVal = String(dataRange[k][1] || '').trim();
      if (cVal === '' && nVal === '') {
        emptySlotIdx = k + 1;
        break;
      }
    }
  }

  if (emptySlotIdx > 0) {
    writeTemplateRow(sheet, emptySlotIdx, values, data.receipt_no, false);
  } else if (totalRowIdx > 0) {
    sheet.insertRowBefore(totalRowIdx);
    writeTemplateRow(sheet, totalRowIdx, values, data.receipt_no, true);
  } else {
    sheet.appendRow(values);
    writeTemplateRow(sheet, sheet.getLastRow(), values, data.receipt_no, true);
  }
}

function writeSellRow(sheet, data) {
  var lastRow = sheet.getLastRow();
  var maxScan = Math.max(lastRow, 50);
  var dataRange = sheet.getRange(1, 1, maxScan, 8).getValues();
  var values = [data.date, data.name, data.currency, data.rate, data.amount, data.total_rp, data.notes];

  var sellHeaderIdx = -1;
  var sellDataStartIdx = -1;
  var sellEndIdx = -1;

  for (var r = 0; r < dataRange.length; r++) {
    var colA = String(dataRange[r][0] || '').trim().toUpperCase();
    if (colA.indexOf('SELL FOREIGN') !== -1) {
      sellHeaderIdx = r + 1;
      sellDataStartIdx = sellHeaderIdx + 2;
      continue;
    }
    if (sellHeaderIdx !== -1 && (colA.indexOf('MODAL AWAL') !== -1 || colA === 'TOTAL')) {
      sellEndIdx = r + 1;
      break;
    }
  }

  if (sellHeaderIdx === -1) {
    sheet.appendRow(['SELL FOREIGN CURRENCY']);
    sheet.appendRow(['DATE', 'NAME', 'CURRENCY', 'RATE', 'AMOUNT', 'TOTAL (RP)', 'NOTES']);
    sheet.appendRow(values);
    writeTemplateRow(sheet, sheet.getLastRow(), values, data.receipt_no, true);
    return;
  }

  if (sellEndIdx === -1) sellEndIdx = lastRow + 1;

  var notesCol = sheet.getRange(1, 1, Math.max(sellEndIdx, 1), 1).getNotes();
  for (var i = sellDataStartIdx - 1; i < sellEndIdx - 1; i++) {
    if (i < dataRange.length) {
      var cellNote = (notesCol[i] && notesCol[i][0]) ? String(notesCol[i][0]) : '';
      if (isSameBuySellRow(cellNote, String(dataRange[i][6] || ''), String(dataRange[i][1] || '').trim(), String(dataRange[i][2] || '').trim(), Number(dataRange[i][4]) || 0, data)) {
        writeTemplateRow(sheet, i + 1, values, data.receipt_no, false);
        return;
      }
    }
  }

  var emptySlotIdx = -1;
  for (var k = sellDataStartIdx - 1; k < sellEndIdx - 1; k++) {
    if (k < dataRange.length) {
      var cVal = String(dataRange[k][2] || '').trim();
      var nVal = String(dataRange[k][1] || '').trim();
      if (cVal === '' && nVal === '') {
        emptySlotIdx = k + 1;
        break;
      }
    }
  }

  if (emptySlotIdx > 0) {
    writeTemplateRow(sheet, emptySlotIdx, values, data.receipt_no, false);
  } else {
    sheet.insertRowBefore(sellEndIdx);
    writeTemplateRow(sheet, sellEndIdx, values, data.receipt_no, true);
  }
}

/**
 * Membuat tab baru untuk tanggal tertentu jika belum ada
 */
function createDateTab(ss, dayNumber) {
  var template = ss.getSheetByName('1') || ss.getSheetByName('01') || ss.getSheetByName('6') || ss.getSheets()[0];
  if (template && isBuySellTemplateSheet(template)) {
    var newSheet = template.copyTo(ss);
    newSheet.setName(dayNumber);
    cleanTemplateSheet(newSheet);
    return newSheet;
  }

  var created = ss.insertSheet(dayNumber);
  ensureDatabaseHeaderRow(created);
  return created;
}

function cleanTemplateSheet(sheet) {
  try {
    var data = sheet.getRange(1, 1, Math.min(sheet.getLastRow(), 50), 8).getValues();
    var inBuy = true;
    for (var r = 1; r < data.length; r++) {
      var colA = String(data[r][0] || '').trim().toUpperCase();
      if (colA === 'TOTAL') {
        inBuy = false;
        continue; // Keep BUY TOTAL row and =SUM() formula intact
      }
      if (colA.indexOf('SELL FOREIGN') !== -1) {
        inBuy = false;
        continue;
      }
      if (colA.indexOf('MODAL AWAL') !== -1) break;
      if (inBuy && r >= 1) {
        var buyClear = sheet.getRange(r + 1, 2, 1, 7).clearContent();
        clearBoldStyle(buyClear, 7);
        var buyColA = sheet.getRange(r + 1, 1).clearNote();
        clearBoldStyle(buyColA, 1);
        sheet.getRange(r + 1, 4, 1, 3).setNumberFormat('#,##0');
      } else if (!inBuy && colA !== 'DATE') {
        var sellClear = sheet.getRange(r + 1, 2, 1, 6).clearContent();
        clearBoldStyle(sellClear, 6);
        var sellColA = sheet.getRange(r + 1, 1).clearNote();
        clearBoldStyle(sellColA, 1);
        sheet.getRange(r + 1, 4, 1, 3).setNumberFormat('#,##0');
      }
    }
  } catch (err) {
    // Abaikan error minor pembersihan
  }
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
