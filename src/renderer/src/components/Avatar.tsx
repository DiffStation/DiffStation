import { useEffect, useState, type CSSProperties } from 'react'
import { avatarCandidates, avatarFailed } from '../avatars'
import { initials, nameHue } from '../commitFiles'
import { useStore } from '../store'

/**
 * A commit author's picture in a circle; their initials on a colour of their own until (or
 * unless) a picture loads, and always when pictures are turned off in Settings.
 */
export function Avatar({
  name,
  email,
  size,
  className,
  style
}: {
  name: string
  email: string
  size: number
  className?: string
  style?: CSSProperties
}) {
  const enabled = useStore((s) => s.settings?.showAvatars ?? false)
  const [urls, setUrls] = useState<string[]>([])
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    setUrls([])
    setLoaded(false)
    if (!enabled) return
    let live = true
    void avatarCandidates(email, size).then((list) => live && setUrls(list))
    return () => {
      live = false
    }
  }, [email, size, enabled])

  const hue = nameHue(email || name)
  const url = urls[0]
  return (
    <span
      className={`avatar ${className ?? ''}`}
      style={{ ...style, width: size, height: size, fontSize: Math.max(8, Math.round(size * 0.4)), background: `hsl(${hue} 45% 38%)` }}
      title={`${name} <${email}>`}
      aria-hidden
    >
      {!loaded && initials(name)}
      {url && (
        <img
          key={url}
          src={url}
          alt=""
          width={size}
          height={size}
          referrerPolicy="no-referrer"
          draggable={false}
          style={loaded ? undefined : { opacity: 0 }}
          onLoad={() => setLoaded(true)}
          onError={() => {
            avatarFailed(url)
            setUrls((u) => u.slice(1))
          }}
        />
      )}
    </span>
  )
}
