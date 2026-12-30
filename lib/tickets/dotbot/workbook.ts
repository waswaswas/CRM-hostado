// Read only the visible cell values we need, in the browser. No workbook uploads,
// macros, formula evaluation, links, or interpretation of cell content as markup.
export type SheetRow = { number: number; values: string[]; formulas: number[] }
export type Sheet = { name: string; rows: SheetRow[]; hidden: number }
export const maxBytes = 10 * 1024 * 1024
const bad = 'Choose a valid, unencrypted .xlsx workbook.'
const limit = 'This workbook is too large. Split it into smaller exports.'
const utf8 = new TextDecoder('utf-8', { fatal: true })

// XLSX uses ZIP. Reject unsupported containers and enforce limits on *actual*
// decompressed bytes, even if the central directory reports a smaller size.
function archive(buffer: ArrayBuffer) {
  if (buffer.byteLength > maxBytes) throw Error(limit)
  const data = new DataView(buffer)
  const u16 = (at: number) => data.getUint16(at, true)
  const u32 = (at: number) => data.getUint32(at, true)
  if (buffer.byteLength < 22 || u32(0) !== 0x04034b50) throw Error(bad)
  let end = buffer.byteLength - 22
  while (end >= 0 && u32(end) !== 0x06054b50) end--
  if (end < 0 || u32(end + 4) !== 0 || u16(end + 10) > 512) throw Error(bad)
  const files = new Map<string, { at: number; size: number; packed: number; method: number; crc: number }>()
  let total = 0, pos = u32(end + 16)
  for (let i = 0; i < u16(end + 10); i++) {
    if (u32(pos) !== 0x02014b50 || u16(pos + 8) & 1) throw Error(bad)
    const n = u16(pos + 28)
    const path = utf8.decode(new Uint8Array(buffer, pos + 46, n))
    const offset = u32(pos + 42), method = u16(pos + 10)
    if (files.has(path) || /vbaProject\.bin$/i.test(path) || u32(offset) !== 0x04034b50) throw Error(bad)
    const size = u32(pos + 24), packed = u32(pos + 20)
    const at = offset + 30 + u16(offset + 26) + u16(offset + 28)
    total += size
    if (total > 48 * 1024 * 1024 || at + packed > end) throw Error(limit)
    files.set(path, { at, size, packed, method, crc: u32(pos + 16) })
    pos += 46 + n + u16(pos + 30) + u16(pos + 32)
  }
  async function xml(path: string) {
    const f = files.get(path)
    if (!f || ![0, 8].includes(f.method)) throw Error(bad)
    const bytes = new Uint8Array(buffer, f.at, f.packed)
    const out = new Uint8Array(f.size)
    let size = 0
    if (f.method === 0) { out.set(bytes); size = bytes.length }
    else {
      const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (size + value.length > out.length) { await reader.cancel(); throw Error(limit) }
        out.set(value, size)
        size += value.length
      }
    }
    let crc = -1
    for (const byte of out) {
      crc ^= byte
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
    }
    if (size !== f.size || (~crc >>> 0) !== f.crc) throw Error(bad)
    const source = utf8.decode(out)
    if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw Error(bad)
    const doc = new DOMParser().parseFromString(source, 'application/xml')
    if (doc.getElementsByTagNameNS('*', 'parsererror').length) throw Error(bad)
    return doc
  }
  return { xml, has: (path: string) => files.has(path) }
}
function nodes(node: Document | Element, tag: string) {
  return Array.from(node.getElementsByTagNameNS('*', tag))
}
function rich(node: Element) {
  return nodes(node, 't').map(t => t.textContent || '').join('')
}

export async function readWorkbook(buffer: ArrayBuffer): Promise<Sheet[]> {
  try {
    const { xml, has } = archive(buffer)
    const book = await xml('xl/workbook.xml')
    const rels = await xml('xl/_rels/workbook.xml.rels')
    const targets = new Map(nodes(rels, 'Relationship')
      .filter(el => el.getAttribute('TargetMode') !== 'External')
      .map(el => [el.getAttribute('Id'), el.getAttribute('Target') || '']))
    const strings = has('xl/sharedStrings.xml') ? nodes(await xml('xl/sharedStrings.xml'), 'si').map(rich) : []
    const result: Sheet[] = []
    let cells = 0, characters = 0
    const seen = new Set<string>()
    for (const tab of nodes(book, 'sheet')) {
      if (/hidden/i.test(tab.getAttribute('state') || '')) continue
      const path = (targets.get(tab.getAttribute('r:id')) || '').replace(/^\/?xl\//, '')
      if (!/^worksheets\/[^/]+\.xml$/.test(path) || seen.has(path)) continue
      seen.add(path)
      const doc = await xml('xl/' + path)
      const rows: SheetRow[] = []
      let hidden = 0
      for (const r of nodes(doc, 'row')) {
        if (['true','1'].includes(r.getAttribute('hidden') || '')) { hidden++; continue }
        const values: string[] = [], formulas: number[] = []
        for (const c of nodes(r, 'c')) {
          if (++cells > 200000) throw Error(limit)
          const ref = c.getAttribute('r')?.match(/^([A-Z]+)\d+$/)
          if (!ref) throw Error(bad)
          let column = 0
          for (const ch of ref[1]) column = column * 26 + ch.charCodeAt(0) - 64
          const type = c.getAttribute('t')
          const raw = nodes(c, 'v')[0]?.textContent || ''
          const value = type === 'inlineStr' ? rich(c) : type === 's' ? strings[Number(raw)] : raw
          if (!value && !nodes(c, 'f').length) continue
          characters += value?.length || 0
          if (characters > 16000000 || column > 128 || (value?.length || 0) > 32767) throw Error(limit)
          if (nodes(c, 'f').length || type === 'e') formulas.push(column - 1)
          else values[column - 1] = (value || '').trim()
        }
        if (formulas.length || values.some(Boolean)) rows.push({ number: Number(r.getAttribute('r')) || rows.length + 1, values, formulas })
        if (rows.length > 20001) throw Error(limit)
      }
      if (rows.length) result.push({ name: tab.getAttribute('name') || 'Sheet', rows, hidden })
    }
    if (!result.length) throw Error('No visible worksheets with data.')
    return result
  } catch (e) {
    if (e instanceof Error && [limit, bad, 'No visible worksheets with data.'].includes(e.message)) throw e
    throw Error(bad)
  }
}
