import { execFileSync } from 'node:child_process'
import { mkdirSync, renameSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

if (process.platform === 'darwin') {
  const binary = fileURLToPath(new URL('../resources/bin/live-photo', import.meta.url))
  const source = fileURLToPath(new URL('../src/native/live-photo.swift', import.meta.url))
  const temporary = binary + '.' + randomUUID()
  mkdirSync(new URL('../resources/bin/', import.meta.url), { recursive: true })
  const architecture = process.arch === 'arm64' ? 'arm64' : 'x86_64'
  try {
    execFileSync('/usr/bin/xcrun', ['swiftc', '-O', '-parse-as-library', '-target', architecture + '-apple-macos11.0',
      '-o', temporary, source], { stdio: 'inherit' })
    renameSync(temporary, binary)
  } finally {
    rmSync(temporary, { force: true })
  }
}
