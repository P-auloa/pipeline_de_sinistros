const PDFJS_VERSION = "4.10.38";
const PDFJS_URL = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.min.mjs`;
const HEADER_PATTERNS = {
  boat_nro: /boat|boletim|n[úu]mero/i,
  dia_da_semana: /\bdia\b/i,
  data_sinistro: /\bdata\b/i,
  hora_sinistro: /\bhora\b/i,
  local_raw: /local|logradouro|endere[cç]o/i,
  tecnico_responsavel: /t[eé]c(?:\.|nico)?\b|resp/i,
  vitima: /\bvit\.?\b|v[ií]tima/i,
};

let pdfjsPromise;
function getPdfJs() {
  pdfjsPromise ||= import(PDFJS_URL).then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc =
      `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.worker.min.mjs`;
    return pdfjs;
  });
  return pdfjsPromise;
}

function groupLines(items) {
  const lines = new Map();
  for (const item of items) {
    if (!item.str?.trim()) continue;
    const y = Math.round(item.transform[5] / 2) * 2;
    if (!lines.has(y)) lines.set(y, []);
    lines.get(y).push({ x: item.transform[4], text: item.str.trim() });
  }
  return [...lines.entries()]
    .sort(([a], [b]) => b - a)
    .map(([y, parts]) => ({ y, parts: parts.sort((a, b) => a.x - b.x) }));
}

function headerFor(lines) {
  return lines.find((line) => {
    const text = line.parts.map((part) => part.text).join(" ");
    return /boat|boletim/i.test(text) && /\bdata\b/i.test(text) && /local|logradouro/i.test(text);
  });
}

function extractRow(line, header) {
  const columns = Object.entries(HEADER_PATTERNS)
    .map(([field, pattern]) => {
      const item = header.parts.find((part) => pattern.test(part.text));
      return item ? { field, x: item.x } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.x - b.x);
  const values = Object.fromEntries(columns.map((column) => [column.field, []]));

  for (const part of line.parts) {
    const index = columns.findLastIndex((column) => column.x <= part.x);
    if (index >= 0) values[columns[index].field].push(part.text);
  }
  const row = Object.fromEntries(
    Object.entries(values).map(([field, parts]) => [field, parts.join(" ").replace(/\s+/g, " ").trim()]),
  );
  return row;
}

function normalizeAddress(value) {
  let address = value
    .replace(/\bAV(?:\.|\b)/gi, "Avenida")
    .replace(/\bTV(?:\.|\b)/gi, "Travessa")
    .replace(/\bR(?:\.|\b)(?=\s)/gi, "Rua")
    .replace(/\bROD(?:\.|\b)/gi, "Rodovia")
    .replace(/\bAL(?:\.|\b)/gi, "Alameda")
    .replace(/\bESQ\.?(?=\s|$)|\bC\/(?=\s|$)/gi, "&")
    .replace(/\s*[–—-]\s*com\s+/gi, " & ")
    .replace(/\s+/g, " ")
    .trim();
  if (!/santar[eé]m\s*,?\s*pa\b/i.test(address)) {
    address = `${address}, Santarém, PA, Brasil`;
  } else if (!/brasil\b/i.test(address)) {
    address = `${address}, Brasil`;
  }
  return address;
}

function normalizeRow(row) {
  const boatText = row.boat_nro || "";
  const boat = boatText.match(/\b(?:BOAT|BOLETIM)(?:\s*(?:N[ºO.]*)\s*)?[-: ]*([A-Z0-9][A-Z0-9./-]{2,})\b/i)?.[1] ||
    boatText.match(/\b\d{1,4}\s*\/\s*\d{4}\b/)?.[0]?.replace(/\s+/g, "") ||
    boatText.match(/[A-Z0-9][A-Z0-9./-]{2,}/i)?.[0];
  const dateText = row.data_sinistro.match(/\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{4})?\b/)?.[0] || "";
  const time = row.hora_sinistro.match(/\b\d{1,2}:\d{2}(?::\d{2})?\b/)?.[0] || "";
  if (!boat || !dateText || !time) return null;
  const [day, month, dateYear] = dateText.split(/[/-]/);
  const year = dateYear || boat.match(/\/(\d{4})$/)?.[1];
  if (!year) return null;
  const isoDate = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const parsedDate = new Date(`${isoDate}T00:00:00.000Z`);
  if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== isoDate) return null;
  const victimText = row.vitima.match(/^(?:S|N|SIM|NÃO|NAO)\b/i)?.[0] || row.vitima;
  const local = row.local_raw || "";
  return {
    boat_nro: boat.replace(/\s+/g, " ").trim(),
    dia_da_semana: (row.dia_da_semana || "").toLocaleLowerCase("pt-BR"),
    data_sinistro: isoDate,
    hora_sinistro: time.slice(0, 5).padStart(5, "0"),
    local_raw: local,
    local_normalizado: normalizeAddress(local),
    tecnico_responsavel: row.tecnico_responsavel || "",
    vitima: /^(?:N|NAO|NÃO)$/i.test(victimText)
      ? "nao"
      : /fatal|óbito|obito/i.test(victimText)
        ? "sim_fatal"
        : /^(?:S|SIM)$/i.test(victimText) || /sim\s+n[aã]o\s*fatal/i.test(victimText)
          ? "sim_nao_fatal"
          : "nao_informado",
  };
}

export function parsePdfTextPages(pages) {
  const rows = [];
  for (const items of pages) {
    const lines = groupLines(items);
    const header = headerFor(lines);
    if (!header) continue;
    for (const line of lines) {
      if (line.y >= header.y) continue;
      const parsed = normalizeRow(extractRow(line, header));
      if (parsed) rows.push(parsed);
    }
  }

  const seen = new Set();
  const uniqueRows = [];
  const warnings = [];
  for (const row of rows) {
    if (seen.has(row.boat_nro)) {
      warnings.push(`Número BOAT duplicado ignorado: ${row.boat_nro}`);
      continue;
    }
    seen.add(row.boat_nro);
    if (!row.local_raw) warnings.push(`Local ausente no BOAT ${row.boat_nro}`);
    uniqueRows.push(row);
  }
  return { rows: uniqueRows, warnings, pages: pages.length };
}

export async function parsePdfFile(file) {
  if (!(file instanceof File) || file.type !== "application/pdf" || !file.name.toLowerCase().endsWith(".pdf")) {
    throw new Error("Selecione um arquivo PDF válido.");
  }
  if (file.size > 10 * 1024 * 1024) throw new Error("O PDF deve ter no máximo 10 MB.");
  const pdfjs = await getPdfJs();
  const document = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];

  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
    const page = await document.getPage(pageNumber);
    pages.push((await page.getTextContent()).items);
  }

  const result = parsePdfTextPages(pages);
  if (!result.rows.length) {
    throw new Error("Nenhuma linha reconhecida. Verifique se o PDF contém texto selecionável e cabeçalho BOAT, data e local.");
  }
  return result;
}
