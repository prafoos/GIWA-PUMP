import { useEffect, useState } from 'react'
import { metadataImage, publicImageUrl } from './tokenMetadata'

export function TokenImage({
  image,
  metadataURI,
  alt,
  className,
}: {
  image?: string
  metadataURI?: string
  alt: string
  className?: string
}) {
  const [metadataSource, setMetadataSource] = useState('')
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    setFailed(false)
    setMetadataSource('')
    if (!image && metadataURI) {
      metadataImage(metadataURI)
        .then((source) => active && setMetadataSource(source || ''))
        .catch(() => active && setMetadataSource(''))
    }
    return () => {
      active = false
    }
  }, [image, metadataURI])

  const source = image || metadataSource
  const src = source.startsWith('blob:') ? source : source ? publicImageUrl(source) : undefined
  return (
    <img
      src={!failed && src ? src : '/coin.svg'}
      alt={alt}
      className={className}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  )
}
