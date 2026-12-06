/**
 * Skyline Exchange - Bluetooth ESC/POS Thermal Printer Driver
 * Supports Web Bluetooth API with chunked BLE transmission, 80mm & 58mm formatting,
 * and comprehensive GATT service discovery.
 */

class BluetoothPrinter {
  constructor() {
    this.device = null;
    this.server = null;
    this.characteristic = null;
    this.isConnected = false;
    this.onStatusChange = null;

    // Comprehensive list of Bluetooth Thermal Printer GATT Services
    this.serviceUUIDs = [
      // 1. HM-10 / CC2541 UART (Widely used in Goojprt, Panda, PT-210, MPT-II, POS-5802, Eppos, Iware, etc.)
      '0000ffe0-0000-1000-8000-00805f9b34fb',
      // 2. Generic BLE POS Services
      '0000ff00-0000-1000-8000-00805f9b34fb',
      '0000fff0-0000-1000-8000-00805f9b34fb',
      '0000e0ff-0000-1000-8000-00805f9b34fb',
      // 3. Standard Printer GATT Services
      '000018f0-0000-1000-8000-00805f9b34fb',
      '000018f1-0000-1000-8000-00805f9b34fb',
      // 4. Microchip / ISSC Transparent UART
      '49535343-fe7d-4ae5-8fa9-9fafd205e455',
      // 5. PosBank / Xprinter
      'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
      // 6. Nordic UART Service (NUS) - used in Zebra, Star Micronics, modern BLE 5 printers
      '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
      // 7. Tencent / Asian BLE POS standard
      '0000fee7-0000-1000-8000-00805f9b34fb',
      // 8. Other portable thermal printer chipsets (ZJiang, GPrinter, Feasycom)
      '0000af30-0000-1000-8000-00805f9b34fb',
      '0000ae00-0000-1000-8000-00805f9b34fb',
      '0000fd00-0000-1000-8000-00805f9b34fb'
    ];
  }

  isSupported() {
    return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
  }

  updateStatus(status, text) {
    if (this.onStatusChange) {
      this.onStatusChange({ connected: this.isConnected, status, text });
    }
  }

  async connect() {
    if (!this.isSupported()) {
      if (typeof window !== 'undefined' && window.isSecureContext === false) {
        throw new Error('Web Bluetooth membutuhkan koneksi aman HTTPS atau localhost.');
      }
      throw new Error('Web Bluetooth tidak didukung di browser ini. Gunakan Google Chrome atau Microsoft Edge di PC/Android.');
    }

    try {
      this.updateStatus('connecting', 'Mencari printer Bluetooth...');

      this.device = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: this.serviceUUIDs
      });

      this.device.addEventListener('gattserverdisconnected', () => {
        this.isConnected = false;
        this.server = null;
        this.characteristic = null;
        this.updateStatus('disconnected', 'Printer terputus');
      });

      if (!this.device.gatt) {
        throw new Error('Perangkat tidak memiliki modul GATT Bluetooth yang kompatibel.');
      }

      this.server = await this.device.gatt.connect();
      this.updateStatus('discovering', 'Menghubungkan ke layanan printer...');

      // Find compatible writable characteristic from recognized services
      let foundChar = null;
      for (const serviceUuid of this.serviceUUIDs) {
        try {
          const service = await this.server.getPrimaryService(serviceUuid);
          const characteristics = await service.getCharacteristics();
          for (const c of characteristics) {
            if (c.properties.write || c.properties.writeWithoutResponse) {
              foundChar = c;
              break;
            }
          }
        } catch {
          // Continue searching other services
        }
        if (foundChar) break;
      }

      if (!foundChar) {
        // Fallback: search all available services exposed by device
        try {
          const services = await this.server.getPrimaryServices();
          for (const service of services) {
            try {
              const characteristics = await service.getCharacteristics();
              for (const c of characteristics) {
                if (c.properties.write || c.properties.writeWithoutResponse) {
                  foundChar = c;
                  break;
                }
              }
            } catch {
              // Ignore single service inspection failure
            }
            if (foundChar) break;
          }
        } catch {
          // Fallback discovery completed
        }
      }

