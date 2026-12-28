import { describe, expect, it } from 'vitest'
import { deviceName } from '#/lib/device.ts'

const webkit = 'AppleWebKit/537.36 (KHTML, like Gecko)'
const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
const linux = 'Mozilla/5.0 (X11; Linux x86_64)'
const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X)'
const android = 'Mozilla/5.0 (Linux; Android 10; K)'
const chrome = 'Chrome/143.0.0.0'

describe('deviceName', () => {
  it.each([
    [`${windows} ${webkit} ${chrome} Safari/537.36`, 'Chrome on Windows'],
    [`${mac} ${webkit} ${chrome} Safari/537.36`, 'Chrome on macOS'],
    [`${linux} ${webkit} ${chrome} Safari/537.36`, 'Chrome on Linux'],
    [
      `${linux} ${webkit} HeadlessChrome/143.0.0.0 Safari/537.36`,
      'Chrome on Linux',
    ],
    [`${iphone} ${webkit} CriOS/143.0 Safari/604.1`, 'Chrome on iPhone'],
    [
      `${android} ${webkit} ${chrome} Mobile Safari/537.36`,
      'Chrome on Android',
    ],
    [
      `${windows} ${webkit} ${chrome} Safari/537.36 Edg/143.0.0.0`,
      'Edge on Windows',
    ],
    [`${mac} ${webkit} ${chrome} Safari/537.36 Edg/143.0.0.0`, 'Edge on macOS'],
    [
      `${linux} ${webkit} ${chrome} Safari/537.36 Edg/143.0.0.0`,
      'Edge on Linux',
    ],
    [
      `${iphone} ${webkit} Version/18.0 EdgiOS/143.0 Mobile/15E148 Safari/604.1`,
      'Edge on iPhone',
    ],
    [
      `${android} ${webkit} ${chrome} Mobile Safari/537.36 EdgA/143.0.0.0`,
      'Edge on Android',
    ],
    [`${windows} Gecko/20100101 Firefox/146.0`, 'Firefox on Windows'],
    [`${mac} Gecko/20100101 Firefox/146.0`, 'Firefox on macOS'],
    [`${linux} Gecko/20100101 Firefox/146.0`, 'Firefox on Linux'],
    [`${iphone} ${webkit} FxiOS/146.0 Safari/605.1.15`, 'Firefox on iPhone'],
    [
      'Mozilla/5.0 (Android 15; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0',
      'Firefox on Android',
    ],
    [`${mac} ${webkit} Version/26.0 Safari/605.1.15`, 'Safari on macOS'],
    [
      `${iphone} ${webkit} Version/26.0 Mobile/15E148 Safari/604.1`,
      'Safari on iPhone',
    ],
    [
      `${windows} ${webkit} ${chrome} Safari/537.36 OPR/125.0.0.0`,
      'Opera on Windows',
    ],
    [
      `${android} ${webkit} SamsungBrowser/29.0 ${chrome} Mobile Safari/537.36`,
      'Samsung Internet on Android',
    ],
    ['Firefox/146.0', 'Firefox'],
    [`${windows} Something/1.0`, 'Windows'],
    ['curl/8.7.1', 'Unknown device'],
    ['', 'Unknown device'],
    [null, 'Unknown device'],
  ])('%s', (userAgent, name) => {
    expect(deviceName(userAgent)).toBe(name)
  })
})
