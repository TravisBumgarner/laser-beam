import { CircleCheck, Clipboard, LayoutGrid, type LucideIcon, Search, Settings, Sparkles, Terminal } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  type AppResult,
  type ClipEntry,
  fillParams,
  type Preset,
  type SavedChat,
  type SavedScript,
  type ScriptResult,
} from '../shared/api'
import AiPanel from './panels/AiPanel'
import Tips from './Tips'

type View = 'search' | 'ai' | 'params'

type Row = {
  key: string
  label: string
  detail?: string
  icon?: string
  glyph?: LucideIcon
  running?: boolean
  newWindow?: boolean
  run: (newWindow?: boolean) => void
  remove?: () => void
}

// glyph fills the icon slot so command rows line up with app rows.
const COMMANDS = [
  { label: 'Todo Today', prefix: '> td', glyph: CircleCheck },
  { label: 'Ask Claude', prefix: '> ai', glyph: Sparkles },
  { label: 'Scripts', prefix: '> sc', glyph: Terminal },
  { label: 'Clipboard History', prefix: '> cb', glyph: Clipboard },
  { label: 'Search Google', prefix: '> se', glyph: Search },
  { label: 'Laser Beam Config', prefix: '> co', glyph: Settings },
]

const parse = (query: string) => {
  const match = query.match(/^>\s*(ai|cb|co|pr|sc|se|td)(?:\s+(.*)|$)/s)
  return match
    ? { mode: match[1] as 'ai' | 'cb' | 'co' | 'pr' | 'sc' | 'se' | 'td', rest: match[2] ?? '' }
    : { mode: 'apps' as const, rest: query }
}

const MODES = [
  { prefix: '> ai', label: 'Ask Claude', glyph: Sparkles },
  { prefix: '> td', label: 'Todo Today', glyph: CircleCheck },
  { prefix: '> sc', label: 'Scripts', glyph: Terminal },
  { prefix: '> pr', label: 'Presets', glyph: LayoutGrid },
  { prefix: '> cb', label: 'Clipboard History', glyph: Clipboard },
  { prefix: '> se', label: 'Search Google', glyph: Search },
  { prefix: '> co', label: 'Config', glyph: Settings },
]

