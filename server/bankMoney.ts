// Money and account numbers for server/bank.ts. Amounts stay decimal strings from the bank to the
// screen, and are only ever compared or added as whole numbers of a currency's smallest unit
// (BigInt): never as floating point, and never across currencies. No I/O here.

const AMOUNT = /^([+-]?)(\d{1,18})(?:\.(\d{1,10}))?$/

const digits = new Map<string, number>()
/** How many decimals a currency has: 2 for euros, none for yen, 3 for dinars. */
export function decimalsOf(currency: string): number {
  let n = digits.get(currency)
  if (n === undefined) {
    try {
      n = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
    } catch {
      n = 2
    }
    digits.set(currency, n)
  }
  return n
}

/** An amount as the bank wrote it, tidied to the currency's decimals ("12.5" EUR is 12.50, "1200.00" JPY is 1200); digits beyond them are kept. Null when it is not an amount. */
export function tidyAmount(raw: unknown, currency: string): { sign: 1 | -1; amount: string } | null {
  const m = AMOUNT.exec(typeof raw === 'string' ? raw.trim() : '')
  if (!m) return null
  const whole = m[2].replace(/^0+(?=\d)/, '')
  const frac = (m[3] ?? '').replace(/0+$/, '').padEnd(decimalsOf(currency), '0')
  return { sign: m[1] === '-' ? -1 : 1, amount: frac ? `${whole}.${frac}` : whole }
}

const SCALE = 10
/** An amount as a whole number of 10⁻¹⁰ units, to compare or add. Null when it is not an amount. */
export function units(amount: string): bigint | null {
  const m = AMOUNT.exec(amount.trim())
  if (!m) return null
  const n = BigInt(m[2] + (m[3] ?? '').padEnd(SCALE, '0'))
  return m[1] === '-' ? -n : n
}
/** Units back to a decimal string with the currency's decimals. */
export function fromUnits(n: bigint, currency: string): string {
  const s = (n < 0n ? -n : n).toString().padStart(SCALE + 1, '0')
  const t = tidyAmount(`${s.slice(0, -SCALE)}.${s.slice(-SCALE)}`, currency)!
  return `${n < 0n ? '-' : ''}${t.amount}`
}

// --- account numbers -------------------------------------------------------------------------------

/** How long an IBAN is in each country that has one (ISO 13616 registry). */
const IBAN_LENGTH: Record<string, number> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BI: 27, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DJ: 27, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FK: 18, FO: 18, FR: 27,
  GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, LY: 25, MC: 27, MD: 24, ME: 22, MK: 19,
  MN: 20, MR: 27, MT: 31, MU: 30, NI: 28, NL: 18, NO: 15, OM: 23, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, RU: 33, SA: 24, SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, SO: 23, ST: 25, SV: 28, TL: 23,
  TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20, YE: 30,
}

const validIban = (s: string) => {
  let r = 0
  for (const c of s.slice(4) + s.slice(0, 4)) for (const d of /\d/.test(c) ? c : String(c.charCodeAt(0) - 55)) r = (r * 10 + Number(d)) % 97
  return r === 1
}

/** "•• 4300": the end of an account number, all of it that is ever shown or given to an agent. */
export const maskNumber = (number: string) => {
  const s = number.replace(/[^A-Za-z0-9]/g, '')
  return s ? `•• ${s.slice(-4)}` : ''
}

/**
 * Account numbers inside text a bank sent (descriptions hold them, with or without spaces), each cut
 * to its last four. One written
 * without spaces is masked even when its check digits are wrong; one stuck to a word before it, when they are right.
 */
export function maskIbans(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const glued = /[A-Za-z0-9]/.test(text[i - 1] ?? ' ')
    const length = /^[A-Za-z]{2}[ ]?\d{2}/.test(text.slice(i, i + 5)) ? IBAN_LENGTH[text.slice(i, i + 2).toUpperCase()] : undefined
    if (length) {
      let j = i
      let compact = ''
      while (j < text.length && compact.length < length) {
        if (/[A-Za-z0-9]/.test(text[j])) compact += text[j]
        else if (!/[ .\-]/.test(text[j])) break
        j++
      }
      if (compact.length === length && (validIban(compact.toUpperCase()) || (!glued && j - i === length))) {
        out += maskNumber(compact)
        i = j
        continue
      }
    }
    out += text[i++]
  }
  return out
}

/** Text from a bank for showing: one line, no control or direction characters, account numbers masked, cut to `max`. */
export const bankText = (v: unknown, max: number) =>
  typeof v === 'string'
    ? maskIbans(v.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, max)
    : ''