      if (!foundChar) {
        throw new Error('Gagal menemukan jalur tulis printer. Pastikan printer dalam keadaan menyala dan mendukung Bluetooth.');
      }

      this.characteristic = foundChar;
      this.isConnected = true;
      const deviceName = this.device.name || 'Thermal Printer';
      this.updateStatus('connected', `Terhubung: ${deviceName}`);
      return deviceName;
    } catch (err) {
      this.isConnected = false;
      this.updateStatus('error', err.message);
      throw err;
    }
  }

  async disconnect() {
    if (this.device && this.device.gatt && this.device.gatt.connected) {
      await this.device.gatt.disconnect();
    }
    this.isConnected = false;
    this.device = null;
    this.server = null;
    this.characteristic = null;
    this.updateStatus('disconnected', 'Printer terputus');
  }

  // Format Helper: fixed width padding (default 48 for 80mm, 32 for 58mm)
  static padLine(left, right, width = 48) {
    const l = String(left || '');
    const r = String(right || '');
    // Too long for one row: value goes right-aligned on its own row instead of being split by the printer
    if (l.length + r.length + 1 > width) {
      return l + '\n' + BluetoothPrinter.wrapText(r, width).split('\n').map(x => x.padStart(width)).join('\n');
    }
    return l + ' '.repeat(width - l.length - r.length) + r;
  }

  // Word-wrap each line to the paper width (long words are hard-split)
  static wrapText(text, width) {
    return String(text).split('\n').map(line => {
      if (line.length <= width) return line;
      const out = [];
      let cur = '';
      for (let word of line.split(' ')) {
        while (word.length > width) {
          if (cur) { out.push(cur); cur = ''; }
          out.push(word.slice(0, width));
          word = word.slice(width);
        }
        if (!cur) cur = word;
        else if (cur.length + 1 + word.length <= width) cur += ' ' + word;
        else { out.push(cur); cur = word; }
      }
      if (cur) out.push(cur);
      return out.join('\n');
    }).join('\n');
  }

  static centerLine(text, width = 48) {
    const str = String(text || '').slice(0, width);
    const leftPad = Math.floor((width - str.length) / 2);
    const rightPad = width - str.length - leftPad;
    return ' '.repeat(Math.max(0, leftPad)) + str + ' '.repeat(Math.max(0, rightPad));
  }

  /**
   * Format 4-Column Table:
   * Prevents digit truncation by allocating sufficient columns and wrapping when numbers are wide.
   * 80mm (48 chars): Valas(6), Jml(10), Kurs(12), Subtotal(20) = 48
   * 58mm (32 chars): 2-line layout or single-line when compact.
   */
  static formatTableRow(valas, jml, kurs, subtotal, width = 48) {
    const sVal = String(valas || '');
    const sJml = String(jml || '');
    const sKurs = String(kurs || '');
    const sSub = String(subtotal || '');

    if (width === 32) {
      // 58mm compact layout
      const singleLine = `${sVal.padEnd(5)} ${sJml.padStart(6)} ${sKurs.padStart(7)} ${sSub.padStart(11)}`;
      if (singleLine.length <= 32 && sVal.length <= 5 && sJml.length <= 6 && sKurs.length <= 7 && sSub.length <= 11) {
        return singleLine;
      }
      // Clean 2-line format guarantees zero clipped numbers on narrow 58mm paper
      const line1 = `${sVal} x ${sJml} @ ${sKurs}`;
      const line2 = sSub.padStart(32);
      return `${line1}\n${line2}`;
    }

    if (width === 33) {
      // 76mm Dot Matrix layout (33 columns, iWare DM-76H): Valas(5), Qty(5), Rate(7), Subtotal(13) = 30 + 3 spaces = 33
      const c1 = sVal.padEnd(5);
      const c2 = sJml.padStart(5);
      const c3 = sKurs.padStart(7);
      const c4 = sSub.padStart(13);
      if (sVal.length <= 5 && sJml.length <= 5 && sKurs.length <= 7 && sSub.length <= 13) {
        return `${c1} ${c2} ${c3} ${c4}`;
      }
      const line1 = `${sVal} x ${sJml} @ ${sKurs}`;
      const line2 = sSub.padStart(33);
      return `${line1}\n${line2}`;
    }

    // 80mm standard POS layout (48 chars)
    if (sVal.length <= 6 && sJml.length <= 10 && sKurs.length <= 12 && sSub.length <= 20) {
      const c1 = sVal.padEnd(6);
      const c2 = sJml.padStart(10);
      const c3 = sKurs.padStart(12);
      const c4 = sSub.padStart(20);
      return `${c1}${c2}${c3}${c4}`;
    }

    // Wrap if amounts or rates are unusually large
    const line1 = `${sVal} x ${sJml} @ ${sKurs}`;
    const line2 = sSub.padStart(48);
    return `${line1}\n${line2}`;
  }

  static toAscii(str) {
    return String(str).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7E\n]/g, '?');
  }

  /**
   * Convert image URL, SVG, or data-URL to monochrome 1-bit ESC/POS raster bit-image
   * Command: GS v 0 0 xL xH yL yH (Standard Epson/POS raster format)
   */
  static async convertImageToRaster(imgSrc, maxWidth = 256) {
    if (typeof window === 'undefined' || typeof document === 'undefined' || !imgSrc) return null;
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 1500); // 1.5s safeguard timeout
      try {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          clearTimeout(timer);
          try {
            let w = img.naturalWidth || img.width || maxWidth;
            let h = img.naturalHeight || img.height || maxWidth;
            if (w > maxWidth) {
              h = Math.round((h * maxWidth) / w);
              w = maxWidth;
            }
            // Align width to multiple of 8 (required for byte boundaries)
            w = Math.floor(w / 8) * 8;
            if (w <= 0 || h <= 0) return resolve(null);

            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);

            const imgData = ctx.getImageData(0, 0, w, h);
            const pixels = imgData.data;
            const xBytes = w / 8;
            const xL = xBytes & 0xff;
            const xH = (xBytes >> 8) & 0xff;
            const yL = h & 0xff;
            const yH = (h >> 8) & 0xff;

            // GS v 0 0 xL xH yL yH
            const rasterBytes = [0x1D, 0x76, 0x30, 0x00, xL, xH, yL, yH];

            for (let y = 0; y < h; y++) {
              for (let x = 0; x < xBytes; x++) {
                let byte = 0;
                for (let b = 0; b < 8; b++) {
                  const pxIndex = ((y * w) + (x * 8 + b)) * 4;
                  const r = pixels[pxIndex];
                  const g = pixels[pxIndex + 1];
                  const bVal = pixels[pxIndex + 2];
                  const a = pixels[pxIndex + 3];
                  // If alpha transparent, consider white; otherwise calculate luminance
                  const luminance = (a < 128) ? 255 : (0.299 * r + 0.587 * g + 0.114 * bVal);
                  if (luminance < 165) {
                    byte |= (0x80 >> b);
                  }
                }
                rasterBytes.push(byte);
              }
            }
            resolve(rasterBytes);
          } catch (e) {
            resolve(null);
          }
        };
        img.onerror = () => {
          clearTimeout(timer);
          resolve(null);
        };
        img.src = imgSrc;
      } catch (err) {
        clearTimeout(timer);
        resolve(null);
      }
    });
  }

  /**
   * Build Raw ESC/POS bytes for 80mm or 58mm receipt with Dual Language support (ID / EN)
   */
  async buildEscPos(data, settings, lang = 'id') {
    const isEn = lang === 'en';
    const paperSize = settings.paper_size || '76';
    const is80 = paperSize === '80';
    const is76 = paperSize === '76';
    const is58 = paperSize === '58';
    const isDotMatrix = is76; // 76mm roll is standard impact / dot matrix (Epson TM-U220)
    const width = is80 ? 48 : (is76 ? 33 : 32); // 76 mm dot matrix (iWare DM-76H): 33 columns
    const dividerDash = '-'.repeat(width);
    const dividerDouble = '='.repeat(width);

    const encoder = new TextEncoder();
    const bytes = [];

    const addBytes = (...arr) => bytes.push(...arr);
    const addText = (str) => {
      const encoded = encoder.encode(BluetoothPrinter.toAscii(str));
      for (let i = 0; i < encoded.length; i++) {
        bytes.push(encoded[i]);
      }
    };
    const addLine = (str = '') => {
      addText(BluetoothPrinter.wrapText(str, width) + '\n');
    };

    // Color switcher for dot matrix printers with 2-color ribbon (ERC-38B/R)
    // ESC r 0 = Black, ESC r 1 = Red
    const setColor = (color) => {
      if (isDotMatrix) {
        addBytes(0x1B, 0x72, color === 'red' ? 0x01 : 0x00);
      }
    };

    // ESC @ - Initialize printer
    addBytes(0x1B, 0x40);

    // ESC 2 - Default line spacing (1/6 inch)
    addBytes(0x1B, 0x32);

    if (isDotMatrix) {
      // ESC M 0 - Select Font A (33 columns on a 76mm roll, iWare DM-76H)
      addBytes(0x1B, 0x4D, 0x00);
      // ESC r 0 - Ensure default black ribbon color
      addBytes(0x1B, 0x72, 0x00);
      // ESC e 2 - Reverse feed 2 lines: pulls back part of the blank gap left between the tear bar and the head
      addBytes(0x1B, 0x65, 0x02);
    } else {
      // ESC t 0 - Select Code Page 437 (Standard ASCII / European) for thermal printers
      addBytes(0x1B, 0x74, 0x00);
    }

    // Center alignment
    addBytes(0x1B, 0x61, 0x01);

    // Thermal Receipt Logo (if enabled and NOT dot matrix)
    // IMPORTANT: Dot Matrix impact printers (like Epson TM-U220) DO NOT support GS v 0 thermal raster.
    // Sending GS v 0 to dot matrix prints endless sheets of random gibberish.
    const showLogo = !isDotMatrix && (settings.store_show_rcpt_logo === undefined || settings.store_show_rcpt_logo === null
      ? true
      : (settings.store_show_rcpt_logo === '1' || settings.store_show_rcpt_logo === true || settings.store_show_rcpt_logo === 1));

    if (showLogo) {
      const activeLogo = settings.store_logo || '/assets/logo.svg';
      const logoSize = settings.store_rcpt_logo_size || 'medium';
      let logoWidth = is80 ? 256 : 200;
      if (logoSize === 'small') logoWidth = is80 ? 192 : 152;
      else if (logoSize === 'large') logoWidth = is80 ? 320 : 240;

      try {
        const rasterBytes = await BluetoothPrinter.convertImageToRaster(activeLogo, logoWidth);
        if (rasterBytes && rasterBytes.length > 0) {
          addBytes(...rasterBytes);
          addLine(''); // spacing
        }
      } catch (err) {
        console.warn('ESC/POS raster conversion skipped:', err);
      }
    }

    // Header: Store Name (Center, Double Height & Width, Emphasized)
    addBytes(0x1B, 0x61, 0x01); // Center
    addBytes(0x1B, 0x21, 0x30); // Double height + double width
    addLine(settings.store_name || 'SKYLINE EXCHANGE');
    if (settings.store_company) {
      addBytes(0x1B, 0x21, 0x00); // Normal size
      addLine(settings.store_company);
    }
    addBytes(0x1B, 0x21, 0x00); // Normal size

    // Subheader Address & Contact
    addLine(settings.store_address || 'Jl. Bypass Ngurah Rai No. 4X, Kuta, Bali');
    addLine(`WA: ${settings.store_phone || '+6285-122-777-970'}`);

    if (settings.show_permit === '1' && settings.store_permit) {
      addLine(`${isEn ? 'License' : 'Izin KUPVA'}: ${settings.store_permit}`);
    }
    if (settings.store_npwp) addLine(`NPWP: ${settings.store_npwp}`);

    // Divider
    addLine(dividerDash);

    // Left Align for Transaction Info
    addBytes(0x1B, 0x61, 0x00); // Left align
    addLine(BluetoothPrinter.padLine(isEn ? 'Receipt No' : 'No. Struk', data.receipt_no, width));
    addLine(BluetoothPrinter.padLine(isEn ? 'Date & Time' : 'Tgl & Jam', data.created_at_formatted, width));
    const txTypeStr = data.type === 'BELI' 
      ? (isEn ? 'BUY CURRENCY' : 'BELI VALAS (BUY)') 
      : (isEn ? 'SELL CURRENCY' : 'JUAL VALAS (SELL)');
    setColor('red'); // Red ribbon on dot matrix for clear transaction type
    addLine(BluetoothPrinter.padLine(isEn ? 'Type' : 'Tipe Transaksi', txTypeStr, width));
    setColor('black');
    addLine(BluetoothPrinter.padLine('Teller', data.teller_name, width));

    // Customer Data
    addLine(dividerDash);
    addLine(BluetoothPrinter.padLine(isEn ? 'Customer' : 'Nama Customer', (data.customer_name || '-').toUpperCase(), width));
    if (data.customer_phone) {
      addLine(BluetoothPrinter.padLine(isEn ? 'Phone No' : 'No. Telepon', data.customer_phone, width));
    }
    if (data.customer_id_no) {
      addLine(BluetoothPrinter.padLine(isEn ? 'Passport / ID' : 'No. ID/KTP/Paspor', data.customer_id_no, width));
    }
    if (data.customer_nationality) {
      addLine(BluetoothPrinter.padLine(isEn ? 'Nationality' : 'Kewarganegaraan', String(data.customer_nationality).toUpperCase(), width));
    }
    if (data.customer_npwp) {
      addLine(BluetoothPrinter.padLine('NPWP', String(data.customer_npwp).toUpperCase(), width));
    }
    if (data.customer_job) {
      addLine(BluetoothPrinter.padLine(isEn ? 'Occupation' : 'Pekerjaan', String(data.customer_job).toUpperCase(), width));
    }
    if (data.customer_gender) {
      const gUpper = String(data.customer_gender).toUpperCase();
      const isFemale = gUpper.includes('PEREMPUAN') || gUpper.includes('FEMALE') || gUpper === 'P' || gUpper === 'WANITA';
      const formattedGender = isEn ? (isFemale ? 'FEMALE' : 'MALE') : (isFemale ? 'PEREMPUAN' : 'LAKI-LAKI');
      addLine(BluetoothPrinter.padLine(isEn ? 'Gender' : 'Jenis Kelamin', formattedGender, width));
    }
    if (data.customer_address) {
      addLine(BluetoothPrinter.padLine(isEn ? 'Address' : 'Alamat', String(data.customer_address).toUpperCase(), width));
    }
    if (data.is_pep) {
      addLine(BluetoothPrinter.padLine('PEP / EDD', isEn ? 'HIGH RISK (APPROVED)' : 'YA (DIREKSI ACC)', width));
      if (data.pep_institution) {
        addLine(BluetoothPrinter.padLine(isEn ? 'Institution' : 'Instansi PEP', String(data.pep_institution).toUpperCase(), width));
      }
      if (data.source_of_funds || data.transaction_purpose) {
        const src = data.source_of_funds || '-';
        const pur = data.transaction_purpose || '-';
        addLine(`${isEn ? 'Source' : 'Sumber'}: ${src} | ${isEn ? 'Purpose' : 'Tujuan'}: ${pur}`);
      }
    }
    if (data.is_underlying) {
      addLine(BluetoothPrinter.padLine(isEn ? 'Underlying Doc' : 'Dokumen Underlying', (data.underlying_type || 'UNDERLYING').toUpperCase(), width));
      if (data.underlying_doc_no) {
        addLine(BluetoothPrinter.padLine(isEn ? 'Doc No' : 'No. Dokumen', String(data.underlying_doc_no).toUpperCase(), width));
      }
    }
    if (data.is_delivery) {
      addLine(BluetoothPrinter.padLine(isEn ? 'Service' : 'Layanan', isEn ? 'DELIVERY SERVICE' : 'DELIVERY (ANTAR)', width));
      if (data.delivery_address) {
        addLine(`${isEn ? 'Address' : 'Alamat'}: ${data.delivery_address}`);
      }
    }

    // Table Header 4 Columns
    addLine(dividerDouble);
    addLine(BluetoothPrinter.formatTableRow(isEn ? 'CURR' : 'VALAS', isEn ? 'QTY' : 'JML', isEn ? 'RATE' : 'KURS', 'SUB TOTAL', width));
    addLine(dividerDash);

    // Table Rows
    if (Array.isArray(data.items)) {
      for (const item of data.items) {
        const valas = item.currency_code;
        const jml = item.amount.toLocaleString(isEn ? 'en-US' : 'id-ID');
        const kurs = item.rate.toLocaleString('id-ID');
        const subtotal = 'Rp ' + item.subtotal_idr.toLocaleString('id-ID');
        addLine(BluetoothPrinter.formatTableRow(valas, jml, kurs, subtotal, width));
      }
    }

    // Total Calculation
    addLine(dividerDouble);
    addBytes(0x1B, 0x21, 0x08); // Emphasized (bold)
    setColor('red'); // Highlight Total IDR in red ribbon on dot matrix
    addLine(BluetoothPrinter.padLine('TOTAL IDR', 'Rp ' + data.total_idr.toLocaleString('id-ID'), width));
    setColor('black');
    addBytes(0x1B, 0x21, 0x00); // Normal
    const methodLabels = {
      TUNAI: isEn ? 'Cash' : 'Tunai',
      TRANSFER: isEn ? 'Bank Transfer' : 'Transfer Bank',
      QRIS: 'QRIS',
      DEBIT: isEn ? 'Debit Card' : 'Kartu Debit',
      KREDIT: isEn ? 'Credit Card' : 'Kartu Kredit',
      EWALLET: 'E-Wallet'
    };
    const pmKey = String(data.payment_method || 'TUNAI').toUpperCase();
    addLine(BluetoothPrinter.padLine(isEn ? 'METHOD' : 'METODE', methodLabels[pmKey] || pmKey, width));
    if (pmKey !== 'TUNAI' && data.payment_ref) {
      addLine(BluetoothPrinter.padLine('BANK/REF', String(data.payment_ref).trim().slice(0, Math.max(12, width - 10)), width));
    }
    // BELI: the cashier pays the customer, so payment / change lines do not apply
    if (data.type !== 'BELI') {
      addLine(BluetoothPrinter.padLine(isEn ? 'PAYMENT' : 'PEMBAYARAN', 'Rp ' + data.paid_amount.toLocaleString('id-ID'), width));
      if (pmKey === 'TUNAI') {
        addLine(BluetoothPrinter.padLine(isEn ? 'CHANGE' : 'KEMBALIAN', 'Rp ' + data.change_amount.toLocaleString('id-ID'), width));
      }
    }
    addLine(dividerDash);

    // Signatures (Teller & Customer)
    addLine('');
    const signLeftHead = is80 ? '        Teller' : '    Teller';
    const signRightHead = is80 ? 'Customer        ' : 'Customer    ';
    addLine(BluetoothPrinter.padLine(signLeftHead, signRightHead, width));
    addLine('');
    addLine('');
    addLine('');

    const tellerSignature = `( ${(data.teller_name || 'TELLER').toUpperCase()} )`;
    const customerSignature = `( ${(data.customer_signature_name || data.customer_name || 'CUSTOMER').toUpperCase()} )`;
    addLine(BluetoothPrinter.padLine(tellerSignature, customerSignature, width));

    // Footer / Disclaimer
    addLine('');
    addBytes(0x1B, 0x61, 0x01); // Center align
    if (isEn) {
      addLine('* Please check your banknotes before leaving the counter.');
      addLine('* Exchanged currency cannot be returned or refunded.');
      addLine('THANK YOU FOR YOUR VISIT');
    } else {
      addLine('* ' + (settings.disclaimer_1 || 'Periksa fisik uang sebelum meninggalkan kasir.'));
      addLine('* ' + (settings.disclaimer_2 || 'Uang yang sudah ditukar tidak dapat dikembalikan.'));
      addLine('TERIMA KASIH ATAS KUNJUNGAN ANDA');
    }

    // Feed and Paper Cut / Tear space
    if (isDotMatrix) {
      // Last line must pass the tear bar, which sits well above the impact head (iWare DM-76H): feed 9 lines
      addLine('\n'.repeat(8));
      // Epson TM-U220 Auto-Cutter: ESC m (Partial cut) and GS V 1
      addBytes(0x1B, 0x6D);
    } else {
      addLine('\n\n\n\n');
      addBytes(0x1D, 0x56, 0x41, 0x10); // Partial cut for thermal
    }

    // Cash drawer kick out pulse (ESC p 0 25 250) on receipt complete
    addBytes(0x1B, 0x70, 0x00, 0x19, 0xFA);

    return new Uint8Array(bytes);
  }

  /**
   * Build Test ESC/POS sample receipt to verify printer connectivity and paper width
   */
  async buildTestEscPos(settings, lang = 'id') {
    const isEn = lang === 'en';
    const paperSize = settings.paper_size || '76';
    const is80 = paperSize === '80';
    const is76 = paperSize === '76';
    const is58 = paperSize === '58';
    const isDotMatrix = is76;
    const width = is80 ? 48 : (is76 ? 33 : 32); // 76 mm dot matrix (iWare DM-76H): 33 columns
    const dividerDash = '-'.repeat(width);
    const dividerDouble = '='.repeat(width);

    const encoder = new TextEncoder();
    const bytes = [];
    const addBytes = (...arr) => bytes.push(...arr);
    const addText = (str) => {
      const encoded = encoder.encode(BluetoothPrinter.toAscii(str));
      for (let i = 0; i < encoded.length; i++) bytes.push(encoded[i]);
    };
    const addLine = (str = '') => addText(BluetoothPrinter.wrapText(str, width) + '\n');

    // Initialize and Code Page 437
    addBytes(0x1B, 0x40);
    addBytes(0x1B, 0x74, 0x00);

    // Center alignment
    addBytes(0x1B, 0x61, 0x01);

    // Color switcher for 2-color ribbon
    const setColor = (color) => {
      if (isDotMatrix) {
        addBytes(0x1B, 0x72, color === 'red' ? 0x01 : 0x00);
      }
    };

    if (isDotMatrix) {
      addBytes(0x1B, 0x4D, 0x00); // Font A (33 col)
      addBytes(0x1B, 0x72, 0x00); // Black
      addBytes(0x1B, 0x65, 0x02); // Reverse feed 2 lines (smaller top gap)
    }

    // Thermal Receipt Logo (if enabled and NOT dot matrix)
    const showLogo = !isDotMatrix && (settings.store_show_rcpt_logo === undefined || settings.store_show_rcpt_logo === null
      ? true
      : (settings.store_show_rcpt_logo === '1' || settings.store_show_rcpt_logo === true || settings.store_show_rcpt_logo === 1));

    if (showLogo) {
      const activeLogo = settings.store_logo || '/assets/logo.svg';
      const logoSize = settings.store_rcpt_logo_size || 'medium';
      let logoWidth = is80 ? 256 : 200;
      if (logoSize === 'small') logoWidth = is80 ? 192 : 152;
      else if (logoSize === 'large') logoWidth = is80 ? 320 : 240;

      try {
        const rasterBytes = await BluetoothPrinter.convertImageToRaster(activeLogo, logoWidth);
        if (rasterBytes && rasterBytes.length > 0) {
          addBytes(...rasterBytes);
          addLine(''); // spacing
        }
      } catch (err) {
        console.warn('ESC/POS raster conversion skipped in test receipt:', err);
      }
    }

    // Header
    addBytes(0x1B, 0x61, 0x01); // Center
    addBytes(0x1B, 0x21, 0x30); // Double height & width
    addLine(settings.store_name || 'SKYLINE EXCHANGE');
    if (settings.store_company) {
      addBytes(0x1B, 0x21, 0x00); // Normal size
      addLine(settings.store_company);
    }
    addBytes(0x1B, 0x21, 0x00);
    addLine(settings.store_address || 'Jl. Bypass Ngurah Rai No. 4X, Kuta, Bali');
    addLine(`WA: ${settings.store_phone || '+6285-122-777-970'}`);

    addLine(dividerDash);
    addBytes(0x1B, 0x21, 0x08);
    addLine(isEn ? '*** PRINTER TEST ***' : '*** TES PRINTER ***');
    addBytes(0x1B, 0x21, 0x00);
    addLine(dividerDash);

    // Left Align Info
    addBytes(0x1B, 0x61, 0x00);
    const now = new Date();
    const timeStr = now.toLocaleDateString(isEn ? 'en-US' : 'id-ID') + ' ' + now.toLocaleTimeString(isEn ? 'en-US' : 'id-ID');
    addLine(BluetoothPrinter.padLine(isEn ? 'Status' : 'Status', isEn ? 'CONNECTED OK' : 'TERHUBUNG OK', width));
    addLine(BluetoothPrinter.padLine(isEn ? 'Paper Size' : 'Ukuran Kertas', is80 ? '80 mm (48 Kolom)' : (is76 ? '76 mm (33 Kolom)' : '58 mm (32 Kolom)'), width));
    addLine(BluetoothPrinter.padLine(isEn ? 'Date & Time' : 'Tanggal & Waktu', timeStr, width));
    addLine(BluetoothPrinter.padLine(isEn ? 'Mode' : 'Mode', isDotMatrix ? 'ESC/POS DOT MATRIX' : 'ESC/POS THERMAL', width));

    addLine(dividerDouble);
    addLine(BluetoothPrinter.formatTableRow(isEn ? 'CURR' : 'VALAS', isEn ? 'QTY' : 'JML', isEn ? 'RATE' : 'KURS', 'SUB TOTAL', width));
    addLine(dividerDash);
    addLine(BluetoothPrinter.formatTableRow('USD', '100', '16,350', 'Rp 1,635,000', width));
    addLine(dividerDouble);
    addBytes(0x1B, 0x21, 0x08);
    addLine(BluetoothPrinter.padLine('TOTAL IDR', 'Rp 1,635,000', width));
    addBytes(0x1B, 0x21, 0x00);
    addLine(dividerDash);

    // Footer
    addBytes(0x1B, 0x61, 0x01);
    addLine('');
    addLine(isEn ? 'Printer is ready for the cashier.' : 'Printer siap untuk transaksi kasir.');
    addLine('SKYLINE EXCHANGE POS');
    if (isDotMatrix) {
      addLine('\n'.repeat(8)); // 9 lines so the last text passes the tear bar
      addBytes(0x1B, 0x6D); // TM-U220 partial cut
    } else {
      addLine('\n\n\n\n');
      addBytes(0x1D, 0x56, 0x41, 0x10);
    }

    // Cash drawer kick out pulse
    addBytes(0x1B, 0x70, 0x00, 0x19, 0xFA);

    return new Uint8Array(bytes);
  }

  /**
   * Send ESC/POS bytes to Bluetooth printer in chunked packets (20-byte safe BLE MTU)
   */
  async print(escPosBytes) {
    if (!this.isConnected || !this.characteristic) {
      throw new Error('Printer belum terhubung via Bluetooth.');
    }

    this.updateStatus('printing', 'Mengirim data ke printer...');

    // 20 bytes is the universally safe BLE ATT MTU default (23 bytes minus 3 header bytes)
    const CHUNK_SIZE = 20;
    const props = this.characteristic.properties || {};
    const canWriteWithoutResponse = Boolean(props.writeWithoutResponse);
    const hasWriteWithoutResponseMethod = typeof this.characteristic.writeValueWithoutResponse === 'function';

    for (let offset = 0; offset < escPosBytes.length; offset += CHUNK_SIZE) {
      const chunk = escPosBytes.slice(offset, offset + CHUNK_SIZE);
      let written = false;

      if (canWriteWithoutResponse && hasWriteWithoutResponseMethod) {
        try {
          await this.characteristic.writeValueWithoutResponse(chunk);
          written = true;
        } catch {
          written = false;
        }
      }

      if (!written) {
        if (typeof this.characteristic.writeValueWithResponse === 'function') {
          await this.characteristic.writeValueWithResponse(chunk);
        } else {
          await this.characteristic.writeValue(chunk);
        }
      }

      // 25ms delay to prevent buffer overflow on low-cost thermal printer chips
      await new Promise(r => setTimeout(r, 25));
    }

    this.updateStatus('connected', `Terhubung: ${this.device ? (this.device.name || 'Thermal Printer') : 'Printer'}`);
    return true;
  }
}

if (typeof window !== 'undefined') {
  window.BluetoothPrinter = BluetoothPrinter;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = BluetoothPrinter;
}