const App = () => {
  const [view, setView] = useState<View>('search')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const [apps, setApps] = useState<AppResult[]>([])
  const [scripts, setScripts] = useState<SavedScript[]>([])
  const [presets, setPresets] = useState<Preset[]>([])
  const [aiPrompt, setAiPrompt] = useState('')
  const [aiChat, setAiChat] = useState<SavedChat | null>(null)
  const [chats, setChats] = useState<SavedChat[]>([])
  const [clips, setClips] = useState<ClipEntry[]>([])
  const [running, setRunning] = useState(false)
  const [todoInstalled, setTodoInstalled] = useState(true)
  const [notice, setNotice] = useState<string | null>(null)
  const [showModes, setShowModes] = useState(false)
  const [scriptResult, setScriptResult] = useState<ScriptResult | null>(null)
  const [indexing, setIndexing] = useState(false)
  const [isDev, setIsDev] = useState(false)
  // The script waiting on param values, and what's been typed for each.
  const [pending, setPending] = useState<{ script: SavedScript; values: string[] } | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  // Chromium fires mousemove when the window opens or rows shift under a still cursor; only real movement selects.
  const pointer = useRef<{ x: number; y: number } | null>(null)

  const { mode, rest } = parse(query)

  const reset = useCallback(() => {
    setView('search')
    setQuery('')
    setSelected(0)
    pointer.current = null
    setScriptResult(null)
    setNotice(null)
    setShowModes(false)
    window.api.listScripts().then(setScripts)
    window.api.listPresets().then(setPresets)
    window.api.listChats().then(setChats)
    window.api.listClips().then(setClips)
    window.api.getSettings().then((s) => setTodoInstalled(s.todoInstalled))
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [])

  useEffect(() => {
    window.api.getAppInfo().then((info) => setIsDev(info.isDev))
    window.api.isIndexing().then(setIndexing)
    return window.api.onIndexing(setIndexing)
  }, [])

  useEffect(() => {
    reset()
    return window.api.onReset(reset)
  }, [reset])

  useEffect(() => {
    let cancelled = false
    window.api.searchApps(mode === 'apps' ? rest : '').then((r) => {
      if (cancelled) return
      setApps(r)
      setSelected(0)
    })
    setSelected(0)
    return () => {
      cancelled = true
    }
  }, [mode, rest])

  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el) return
    const observer = new ResizeObserver(() => window.api.resize(el.offsetHeight))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const back = () => {
    setView('search')
    setQuery('')
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  useEffect(() => {
    if (view === 'search') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') window.api.hide()
      else if (e.key === '[' && e.metaKey) {
        e.preventDefault()
        back()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const runScript = async (script: SavedScript, values?: string[]) => {
    if (script.params.length > 0 && !values) {
      setPending({ script, values: script.params.map(() => '') })
      setView('params')
      return
    }
    const command = fillParams(script.command, script.params, values ?? [])
    if (script.runIn === 'terminal') {
      setNotice(await window.api.runInTerminal(command, script.terminal))
      return
    }
    setRunning(true)
    setScriptResult(null)
    try {
      setScriptResult(await window.api.runScript(command))
    } catch (error) {
      setScriptResult({ stdout: '', stderr: String(error), code: 1 })
    } finally {
      setRunning(false)
    }
  }

  const q = rest.trim().toLowerCase()
  // A bare ">" (or "> c" before a full prefix) lists the modes it can reach.
  const modeFilter = mode === 'apps' && query.startsWith('>') ? query.slice(1).trim().toLowerCase() : null
  const rows: Row[] =
    (query === '' && showModes) || modeFilter !== null
      ? MODES.filter(
          (m) =>
            (todoInstalled || m.prefix !== '> td') &&
            (!modeFilter || m.prefix.slice(2).startsWith(modeFilter) || m.label.toLowerCase().includes(modeFilter)),
        ).map((m) => ({
          key: m.prefix,
          label: m.label,
          glyph: m.glyph,
          detail: m.prefix,
          run: () => {
            setShowModes(false)
            if (m.prefix === '> co') window.api.openSettings()
            else {
              setQuery(`${m.prefix} `)
              inputRef.current?.focus()
            }
          },
        }))
      : mode === 'ai'
        ? [
            {
              key: 'ai',
              label: q ? `Ask Claude: ${rest.trim()}` : 'Chat with Claude',
              run: () => {
                setAiPrompt(rest)
                setAiChat(null)
                setView('ai')
              },
            },
            ...chats
              .filter((c) => c.title.toLowerCase().includes(q))
              .map((c) => ({
                key: c.id,
                label: c.title,
                detail: 'prior',
                run: () => {
                  setAiPrompt('')
                  setAiChat(c)
                  setView('ai')
                },
                remove: () => window.api.deleteChat(c.id).then(setChats),
              })),
          ]
        : mode === 'td'
          ? q
            ? [
                {
                  key: 'td',
                  label: `Add to Todo Today: ${rest.trim()}`,
                  run: () => window.api.addTodo(rest).then(setNotice),
                },
              ]
            : []
          : mode === 'se'
            ? q
              ? [{ key: 'se', label: `Search Google: ${rest.trim()}`, run: () => window.api.searchWeb(rest) }]
              : []
            : mode === 'co'
              ? [{ key: 'co', label: 'Config', run: () => window.api.openSettings() }]
              : mode === 'cb'
                ? clips
                    .filter((c) => c.text.toLowerCase().includes(q))
                    .slice(0, 50)
                    .map((c) => ({
                      key: `${c.copiedAt}-${c.text}`,
                      label: c.text.replace(/\s+/g, ' ').trim().slice(0, 80),
                      detail: new Date(c.copiedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
                      run: () => window.api.pasteClip(c.text),
                      remove: () => window.api.deleteClip(c.text).then(setClips),
                    }))
                : mode === 'pr'
                  ? presets
                      .filter((p) => p.name.toLowerCase().includes(q))
                      .map((p) => ({
                        key: p.id,
                        label: p.name,
                        detail: p.steps.map((st) => `${st.app} ${st.position}`).join(' · '),
                        run: () => window.api.runPreset(p.id).then(setNotice),
                      }))
                  : mode === 'sc'
                    ? scripts
                        .filter((s) => s.name.toLowerCase().includes(q))
                        .map((s) => ({
                          key: s.id,
                          label: s.name,
                          detail: s.command.split('\n')[0],
                          run: () => runScript(s),
                        }))
                    : [
                        // Commands that switch the bar into a prefix mode, e.g. picking "Todo Today" starts > td.
                        ...(q
                          ? COMMANDS.filter(
                              (c) => (todoInstalled || c.prefix !== '> td') && c.label.toLowerCase().includes(q),
                            ).map((c) => ({
                              key: c.prefix,
                              label: c.label,
                              glyph: c.glyph,
                              detail: c.prefix,
                              run: () => setQuery(`${c.prefix} `),
                            }))
                          : []),
                        ...apps.map((a) => ({
                          key: a.path,
                          label: a.name,
                          icon: a.icon,
                          running: a.running,
                          newWindow: a.kind !== 'setting' && a.kind !== 'action',
                          detail:
                            a.kind === 'setting'
                              ? 'System Settings'
                              : a.kind === 'action'
                                ? 'System'
                                : a.kind === 'folder'
                                  ? a.path.replace(/\/[^/]+$/, '') || '/'
                                  : undefined,
                          run: (newWindow?: boolean) => window.api.openApp(a.path, rest, newWindow),
                          remove: a.boosted
                            ? () =>
                                window.api
                                  .clearPick(rest, a.path)
                                  .then(() => window.api.searchApps(rest))
                                  .then(setApps)
                            : undefined,
                        })),
                      ]

  const onSearchKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') window.api.hide()
    else if (e.key === 'ArrowDown' && query === '' && !showModes) {
      e.preventDefault()
      setShowModes(true)
      setSelected(0)
    } else if (e.key === 'ArrowUp' && showModes && query === '' && selected === 0) {
      e.preventDefault()
      setShowModes(false)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelected((s) => Math.min(s + 1, rows.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelected((s) => Math.max(s - 1, 0))
    } else if (e.key === 'Backspace' && e.metaKey && rows[selected]?.remove) {
      e.preventDefault()
      rows[selected].remove?.()
      setSelected((s) => Math.max(0, Math.min(s, rows.length - 2)))
    } else if (e.key === 'Enter' && rows[selected]) {
      e.preventDefault()
      rows[selected].run(e.metaKey)
    }
  }

  return (
    <div ref={rootRef} className="root">
      {view === 'search' && (
        <>
          <div className="search-row">
            <input
              ref={inputRef}
              className="search"
              value={query}
              placeholder="Laser Beam"
              onChange={(e) => {
                setQuery(e.target.value)
                setScriptResult(null)
                setNotice(null)
                setShowModes(false)
              }}
              onKeyDown={onSearchKeyDown}
            />
            {query === '' && !showModes && <span className="down-hint">↓</span>}
            <div className="badges">
              {indexing && <span className="badge">Indexing…</span>}
              {isDev && <span className="badge dev-badge">DEV</span>}
            </div>
          </div>
          {rows.length > 0 && (
            <>
              <ul className="menu">
                {rows.map((r, i) => (
                  <li
                    key={r.key}
                    className={i === selected ? 'menu-item selected' : 'menu-item'}
                    onMouseMove={(e) => {
                      const last = pointer.current
                      pointer.current = { x: e.screenX, y: e.screenY }
                      if (last && (last.x !== e.screenX || last.y !== e.screenY)) setSelected(i)
                    }}
                    onMouseDown={(e) => {
                      e.preventDefault()
                      r.run(e.metaKey)
                    }}
                  >
                    <span className="app-row">
                      {r.icon && <img className="app-icon" src={r.icon} alt="" />}
                      {!r.icon && r.glyph && (
                        <span className="app-icon glyph">
                          {/* strokeWidth is on Lucide's 24-unit grid; 1.826 draws 1.75px lines at size 23. */}
                          <r.glyph size={23} strokeWidth={1.826} />
                        </span>
                      )}
                      {r.label}
                      {r.running && <span className="badge">Open</span>}
                    </span>
                    {mode === 'sc' ? (
                      <pre className="script-preview">{scripts.find((s) => s.id === r.key)?.command}</pre>
                    ) : (
                      <kbd className="mono row-detail">{r.detail}</kbd>
                    )}
                    <kbd className="row-enter">{i === selected ? '↵' : ''}</kbd>
                  </li>
                ))}
              </ul>
              {notice && <div className="panel-body error">{notice}</div>}
              {(running || scriptResult) && (
                <div className="panel-body">
                  {running && <div className="muted">Running…</div>}
                  {scriptResult && (
                    <pre className={scriptResult.code === 0 ? 'output' : 'output error'}>
                      {scriptResult.stdout}
                      {scriptResult.stderr}
                      {!scriptResult.stdout && !scriptResult.stderr && `exit ${scriptResult.code}`}
                    </pre>
                  )}
                </div>
              )}
              <Tips
                tips={[
                  '↑↓ select',
                  '↵ open',
                  ...(rows[selected]?.newWindow ? ['⌘↵ new window'] : []),
                  ...(rows[selected]?.remove ? [mode === 'apps' ? '⌘⌫ forget' : '⌘⌫ delete'] : []),
                  'esc close',
                ]}
              />
            </>
          )}
          {mode === 'pr' && presets.length === 0 && (
            <div className="panel-body muted">No saved presets. Add some in {'> co'} → Presets.</div>
          )}
          {mode === 'cb' && clips.length === 0 && (
            <div className="panel-body muted">Nothing copied yet. Copy some text and it will show up here.</div>
          )}
          {mode === 'td' && !q && <div className="panel-body muted">Type a task, then ↵ to add it to today.</div>}
          {mode === 'sc' && scripts.length === 0 && (
            <div className="panel-body muted">No saved scripts. Add some in {'> co'} → Scripts.</div>
          )}
        </>
      )}
      {view === 'ai' && <AiPanel initialPrompt={aiPrompt} initialChat={aiChat} />}
      {view === 'params' && pending && (
        <>
          <form
            className="search-row param-bar"
            onSubmit={(e) => {
              e.preventDefault()
              setView('search')
              // A blank param falls back to its default.
              runScript(
                pending.script,
                pending.script.params.map((p, i) => pending.values[i] || p.default),
              )
              requestAnimationFrame(() => inputRef.current?.focus())
            }}
          >
            <span className="param-script">
              {'> sc'} {pending.script.name}
            </span>
            {pending.script.params.map((p, i) => (
              <input
                key={p.name}
                className="param-input"
                autoFocus={i === 0}
                spellCheck={false}
                placeholder={p.default || p.name}
                title={p.name}
                value={pending.values[i]}
                onChange={(e) =>
                  setPending({ ...pending, values: pending.values.map((v, j) => (j === i ? e.target.value : v)) })
                }
              />
            ))}
            <button type="submit" hidden />
          </form>
          <Tips tips={['tab next', '↵ run', '⌘[ back', 'esc close']} />
        </>
      )}
    </div>
  )
}

export default App
