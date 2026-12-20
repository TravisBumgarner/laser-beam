import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app } from 'electron'
import type { ChatResult, SavedChat } from '../shared/api'

// The image types the Claude API accepts, as data URLs from the renderer.
export const IMAGE_DATA_URL = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/

const toContent = (prompt: string, images: string[]) => [
  ...images.map((url) => {
    const [, mediaType, data] = url.match(/^data:(image\/\w+);base64,(.+)$/) ?? []
    return { type: 'image', source: { type: 'base64', media_type: mediaType, data } }
  }),
  ...(prompt.trim() ? [{ type: 'text', text: prompt }] : []),
]

// Runs the logged-in Claude Code CLI so usage counts against the user's Claude plan.
// Uses stream-json input so pasted images go in as real image content, not file paths.
export const chat = (prompt: string, sessionId: string | null, images: string[] = []) =>
  new Promise<ChatResult>((resolve) => {
    const args = ['claude', '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']
    if (sessionId) args.push('--resume', sessionId)
    // A login shell skips ~/.zshrc, where the native installer puts ~/.local/bin on PATH, so add the usual spots.
    const extra = [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin']
    const env = { ...process.env, PATH: [...extra, process.env.PATH].filter(Boolean).join(':') }
    const child = spawn('/bin/zsh', ['-lc', args.map((a) => `'${a}'`).join(' ')], { cwd: os.homedir(), env })

    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => {
      stdout += d
    })
    child.stderr.on('data', (d) => {
      stderr += d
    })
    child.on('error', (error) => resolve({ ok: false, error: error.message }))
    child.on('close', () => {
      // Each stdout line is one JSON event; the last "result" event holds the reply.
      const data = stdout
        .split('\n')
        .map((line) => {
          try {
            return JSON.parse(line)
          } catch {
            return null
          }
        })
        .filter((event) => event?.type === 'result')
        .pop()
      if (!data) resolve({ ok: false, error: stderr.trim() || stdout.trim() || 'Failed to run claude CLI.' })
      else if (data.is_error) resolve({ ok: false, error: String(data.result ?? 'Claude returned an error.') })
      else resolve({ ok: true, text: String(data.result ?? ''), sessionId: String(data.session_id) })
    })

    const message = { type: 'user', message: { role: 'user', content: toContent(prompt, images) } }
    child.stdin.end(`${JSON.stringify(message)}\n`)
  })

const historyFile = () => path.join(app.getPath('userData'), 'chats.json')

export const listChats = (): SavedChat[] => {
  try {
    return JSON.parse(fs.readFileSync(historyFile(), 'utf8'))
  } catch {
    return []
  }
}

export const deleteChat = (id: string) => {
  const chats = listChats().filter((c) => c.id !== id)
  fs.mkdirSync(path.dirname(historyFile()), { recursive: true })
  fs.writeFileSync(historyFile(), JSON.stringify(chats, null, 2))
  return chats
}

// Records a finished exchange, moving the chat to the top of the history.
export const recordChat = (prevId: string | null, nextId: string, prompt: string, reply: string, imageCount = 0) => {
  const chats = listChats()
  const existing = chats.find((c) => c.id === (prevId ?? nextId))
  const entry: SavedChat = {
    id: nextId,
    title: existing?.title ?? (prompt.trim().split('\n')[0].slice(0, 80) || 'Image'),
    messages: [
      ...(existing?.messages ?? []),
      // History keeps a note of pasted images rather than the image data itself.
      {
        role: 'user',
        content: [prompt.trim(), imageCount ? `[${imageCount} image${imageCount > 1 ? 's' : ''}]` : '']
          .filter(Boolean)
          .join('\n'),
      },
      { role: 'assistant', content: reply },
    ],
  }
  const rest = chats.filter((c) => c !== existing && c.id !== nextId)
  fs.mkdirSync(path.dirname(historyFile()), { recursive: true })
  fs.writeFileSync(historyFile(), JSON.stringify([entry, ...rest].slice(0, 50), null, 2))
}
