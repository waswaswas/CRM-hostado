import { latinToBulgarianCyrillicApprox } from '@/lib/ai-assistants/latin-to-bulgarian-cyrillic'

/** Official-ish Bulgarian Cyrillic → Latin romanization for search. */
const CYR_TO_LAT: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sht',
  ъ: 'a',
  ь: 'y',
  ю: 'yu',
  я: 'ya',
  ѝ: 'i',
}

export function cyrillicToLatinApprox(input: string): string {
  const lower = input.toLowerCase()
  let out = ''
  for (const ch of lower) {
    out += CYR_TO_LAT[ch] ?? ch
  }
  return out
}

function uniqueNonEmpty(values: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const v of values) {
    const t = v.trim()
    if (!t || seen.has(t)) continue
    seen.add(t)
    out.push(t)
  }
  return out
}

/** Lowercased orthography variants (as-is, Latin, Cyrillic) for substring matching. */
export function textSearchVariants(input: string): string[] {
  const raw = input.trim()
  if (!raw) return []
  const lower = raw.toLowerCase()
  const asCyr = latinToBulgarianCyrillicApprox(lower).toLowerCase()
  const asLat = cyrillicToLatinApprox(lower)
  return uniqueNonEmpty([lower, asCyr, asLat])
}

export function textMatchesSearch(haystack: string | null | undefined, needle: string): boolean {
  if (!haystack || !needle.trim()) return false
  const hVars = textSearchVariants(haystack)
  const nVars = textSearchVariants(needle)
  return nVars.some((n) => hVars.some((h) => h.includes(n)))
}

/** Digits only — ignores spaces, dashes, parentheses, +, unicode gaps, etc. */
export function digitsOnly(input: string): string {
  return input.normalize('NFKC').replace(/\D+/g, '')
}

/** Query is a phone fragment: digits with optional spaces/separators (e.g. "088 976 121"). */
export function looksLikePhoneQuery(query: string): boolean {
  const trimmed = query.trim()
  if (!trimmed) return false
  const digits = digitsOnly(trimmed)
  if (digits.length < 3) return false
  // Entire query is phone-ish characters (no letters)
  return /^[\s\d+().\-/]+$/u.test(trimmed)
}

/**
 * Bulgarian-friendly phone keys so +359… and 08… match.
 * Spacing/formatting is ignored via digitsOnly.
 */
export function phoneSearchKeys(input: string): string[] {
  const d = digitsOnly(input)
  if (!d) return []

  const keys = new Set<string>([d])

  if (d.startsWith('359') && d.length > 3) {
    const national = d.slice(3)
    keys.add(national)
    keys.add(`0${national}`)
  }

  if (d.startsWith('0') && d.length > 1) {
    const national = d.slice(1)
    keys.add(national)
    keys.add(`359${national}`)
  }

  if (!d.startsWith('0') && !d.startsWith('359')) {
    keys.add(`0${d}`)
    keys.add(`359${d}`)
  }

  return [...keys]
}

export function phoneMatchesSearch(
  storedPhone: string | null | undefined,
  query: string
): boolean {
  if (!storedPhone) return false
  const qKeys = phoneSearchKeys(query)
  if (qKeys.length === 0) return false
  const sKeys = phoneSearchKeys(storedPhone)
  if (sKeys.length === 0) return false
  return qKeys.some((q) => sKeys.some((s) => s.includes(q) || q.includes(s)))
}

export function clientMatchesSearch(
  client: {
    name: string
    company?: string | null
    email?: string | null
    phone?: string | null
  },
  query: string
): boolean {
  const q = query.trim()
  if (!q) return true

  // Spaced phone queries ("088 976 121") → digit-only match only
  if (looksLikePhoneQuery(q)) {
    return phoneMatchesSearch(client.phone, q)
  }

  return (
    textMatchesSearch(client.name, q) ||
    textMatchesSearch(client.company, q) ||
    textMatchesSearch(client.email, q) ||
    phoneMatchesSearch(client.phone, q) ||
    (client.email?.toLowerCase().includes(q.toLowerCase()) ?? false)
  )
}
