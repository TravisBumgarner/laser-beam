import { type ClipboardEvent, useEffect, useRef, useState } from 'react'
import type { ChatMessage, SavedChat } from '../../shared/api'
import Panel from './Panel'

// The image types the Claude API accepts.
const SUPPORTED_IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

const AiPanel = ({ initialPrompt, initialChat }: { initialPrompt: string; initialChat?: SavedChat | null }) => {
  const [messages, setMessages] = useState<ChatMessage[]>(initialChat?.messages ?? [])
  const [sessionId, setSessionId] = useState<string | null>(initialChat?.id ?? null)
  const [input, setInput] = useState('')
  const [images, setImages] = useState<string[]>([])
  const [thinking, setThinking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    endRef.current?.scrollIntoView()
  }, [messages, thinking])

  const sentInitial = useRef(false)
  useEffect(() => {
    if (sentInitial.current || !initialPrompt.trim()) return
    sentInitial.current = true
    send(initialPrompt, [])
  })

  // Reads image files off the clipboard as data URLs; text pastes fall through to the input.
  const onPaste = (e: ClipboardEvent) => {
    const files = [...e.clipboardData.files].filter((f) => SUPPORTED_IMAGES.includes(f.type))
    if (files.length === 0) return
    e.preventDefault()
    for (const file of files) {
      const reader = new FileReader()
      reader.onload = () => setImages((prev) => [...prev, String(reader.result)])
      reader.readAsDataURL(file)
    }
  }

  const send = async (prompt = input, attached = images) => {
    const text = prompt.trim()
    if ((!text && attached.length === 0) || thinking) return
    setMessages((m) => [...m, { role: 'user', content: text, images: attached }])
    setInput('')
    setImages([])
    setError(null)
    setThinking(true)
    const result = await window.api.chat(text, sessionId, attached)
    setThinking(false)
    if (result.ok) {
      setSessionId(result.sessionId)
      setMessages((m) => [...m, { role: 'assistant', content: result.text }])
    } else {
      setError(result.error)
    }
  }

  return (
    <Panel title="AI" tips={['↵ send', '⌘V paste image', '⌘[ back', 'esc close']}>
      {messages.length > 0 && (
        <div className="chat">
          {messages.map((m, i) => (
            <div key={`${i}-${m.role}`} className={`bubble ${m.role}`}>
              {m.images && m.images.length > 0 && (
                <div className="thumbs">
                  {m.images.map((src, j) => (
                    <img key={`${i}-${j}`} src={src} alt="" />
                  ))}
                </div>
              )}
              {m.content}
            </div>
          ))}
          {thinking && <div className="bubble assistant muted">…</div>}
          <div ref={endRef} />
        </div>
      )}
      {error && <div className="output error">{error}</div>}
      {images.length > 0 && (
        <div className="thumbs">
          {images.map((src, i) => (
            <button
              key={`pending-${i}-${src.length}`}
              type="button"
              className="thumb"
              title="Remove"
              onClick={() => setImages((prev) => prev.filter((_, j) => j !== i))}
            >
              <img src={src} alt="" />
            </button>
          ))}
        </div>
      )}
      <input
        autoFocus
        className="field"
        placeholder="Ask Claude…"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onPaste={onPaste}
        onKeyDown={(e) => {
          if (e.key === 'Enter') send()
        }}
      />
    </Panel>
  )
}

export default AiPanel
