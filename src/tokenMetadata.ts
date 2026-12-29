const MAX_METADATA_BYTES = 128_000
const metadataImages = new Map<string, Promise<string | undefined>>()

export function publicImageUrl(uri: string) {
  const value = uri.trim()
  if (/^https:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      if (!url.hostname || url.username || url.password) return undefined
      return url.toString()
    } catch {
      return undefined
    }
  }
  if (!/^ipfs:\/\//i.test(value)) return undefined
  try {
    const ipfs = new URL(value)
    let cid = ipfs.hostname
    let path = ipfs.pathname
    if (cid.toLowerCase() === 'ipfs') {
      const parts = path.split('/').filter(Boolean)
      cid = parts.shift() || ''
      path = parts.length ? '/' + parts.join('/') : ''
    }
    if (!/^(?:b[a-z2-7]{20,}|Qm[1-9A-HJ-NP-Za-km-z]{44})$/i.test(cid)) return undefined
    return `https://gateway.pinata.cloud/ipfs/${cid}${path}${ipfs.search}${ipfs.hash}`
  } catch {
    return undefined
  }
}

async function responseText(response: Response) {
  const declared = Number(response.headers.get('content-length') || 0)
  if (declared > MAX_METADATA_BYTES) throw new Error('Token metadata is too large to display.')
  if (!response.body) {
    const text = await response.text()
    if (new TextEncoder().encode(text).length > MAX_METADATA_BYTES)
      throw new Error('Token metadata is too large to display.')
    return text
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.length
    if (length > MAX_METADATA_BYTES) {
      await reader.cancel()
      throw new Error('Token metadata is too large to display.')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return new TextDecoder().decode(bytes)
}

async function imageFromMetadata(uri: string): Promise<string | undefined> {
  let text: string
  if (/^data:application\/json,/i.test(uri)) {
    try {
      text = decodeURIComponent(uri.slice(uri.indexOf(',') + 1))
    } catch {
      throw new Error('Token metadata is not valid encoded JSON.')
    }
  } else {
    const target = publicImageUrl(uri)
    if (!target) throw new Error('Token metadata URI is not a public HTTPS or IPFS URI.')
    const response = await fetch(target, { signal: AbortSignal.timeout(8_000) })
    if (!response.ok) throw new Error('Token metadata could not be loaded.')
    text = await responseText(response)
  }
  if (new TextEncoder().encode(text).length > MAX_METADATA_BYTES)
    throw new Error('Token metadata is too large to display.')
  const metadata = JSON.parse(text) as { image?: unknown }
  if (typeof metadata.image !== 'string') return undefined
  return publicImageUrl(metadata.image) ? metadata.image : undefined
}

export function metadataImage(uri?: string) {
  if (!uri) return Promise.resolve(undefined)
  const existing = metadataImages.get(uri)
  if (existing) return existing
  const task = (async () => {
    let failure: unknown
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await imageFromMetadata(uri)
      } catch (error) {
        failure = error
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 300 : 900))
      }
    }
    throw failure
  })().catch((error: unknown) => {
    metadataImages.delete(uri)
    throw error
  })
  metadataImages.set(uri, task)
  if (metadataImages.size > 100) metadataImages.delete(metadataImages.keys().next().value!)
  return task
}
