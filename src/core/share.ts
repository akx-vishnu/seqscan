import type { Input } from './advisor'

/** Workloads travel in the URL fragment, which browsers never send to a server. */
const MAX_ENCODED = 60_000
const MAX_DECODED = 200_000
export const SCALES = [10_000, 100_000, 300_000]

async function pipe(bytes: Uint8Array<ArrayBuffer>, stream: GenericTransformStream): Promise<Uint8Array<ArrayBuffer>> {
  const reader = new Blob([bytes]).stream().pipeThrough(stream as ReadableWritablePair<Uint8Array, Uint8Array>)
  const out = new Uint8Array(await new Response(reader).arrayBuffer())
  if (out.length > MAX_DECODED) throw new Error('The shared workload is too large.')
  return out
}

export async function encodeWorkload(input: Input): Promise<string> {
  const packed = await pipe(new TextEncoder().encode(JSON.stringify(input)), new CompressionStream('deflate-raw'))
  let binary = ''
  for (const byte of packed) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function isInput(value: unknown): value is Input {
  const v = value as Input | null
  return (
    typeof v?.schemaSql === 'string' &&
    SCALES.includes(v.scale) &&
    Array.isArray(v.queries) &&
    v.queries.length <= 20 &&
    v.queries.every(
      (q) =>
        typeof q?.id === 'string' &&
        typeof q.label === 'string' &&
        typeof q.sql === 'string' &&
        Number.isFinite(q.weight) &&
        q.weight > 0,
    )
  )
}

export async function decodeWorkload(encoded: string): Promise<Input> {
  try {
    if (encoded.length > MAX_ENCODED) throw new Error('too long')
    const binary = atob(encoded.replaceAll('-', '+').replaceAll('_', '/'))
    const packed = Uint8Array.from(binary, (c) => c.charCodeAt(0))
    const json = new TextDecoder().decode(await pipe(packed, new DecompressionStream('deflate-raw')))
    const value: unknown = JSON.parse(json)
    if (isInput(value)) return value
  } catch {
    // Fall through to the one message the user can act on.
  }
  throw new Error('This share link is incomplete or damaged.')
}
