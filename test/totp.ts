import { createHmac } from 'node:crypto'

/** What an authenticator app shows for a key, as RFC 6238 says. */
export function totp(key: string, at = Date.now()) {
  const bits = [...key]
    .map((letter) =>
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
        .indexOf(letter)
        .toString(2)
        .padStart(5, '0'),
    )
    .join('')
  const secret = Buffer.from(
    bits.match(/.{8}/g)!.map((byte) => Number.parseInt(byte, 2)),
  )
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)))
  const hash = createHmac('sha1', secret).update(counter).digest()
  const number = hash.readUInt32BE(hash.at(-1)! & 15) & 0x7fffffff
  return String(number % 1_000_000).padStart(6, '0')
}
