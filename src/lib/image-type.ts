const signatures = [
  { type: 'image/png', extension: 'png', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { type: 'image/jpeg', extension: 'jpg', bytes: [0xff, 0xd8, 0xff] },
] as const

/** Recognises PNG and JPEG by content. The file name and type can lie. */
export function detectImage(data: Uint8Array) {
  return signatures.find(({ bytes }) => bytes.every((b, i) => data[i] === b))
}
