import { describe, it, expect } from 'vitest'
import JSZip from 'jszip'
import {
  columnIndex,
  decodeXml,
  parseSharedStrings,
  parseSheetRows,
  readXlsxSheets,
  sheetsToText,
  xlsxToText,
} from '../../src/lib/xlsxText.js'

describe('XML-tolkning', () => {
  it('avkodar entiteter', () => {
    expect(decodeXml('C# &amp; .NET &lt;3&gt; &quot;x&quot; &#229;&#xE4;')).toBe('C# & .NET <3> "x" åä')
  })

  it('läser delade strängar, även formaterade i flera delar, utan fonetik', () => {
    const xml = '<sst><si><t>Krav</t></si><si><r><rPr><b/></rPr><t>Minst </t></r><r><t xml:space="preserve">tre år</t></r><rPh><t>fonetik</t></rPh></si><si/></sst>'
    expect(parseSharedStrings(xml)).toEqual(['Krav', 'Minst tre år', ''])
  })

  it('räknar kolumner', () => {
    expect(columnIndex('A1')).toBe(0)
    expect(columnIndex('D12')).toBe(3)
    expect(columnIndex('AA3')).toBe(26)
  })

  it('placerar celler i rätt kolumn och hoppar över felvärden', () => {
    const xml =
      '<sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="2"/><c r="D1" t="s"><v>1</v></c></row>' +
      '<row r="2"><c r="A2"><v>9</v></c><c r="B2" t="inlineStr"><is><t>Ja</t></is></c><c r="C2" t="e"><v>#NAME?</v></c><c r="D2" t="str"><f>A2</f><v>text</v></c></row>' +
      '</sheetData>'
    expect(parseSheetRows(xml, ['Krav', 'Svar'])).toEqual([
      ['Krav', '', '', 'Svar'],
      ['9', 'Ja', '', 'text'],
    ])
  })
})

describe('sheetsToText', () => {
  it('skriver ett blad per avsnitt, hoppar över tomma rader och rader med bara nollor', () => {
    const { text, truncated } = sheetsToText([
      { name: 'Kravmall', rows: [['Krav', '', 'Svar'], ['', '', ''], ['0', '0', '0'], ['React\noch Next.js', '', 'Ja', '']] },
      { name: 'Tomt', rows: [['', '']] },
    ])
    expect(text).toBe('### Blad: Kravmall\nKrav |  | Svar\nReact och Next.js |  | Ja')
    expect(truncated).toBe(false)
  })

  it('talar om när texten klippts', () => {
    const r = sheetsToText([{ name: 'S', rows: [['x'.repeat(50)]] }], 20)
    expect(r.truncated).toBe(true)
    expect(r.text.length).toBe(20)
  })
})

describe('en riktig .xlsx (byggd som Excel bygger den)', () => {
  async function buildXlsx() {
    const zip = new JSZip()
    zip.file('xl/workbook.xml',
      '<workbook xmlns:r="x"><sheets><sheet name="Kravmall att fylla i" sheetId="1" r:id="rId1"/><sheet name="Info" sheetId="2" r:id="rId2"/></sheets></workbook>')
    zip.file('xl/_rels/workbook.xml.rels',
      '<Relationships><Relationship Id="rId2" Type="t" Target="worksheets/sheet2.xml"/><Relationship Id="rId1" Type="t" Target="worksheets/sheet1.xml"/></Relationships>')
    zip.file('xl/sharedStrings.xml',
      '<sst><si><t>Obligatoriska krav</t></si><si><t>Minst tre (3) års erfarenhet av React &amp; Next.js</t></si><si><t>Ja. Tre 2022–2025.</t></si><si><t>Information</t></si></sst>')
    zip.file('xl/worksheets/sheet1.xml',
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="C2" t="inlineStr"><is><t>Ja</t></is></c><c r="D2" t="s"><v>2</v></c></row></sheetData></worksheet>')
    zip.file('xl/worksheets/sheet2.xml',
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>3</v></c></row></sheetData></worksheet>')
    return zip.generateAsync({ type: 'uint8array' })
  }

  it('läser bladen i arbetsbokens ordning med rätt namn', async () => {
    const sheets = await readXlsxSheets(await buildXlsx())
    expect(sheets.map((s) => s.name)).toEqual(['Kravmall att fylla i', 'Info'])
    expect(sheets[0].rows[1]).toEqual(['Minst tre (3) års erfarenhet av React & Next.js', '', 'Ja', 'Ja. Tre 2022–2025.'])
  })

  it('ger text där krav och svar står på samma rad', async () => {
    const { text } = await xlsxToText(await buildXlsx())
    expect(text).toContain('Minst tre (3) års erfarenhet av React & Next.js |  | Ja | Ja. Tre 2022–2025.')
    expect(text).toContain('### Blad: Info')
  })

  it('ger ett begripligt fel för en fil som inte är Excel', async () => {
    await expect(readXlsxSheets(new Uint8Array([1, 2, 3]))).rejects.toThrow(/Kunde inte öppna Excel-filen/)
  })
})
