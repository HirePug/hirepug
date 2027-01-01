import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { zip } from './zip.ts'

it('makes files that other programs can read', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'hirepug-zip-'))
  const path = join(folder, 'test.zip')
  const binary = new Uint8Array(70_000).map((_, i) => i % 251)
  async function* files() {
    yield { name: 'candidate.json', content: Buffer.from('{"name":"Léa"}') }
    yield { name: 'resumes/1 Léa.pdf', content: binary }
  }
  await writeFile(path, zip(files()))
  // Also checks the checksums.
  execFileSync('unzip', ['-q', path, '-d', folder])
  expect(readFileSync(join(folder, 'candidate.json'), 'utf8')).toBe(
    '{"name":"Léa"}',
  )
  expect(
    new Uint8Array(readFileSync(join(folder, 'resumes/1 Léa.pdf'))),
  ).toEqual(binary)
})
