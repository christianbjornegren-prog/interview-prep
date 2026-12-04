/**
 * Läser ut texten ur en Excel-fil (.xlsx/.xlsm) så den kan skickas till Claude.
 *
 * Kravmallar kommer nästan alltid som Excel. En PDF-export av samma fil klipper
 * långa celler och delar tabellen över flera sidor, så krav och svar hamnar
 * långt ifrån varandra – Excel-filen själv har hela texten i varje cell.
 *
 * En .xlsx är ett zip-arkiv med XML. Här läses bara det som behövs: bladens
 * namn, den delade strängtabellen och cellernas värden. Ingen formatering,
 * inga formler (bara deras senast beräknade värde).
 *
 * `sheetsToText` och XML-tolkarna är rena och enhetstestade (xlsxText.test.js).
 */

/** Skydd mot orimligt stora blad – en kravmall är några tiotal rader. */
export const MAX_SPEC_TEXT_CHARS = 60000

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

export function decodeXml(text) {
  return String(text ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(n) ? String.fromCodePoint(n) : whole
    }
    return ENTITIES[code.toLowerCase()] ?? whole
  })
}

/** All text i <t>-element, utan fonetiska tillägg (<rPh>). */
function textOf(xml) {
  const withoutPhonetic = xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '')
  const parts = []
  const re = /<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g
  let m
  while ((m = re.exec(withoutPhonetic))) parts.push(decodeXml(m[1]))
  return parts.join('')
}

/** xl/sharedStrings.xml → strängarna i ordning. */
export function parseSharedStrings(xml) {
  const out = []
  const re = /<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>|<(?:\w+:)?si\b[^>]*\/>/g
  let m
  while ((m = re.exec(String(xml ?? '')))) out.push(m[1] ? textOf(m[1]) : '')
  return out
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`))
  return m ? decodeXml(m[1]) : ''
}

/** "BC12" → kolumnindex (A = 0). */
export function columnIndex(ref) {
  const letters = (String(ref ?? '').match(/^[A-Za-z]+/) ?? [''])[0].toUpperCase()
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

/**
 * Ett blads XML → rader av celltext. Tomma celler blir '' så kolumnerna
 * ligger kvar på rätt plats (krav i A, svar i C osv.).
 */
export function parseSheetRows(xml, sharedStrings = []) {
  const rows = []
  const rowRe = /<(?:\w+:)?row\b[^>]*>([\s\S]*?)<\/(?:\w+:)?row>/g
  let rowMatch
  while ((rowMatch = rowRe.exec(String(xml ?? '')))) {
    const cells = []
    const cellRe = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g
    let c
    while ((c = cellRe.exec(rowMatch[1]))) {
      const attrs = c[1]
      const body = c[2] ?? ''
      const type = attr(attrs, 't')
      const ref = attr(attrs, 'r')
      const rawValue = (body.match(/<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/) ?? [])[1]
      let value = ''
      if (type === 's') value = sharedStrings[Number(rawValue)] ?? ''
      else if (type === 'inlineStr') value = textOf(body)
      else if (type === 'e') value = '' // #NAME?, #REF! osv. – brus
      else if (rawValue != null) value = decodeXml(rawValue)
      const index = ref ? columnIndex(ref) : cells.length
      while (cells.length < index) cells.push('')
      cells[index] = String(value).replace(/\r\n?/g, '\n').trim()
    }
    rows.push(cells)
  }
  return rows
}

/**
 * Blad → läsbar text. Varje rad blir en rad, cellerna skiljs med " | ".
 * Helt tomma rader och rader med bara nollor (tomma utvärderingskolumner)
 * hoppas över.
 *
 * @param {Array<{ name: string, rows: string[][] }>} sheets
 */
export function sheetsToText(sheets, maxChars = MAX_SPEC_TEXT_CHARS) {
  const parts = []
  for (const sheet of Array.isArray(sheets) ? sheets : []) {
    const lines = []
    for (const row of sheet?.rows ?? []) {
      const cells = row.map((c) => String(c ?? '').replace(/\s*\n\s*/g, ' ').trim())
      while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop()
      if (cells.every((c) => c === '' || c === '0')) continue
      lines.push(cells.join(' | '))
    }
    if (lines.length > 0) parts.push(`### Blad: ${sheet.name || 'Namnlöst'}\n${lines.join('\n')}`)
  }
  const text = parts.join('\n\n')
  return { text: text.slice(0, maxChars), truncated: text.length > maxChars }
}

/**
 * Läser en .xlsx (ArrayBuffer/Uint8Array/Buffer) → blad med rader.
 * @returns {Promise<Array<{ name: string, rows: string[][] }>>}
 */
export async function readXlsxSheets(data) {
  const JSZip = (await import('jszip')).default
  let zip
  try {
    zip = await JSZip.loadAsync(data)
  } catch {
    throw new Error('Kunde inte öppna Excel-filen. Kontrollera att den är sparad som .xlsx och inte är lösenordsskyddad.')
  }
  const read = async (path) => (zip.file(path) ? zip.file(path).async('string') : '')

  const workbook = await read('xl/workbook.xml')
  if (!workbook) throw new Error('Filen ser inte ut att vara en Excel-arbetsbok (.xlsx).')
  const rels = await read('xl/_rels/workbook.xml.rels')
  const targets = {}
  for (const tag of rels.match(/<Relationship\b[^>]*>/g) ?? []) {
    targets[attr(tag, 'Id')] = attr(tag, 'Target')
  }
  const sharedStrings = parseSharedStrings(await read('xl/sharedStrings.xml'))

  const sheets = []
  for (const tag of workbook.match(/<(?:\w+:)?sheet\b[^>]*>/g) ?? []) {
    const target = targets[attr(tag, 'r:id')] ?? ''
    if (!target) continue
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`
    sheets.push({ name: attr(tag, 'name'), rows: parseSheetRows(await read(path), sharedStrings) })
  }
  return sheets
}

/** Excel-fil → text att skicka till Claude. */
export async function xlsxToText(data) {
  const { text, truncated } = sheetsToText(await readXlsxSheets(data))
  if (!text.trim()) throw new Error('Excel-filen innehåller ingen text.')
  return { text, truncated }
}
