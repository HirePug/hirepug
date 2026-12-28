import { expect, it } from 'vitest'
import { clientIp, shownIp } from './client-ip.ts'

it('trusts only the entry that the reverse proxy added', () => {
  expect(clientIp('1.1.1.1, 9.9.9.9', '10.0.0.1', 1)).toBe('9.9.9.9')
  expect(clientIp('2.2.2.2, 9.9.9.9', '10.0.0.1', 1)).toBe('9.9.9.9')
})

it('looks behind the outer proxy when there are two', () => {
  const header = '1.1.1.1, 9.9.9.9, 10.0.0.2'
  expect(clientIp(header, '10.0.0.1', 2)).toBe('9.9.9.9')
  expect(clientIp('9.9.9.9', '10.0.0.1', 2)).toBe('9.9.9.9')
})

it('uses the connection itself when there is no proxy', () => {
  expect(clientIp(undefined, '8.8.8.8', 1)).toBe('8.8.8.8')
  expect(clientIp('1.1.1.1', '8.8.8.8', 0)).toBe('8.8.8.8')
})

it('treats the addresses of one IPv6 connection as one', () => {
  expect(clientIp('2001:db8::1', undefined, 1)).toBe(
    clientIp('2001:db8::2', undefined, 1),
  )
})

it.each([
  ['2001:0db8:85a3:1234:0000:0000:0000:0000', '2001:db8:85a3:1234::/64'],
  ['2001:0db8:0000:0001:0000:0000:0000:0000', '2001:db8:0:1::/64'],
  ['2001:0db8:0000:0000:0000:0000:0000:0000', '2001:db8::/64'],
  [clientIp('2001:db8:85a3:1234::1', undefined, 1), '2001:db8:85a3:1234::/64'],
  ['9.9.9.9', '9.9.9.9'],
  ['', 'Unknown'],
  [null, 'Unknown'],
])('shows the stored address %s as %s', (stored, shown) => {
  expect(shownIp(stored)).toBe(shown)
})
