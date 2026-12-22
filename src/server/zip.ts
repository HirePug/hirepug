import { crc32 } from 'node:zlib'

type ZipFile = { name: string; content: Uint8Array }

/**
 * A zip file. Does not compress, because PDF and DOCX files already are.
 * shortcut: all in memory and at most 4 GB. Stream it if it ever holds more
 * than one person's resumes.
 */
export function zip(files: ZipFile[]): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = []
  const directory: Uint8Array[] = []
  let offset = 0
  for (const { name, content } of files) {
    const path = Buffer.from(name)
    // The fields that a file's own header and its directory entry share.
    const shared = Buffer.alloc(26)
    shared.writeUInt16LE(20, 0) // needs version 2.0
    shared.writeUInt16LE(0x0800, 2) // names are UTF-8
    shared.writeUInt16LE(0x0021, 8) // dated 1 January 1980, the earliest
    shared.writeUInt32LE(crc32(content), 10)
    shared.writeUInt32LE(content.length, 14)
    shared.writeUInt32LE(content.length, 18)
    shared.writeUInt16LE(path.length, 22)

    const entry = Buffer.alloc(14)
    entry.writeUInt32LE((0o100644 << 16) >>> 0, 6) // a file that can be read
    entry.writeUInt32LE(offset, 10)
    // Made on Unix: some programs misread accents in names from elsewhere.
    directory.push(Buffer.from('PK\x01\x02\x14\x03'), shared, entry, path)

    const local = [Buffer.from('PK\x03\x04'), shared, path, content]
    parts.push(...local)
    offset += local.reduce((sum, part) => sum + part.length, 0)
  }
  const end = Buffer.alloc(22)
  end.write('PK\x05\x06')
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(
    directory.reduce((sum, part) => sum + part.length, 0),
    12,
  )
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...parts, ...directory, end]))
}
