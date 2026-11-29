/**
 * Prints market instruments (certificates, vouchers) on a thermal printer
 * from the registry. A print counts only when the job was dispatched and the
 * printer did not report a fault: money is never debited without paper.
 */
const STYLE = {
  title: { align: 'center', size: { width: 2, height: 2 }, style: { bold: true } },
  big: { align: 'center', size: { width: 3, height: 3 }, style: { bold: true } },
  small: { align: 'center', font: 'b' },
};

export function instrumentPrintJob(lines, { id }) {
  const items = [];
  for (const l of lines) {
    if (l.style === 'qr') { items.push({ type: 'space', lines: 1 }, { type: 'qrcode', content: l.text, align: 'center', size: 8 }, { type: 'space', lines: 1 }); continue; }
    items.push({ type: 'text', content: l.text, align: 'center', ...(STYLE[l.style] || {}) });
  }
  items.push({ type: 'space', lines: 2 }, { type: 'cut' });
  return { jobName: `economy-${id}`, items };
}

export class MarketPrinter {
  #registry; #logger; #default;

  constructor({ printerRegistry, defaultPrinter = null, logger = null }) {
    this.#registry = printerRegistry; this.#default = defaultPrinter; this.#logger = logger;
  }

  async print(lines, { printer = null, kind, id }) {
    let device;
    try { device = this.#registry.resolve(printer || this.#default); } catch (e) { return { ok: false, error: `no printer: ${e.message}` }; }
    const res = await device.print(instrumentPrintJob(lines, { id }));
    const ok = res === true || (res?.dispatched === true && res.verification !== 'faulted');
    this.#logger?.info?.('economy.print', { kind, id, ok, verification: res?.verification ?? null });
    return ok ? { ok: true, verification: res?.verification ?? null } : { ok: false, error: res?.faults?.join(', ') || res?.verification || 'not printed' };
  }
}
