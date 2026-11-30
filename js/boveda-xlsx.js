// Lector mínimo de .xlsx para el importador de Accesos. boveda.html no admite
// librerías externas: un .xlsx es un ZIP con XML y el navegador ya sabe leer ambos.
// El archivo se procesa en memoria; nunca se sube al servidor.
const BovedaXlsx = (() => {
  const MAX_BYTES = 5 * 1024 * 1024;
  const MAX_XML = 20 * 1024 * 1024; // tope descomprimido por archivo interno

  async function unzip(buffer) {
    const view = new DataView(buffer);
    let end = buffer.byteLength - 22;
    while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0) throw new Error('El archivo no es un Excel .xlsx válido.');
    const entries = new Map();
    let pos = view.getUint32(end + 16, true);
    for (let n = view.getUint16(end + 10, true); n > 0; n--) {
      const nameLen = view.getUint16(pos + 28, true);
      const local = view.getUint32(pos + 42, true);
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      entries.set(new TextDecoder().decode(new Uint8Array(buffer, pos + 46, nameLen)), {
        method: view.getUint16(pos + 10, true),
        data: new Uint8Array(buffer, start, view.getUint32(pos + 20, true)),
        size: view.getUint32(pos + 24, true),
      });
      pos += 46 + nameLen + view.getUint16(pos + 30, true) + view.getUint16(pos + 32, true);
    }
    return async (name) => {
      const entry = entries.get(name);
      if (!entry) return null;
      if (entry.size > MAX_XML) throw new Error('El Excel es demasiado grande.');
      const stream = new Blob([entry.data]).stream();
      const text = await new Response(entry.method === 0 ? stream : stream.pipeThrough(new DecompressionStream('deflate-raw'))).text();
      return new DOMParser().parseFromString(text, 'application/xml');
    };
  }

  const all = (node, tag) => [...node.getElementsByTagNameNS('*', tag)];
  // Texto de una celda con o sin formato parcial (ignora las guías fonéticas)
  const textOf = (node) => all(node, 't').filter((t) => t.parentNode.localName !== 'rPh').map((t) => t.textContent).join('');
  const column = (ref) => [...ref.replace(/\d+$/, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

  // Devuelve las filas de la hoja pedida (o la primera): [{ row, cells: [texto] }]
  async function read(buffer, sheetName) {
    if (buffer.byteLength > MAX_BYTES) throw new Error('El archivo supera los 5 MB.');
    const open = await unzip(buffer);
    const book = await open('xl/workbook.xml');
    const rels = await open('xl/_rels/workbook.xml.rels');
    if (!book || !rels) throw new Error('El archivo no es un Excel .xlsx válido.');
    const sheets = all(book, 'sheet');
    const sheet = sheets.find((s) => s.getAttribute('name') === sheetName) || sheets[0];
    const relId = sheet.getAttribute('r:id');
    const target = all(rels, 'Relationship').find((r) => r.getAttribute('Id') === relId).getAttribute('Target');
    const xml = await open(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    const sst = await open('xl/sharedStrings.xml');
    const shared = sst ? all(sst, 'si').map(textOf) : [];

    return all(xml, 'row').map((row, i) => {
      const cells = [];
      all(row, 'c').forEach((c, j) => {
        const type = c.getAttribute('t');
        const value = all(c, 'v')[0]?.textContent ?? '';
        const ref = c.getAttribute('r');
        cells[ref ? column(ref) : j] = type === 's' ? shared[Number(value)] ?? '' : type === 'inlineStr' ? textOf(c) : value;
      });
      return { row: Number(row.getAttribute('r')) || i + 1, cells: Array.from(cells, (v) => v ?? '') };
    }).filter((r) => r.cells.some((v) => v.trim() !== ''));
  }

  return { read };
})();
