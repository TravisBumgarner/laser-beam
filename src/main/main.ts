import { execFile } from 'node:child_process'
import path from 'node:path'
import tty from 'node:tty'
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, powerMonitor, screen, shell } from 'electron'
import { UpdateSourceType, updateElectronApp } from 'update-electron-app'
import {
  LAYOUT_POSITIONS,
  type Layout,
  type PermissionId,
  type Settings,
  TERMINALS,
  type TerminalApp,
  validParams,
} from '../shared/api'
import { chat, deleteChat, IMAGE_DATA_URL, listChats, recordChat } from './ai'
import { openApp, searchApps, watchApps } from './apps'
import { exportAll, getSchedule, importAll, setSchedule, startAutoBackup, validSchedule } from './backup'
import { deleteClip, listClips, pasteClip, watchClipboard } from './clipboard'
import {
  buildFolderIndex,
  folderIndexEvents,
  isIndexing,
  listSearchFolders,
  setSearchFolders,
  validFolders,
} from './folders'
import { clearPick, recordPick } from './history'
import { currentHotkey, HOTKEYS, type Hotkey, registerDevHotkey, registerHotkey } from './hotkey'
import { log } from './log'
import { initLaunchAtLogin, setLaunchAtLogin } from './loginItem'
import { completeSetup, listPermissions, markSetupPending, requestPermission, setupNeeded } from './permissions'
import { deletePreset, listPresets, runPreset, savePreset } from './presets'
import { deleteScript, listScripts, reorderScripts, runInTerminal, runScript, saveScript } from './scripts'
import { getTheme, setTheme } from './theme'
import { checkVersion, isFreshInstall, markNotesSeen, notesUnseen } from './version'

// update.electronjs.org only answers the all-lowercase owner/repo path.
updateElectronApp({
  updateSource: { type: UpdateSourceType.ElectronPublicUpdateService, repo: 'travisbumgarner/laser-beam' },
})

// Logging to a closed terminal (dev process killed) throws EPIPE; ignore it.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {})

const WIDTH = 680
const MAX_HEIGHT = 520

let win: BrowserWindow | null = null
let anchor = { x: 0, y: 0 }
let dialogOpen = false

// Snapshot of everything that might explain the panel showing on the wrong Space/display or not at all.
const winState = () => {
  const cursor = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursor)
  return {
    cursor,
    cursorDisplay: { id: display.id, bounds: display.bounds, workArea: display.workArea },
    win: win
      ? {
          destroyed: win.isDestroyed(),
          visible: win.isVisible(),
          focused: win.isFocused(),
          minimized: win.isMinimized(),
          allWorkspaces: win.isVisibleOnAllWorkspaces(),
          alwaysOnTop: win.isAlwaysOnTop(),
          bounds: win.getBounds(),
          display: screen.getDisplayMatching(win.getBounds()).id,
          crashed: win.webContents.isCrashed(),
        }
      : null,
    focusedWindow: BrowserWindow.getFocusedWindow()?.getTitle() ?? null,
    settingsOpen: !!settingsWin,
    dialogOpen,
    hotkey: currentHotkey(),
    hotkeyRegistered: globalShortcut.isRegistered(currentHotkey()),
  }
}

// Electron's isVisible() can say true while macOS shows nothing, so ask the window server directly.
const ON_SCREEN_JXA = `ObjC.import("CoreGraphics")
function run([id]) {
  const all = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll, 0)))
  const w = all.find((w) => w.kCGWindowNumber === Number(id))
  return JSON.stringify(w ? { onscreen: !!w.kCGWindowIsOnscreen, layer: w.kCGWindowLayer, alpha: w.kCGWindowAlpha, bounds: w.kCGWindowBounds } : null)
}`

const onScreen = (done: (result: unknown) => void) => {
  const id = win?.getMediaSourceId().split(':')[1]
  if (!id) return done(null)
  execFile('osascript', ['-l', 'JavaScript', '-e', ON_SCREEN_JXA, id], (err, stdout) => {
    if (err) return done({ error: err.message })
    try {
      done({ windowId: Number(id), ...JSON.parse(stdout) })
    } catch {
      done({ windowId: Number(id), raw: stdout.trim() })
    }
  })
}

const hideWin = (reason: string) => {
  log('hide', { reason, visible: win?.isVisible() })
  win?.hide()
}

const createWindow = () => {
  win = new BrowserWindow({
    width: WIDTH,
    height: 60,
    type: 'panel',
    acceptFirstMouse: true,
    frame: false,
    resizable: false,
    show: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    fullscreenable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  // Show over full-screen apps and on whichever Space is active, above their windows.
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  win.setAlwaysOnTop(true, 'pop-up-menu')

  win.on('blur', () => {
    if (!win || dialogOpen) {
      log('blur:ignored', { dialogOpen })
      return
    }
    // Clicking inside the panel can briefly blur it on macOS; only hide when the click was elsewhere.
    const { x, y } = screen.getCursorScreenPoint()
    const b = win.getBounds()
    if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) {
      log('blur:refocus', { cursor: { x, y }, bounds: b })
      win.focus()
      return
    }
    hideWin('blur')
  })
  for (const event of ['show', 'hide', 'focus', 'move', 'closed', 'unresponsive', 'responsive'] as const) {
    win.on(event as 'show', () => log(`win:${event}`, win && !win.isDestroyed() ? { bounds: win.getBounds() } : {}))
  }
  win.webContents.on('render-process-gone', (_e, details) => log('win:render-process-gone', { ...details }))

  loadRenderer(win)
}

const loadRenderer = (w: BrowserWindow, hash = '') => {
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    w.loadURL(`${MAIN_WINDOW_VITE_DEV_SERVER_URL}${hash ? `#${hash}` : ''}`)
  } else {
    w.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`), { hash })
  }
}

let settingsWin: BrowserWindow | null = null

const openSettings = () => {
  hideWin('openSettings')
  if (settingsWin) {
    settingsWin.show()
    settingsWin.focus()
    return
  }
  settingsWin = new BrowserWindow({
    width: 900,
    height: 600,
    minWidth: 640,
    minHeight: 400,
    title: 'Laser Beam Settings',
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#1e1e1e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  settingsWin.on('closed', () => {
    settingsWin = null
  })
  loadRenderer(settingsWin, 'settings')
  app.focus({ steal: true })
}

const toggle = () => {
  log('hotkey:pressed', winState())
  if (!win) return
  if (win.isVisible()) hideWin('toggle')
  else showWin()
}

// After sleep macOS sometimes leaves the panel off screen while Electron reports it visible and focused.
// Nothing on the existing window clears that, so throw it away and open a fresh one.
const recreateAndShow = () => {
  const old = win
  createWindow()
  old?.destroy()
  win?.once('ready-to-show', () => showWin(false))
}

const showWin = (canRecover = true) => {
  if (!win) return
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  win.webContents.send('window:reset')
  anchor = {
    x: Math.round(workArea.x + (workArea.width - WIDTH) / 2),
    y: Math.round(workArea.y + workArea.height * 0.3),
  }
  win.setBounds({ ...anchor, width: WIDTH, height: 60 })
  // After sleep the panel can get pinned to one desktop while still reporting "all Spaces"; re-setting
  // it to the same value is a no-op, so turn it off and back on before every open.
  win.setVisibleOnAllWorkspaces(false)
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  win.setAlwaysOnTop(true, 'pop-up-menu')
  win.show()
  win.setBounds({ ...anchor, width: WIDTH, height: 60 })
  win.focus()
  log('toggle:shown', { anchor, ...winState() })
  // macOS may still be moving Spaces; see where the panel actually ended up a moment later.
  setTimeout(() => {
    const state = winState()
    onScreen((actual) => {
      log('toggle:shown+250ms', { ...state, windowServer: actual })
      const offScreen = (actual as { onscreen?: boolean } | null)?.onscreen === false
      if (offScreen && canRecover && win?.isVisible()) {
        log('recover:recreate')
        recreateAndShow()
      }
    })
  }, 250)
}

const TODO_TODAY_URL = 'https://travisbumgarner.dev/marketing/todo'

const todoInstalled = () =>
  app.getApplicationInfoForProtocol('todo-today://').then(
    () => true,
    () => false,
  )

const settings = async (): Promise<Settings> => ({
  hotkey: currentHotkey(),
  launchAtLogin: app.getLoginItemSettings().openAtLogin,
  searchFolders: listSearchFolders(),
  theme: getTheme(),
  todoInstalled: await todoInstalled(),
})

const registerIpc = () => {
  ipcMain.on('window:hide', () => hideWin('renderer'))
  ipcMain.on('window:resize', (_e, height: unknown) => {
    if (!win?.isVisible() || typeof height !== 'number' || !Number.isFinite(height)) return
    win?.setBounds({ ...anchor, width: WIDTH, height: Math.min(MAX_HEIGHT, Math.max(60, Math.ceil(height))) })
  })
  ipcMain.handle('settings:get', () => settings())
  ipcMain.handle('folders:indexing', () => isIndexing())
  folderIndexEvents.on('indexing', (value: boolean) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('folders:indexing', value)
  })
  ipcMain.handle('settings:launchAtLogin', (_e, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('Invalid value')
    setLaunchAtLogin(enabled)
    return settings()
  })
  ipcMain.handle('settings:theme', (_e, id: unknown) => {
    if (typeof id !== 'string' || !/^[a-z-]+$/.test(id)) throw new Error('Invalid theme')
    setTheme(id)
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('theme:changed', id)
    return settings()
  })
  ipcMain.handle('settings:searchFolders', (_e, folders: unknown) => {
    if (!validFolders(folders)) throw new Error('Invalid folders')
    setSearchFolders(folders)
    return settings()
  })
  ipcMain.handle('apps:search', (_e, query: unknown) => (typeof query === 'string' ? searchApps(query) : []))
  ipcMain.handle('history:clear', (_e, query: unknown, target: unknown) => {
    if (typeof query !== 'string' || typeof target !== 'string') throw new Error('Invalid entry')
    clearPick(query, target)
  })
  ipcMain.handle('apps:open', async (_e, appPath: unknown, query: unknown, newWindow: unknown) => {
    if (typeof appPath !== 'string') throw new Error('Invalid path')
    // Open first, then hide: hiding first hands focus back to the previous app, which can
    // immediately steal it from apps that close on blur (like todo-today's menu bar popover).
    await openApp(appPath, newWindow === true)
    if (typeof query === 'string') recordPick(query, appPath)
    hideWin('ipc')
  })
  ipcMain.handle('web:search', async (_e, query: unknown) => {
    if (typeof query !== 'string' || !query.trim()) return
    const url = `https://www.google.com/search?q=${encodeURIComponent(query.trim())}`
    await new Promise((resolve) => execFile('open', ['-a', 'Firefox', url], resolve))
    hideWin('ipc')
  })
  ipcMain.handle('script:run', (_e, command: unknown) => {
    if (typeof command !== 'string' || !command.trim()) throw new Error('Invalid command')
    return runScript(command)
  })
  ipcMain.handle('script:terminal', async (_e, command: unknown, terminal: unknown) => {
    if (typeof command !== 'string' || !command.trim()) throw new Error('Invalid command')
    if (!TERMINALS.includes(terminal as TerminalApp)) throw new Error('Invalid terminal')
    const error = await runInTerminal(command, terminal as TerminalApp)
    if (!error) hideWin('terminal')
    return error
  })
  ipcMain.handle('scripts:list', () => listScripts())
  ipcMain.handle('scripts:save', (_e, draft: unknown) => {
    const { id, name, command, runIn, terminal, params } = (draft ?? {}) as Record<string, unknown>
    if (typeof name !== 'string' || !name.trim() || typeof command !== 'string' || !command.trim()) {
      throw new Error('Name and command are required')
    }
    if (id !== null && typeof id !== 'string') throw new Error('Invalid id')
    if (runIn !== 'internal' && runIn !== 'terminal') throw new Error('Invalid run mode')
    if (!TERMINALS.includes(terminal as TerminalApp)) throw new Error('Invalid terminal')
    if (!validParams(params)) throw new Error('Param names must be letters, digits or _, and not start with a digit')
    if (new Set(params.map((p) => p.name)).size !== params.length) throw new Error('Param names must be unique')
    return saveScript({ id, name: name.trim(), command, runIn, terminal: terminal as TerminalApp, params })
  })
  ipcMain.handle('presets:list', () => listPresets())
  ipcMain.handle('presets:save', (_e, draft: unknown) => {
    const { id, name, layout, steps } = (draft ?? {}) as Record<string, unknown>
    if (typeof layout !== 'string' || !(layout in LAYOUT_POSITIONS)) throw new Error('Invalid layout')
    const positions: string[] = LAYOUT_POSITIONS[layout as Layout]
    const valid =
      Array.isArray(steps) &&
      steps.length === positions.length &&
      steps.every(
        (s) =>
          s &&
          typeof s.app === 'string' &&
          s.app.trim() &&
          positions.includes(s.position) &&
          typeof s.newWindow === 'boolean',
      )
    if (typeof name !== 'string' || !name.trim() || !valid)
      throw new Error('Name and an app for every cell are required')
    if (id !== null && typeof id !== 'string') throw new Error('Invalid id')
    return savePreset({ id, name: name.trim(), layout: layout as Layout, steps })
  })
  ipcMain.handle('presets:delete', (_e, id: unknown) => {
    if (typeof id !== 'string') throw new Error('Invalid id')
    return deletePreset(id)
  })
  ipcMain.handle('presets:run', async (_e, id: unknown) => {
    const preset = listPresets().find((p) => p.id === id)
    if (!preset) return 'Preset not found'
    hideWin('ipc')
    const error = await runPreset(preset)
    if (error) {
      log('show', { reason: 'presetError', error })
      win?.show()
    }
    return error
  })
  ipcMain.on('settings:open', () => openSettings())
  ipcMain.handle('settings:hotkey', (_e, key: unknown) => {
    if (!HOTKEYS.includes(key as Hotkey)) throw new Error('Invalid hotkey')
    return registerHotkey(toggle, key as Hotkey)
  })
  ipcMain.on('keyboard:shortcuts', () =>
    shell.openExternal('x-apple.systempreferences:com.apple.Keyboard-Settings.extension'),
  )
  ipcMain.on('todo:get', () => shell.openExternal(TODO_TODAY_URL))
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    isDev: !app.isPackaged,
    notesUnseen: notesUnseen(),
    setupNeeded: setupNeeded(),
  }))
  ipcMain.handle('permissions:list', () => listPermissions())
  ipcMain.handle('permissions:request', (_e, id: unknown) => requestPermission(id as PermissionId))
  ipcMain.handle('setup:complete', () => completeSetup())
  ipcMain.handle('app:notesSeen', () => markNotesSeen())
  ipcMain.handle('todo:add', async (_e, title: unknown) => {
    if (typeof title !== 'string') throw new Error('Invalid title')
    const trimmed = title.trim()
    try {
      if (trimmed) {
        await shell.openExternal(`todo-today://add?title=${encodeURIComponent(trimmed)}`, { activate: false })
      } else {
        // An empty title opens todo-today itself (re-opening the bundle also shows its menu bar popover).
        const { path: appPath } = await app.getApplicationInfoForProtocol('todo-today://')
        const error = await shell.openPath(appPath)
        if (error) throw new Error(error)
      }
    } catch {
      return 'Todo Today 4.5.0 or newer is needed for > td. Update it, or run it once so macOS registers it.'
    }
    hideWin('ipc')
    return null
  })
  ipcMain.handle('scripts:reorder', (_e, ids: unknown) => {
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) throw new Error('Invalid ids')
    return reorderScripts(ids)
  })
  ipcMain.handle('scripts:delete', (_e, id: unknown) => {
    if (typeof id !== 'string') throw new Error('Invalid id')
    return deleteScript(id)
  })
  const withDialog = async <T>(target: BrowserWindow | null, fn: (w: BrowserWindow) => Promise<T>) => {
    if (!target) return null
    dialogOpen = true
    try {
      return await fn(target)
    } finally {
      dialogOpen = false
      target.focus()
    }
  }
  ipcMain.handle('dialog:pickFolder', (e) =>
    withDialog(BrowserWindow.fromWebContents(e.sender), async (w) => {
      const { canceled, filePaths } = await dialog.showOpenDialog(w, { properties: ['openDirectory'] })
      return canceled ? null : (filePaths[0] ?? null)
    }),
  )
  ipcMain.handle('backup:export', (e) => withDialog(BrowserWindow.fromWebContents(e.sender), exportAll))
  ipcMain.handle('backup:schedule:get', () => getSchedule())
  ipcMain.handle('backup:schedule:set', (_e, schedule: unknown) => {
    if (!validSchedule(schedule)) throw new Error('Invalid schedule')
    return setSchedule(schedule)
  })
  ipcMain.handle('backup:import', (e) => withDialog(BrowserWindow.fromWebContents(e.sender), importAll))
  ipcMain.handle('ai:chat', async (_e, prompt: unknown, sessionId: unknown, images: unknown) => {
    if (typeof prompt !== 'string') return { ok: false, error: 'Empty prompt' }
    if (sessionId !== null && (typeof sessionId !== 'string' || !/^[\w-]+$/.test(sessionId))) {
      return { ok: false, error: 'Invalid session' }
    }
    if (!Array.isArray(images) || !images.every((i) => typeof i === 'string' && IMAGE_DATA_URL.test(i))) {
      return { ok: false, error: 'Invalid image' }
    }
    if (!prompt.trim() && images.length === 0) return { ok: false, error: 'Empty prompt' }
    const result = await chat(prompt, sessionId, images)
    if (result.ok) recordChat(sessionId, result.sessionId, prompt, result.text, images.length)
    return result
  })
  ipcMain.handle('ai:list', () => listChats())
  ipcMain.handle('clipboard:list', () => listClips())
  ipcMain.handle('clipboard:delete', (_e, text: unknown) => {
    if (typeof text !== 'string') throw new Error('Invalid text')
    return deleteClip(text)
  })
  ipcMain.handle('ai:delete', (_e, id: unknown) => {
    if (typeof id !== 'string') throw new Error('Invalid id')
    return deleteChat(id)
  })
  ipcMain.handle('clipboard:paste', async (_e, text: unknown) => {
    if (typeof text !== 'string') throw new Error('Invalid text')
    // Hide first so the previous app is frontmost when the paste keystroke lands.
    hideWin('ipc')
    await pasteClip(text)
  })
}

// Ctrl+C / kill should always stop the app, and in dev so should forge going away.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => app.exit(0))
if (!app.isPackaged) {
  const startedInTerminal = tty.isatty(1)
  setInterval(() => {
    if (process.ppid === 1 || (startedInTerminal && !tty.isatty(1))) app.exit(0)
  }, 1000).unref()
}

app.whenReady().then(() => {
  app.dock?.hide()
  const updated = checkVersion()
  if (isFreshInstall()) markSetupPending()
  initLaunchAtLogin()
  buildFolderIndex()
  startAutoBackup()
  registerIpc()
  watchApps()
  watchClipboard()
  createWindow()
  if (updated || setupNeeded()) openSettings()
  // Dev builds use ⌃Space so they can run next to the installed app without fighting over its shortcut.
  const hotkeyError = app.isPackaged ? registerHotkey(toggle) : registerDevHotkey(toggle)
  log('startup', { version: app.getVersion(), hotkeyError, displays: screen.getAllDisplays().map((d) => d.id) })
  if (hotkeyError) console.error(hotkeyError)
  for (const event of ['suspend', 'resume', 'lock-screen', 'unlock-screen'] as const) {
    powerMonitor.on(event as 'suspend', () => log(`power:${event}`, winState()))
  }
  screen.on('display-added', (_e, d) => log('display:added', { id: d.id, bounds: d.bounds }))
  screen.on('display-removed', (_e, d) => log('display:removed', { id: d.id }))
  screen.on('display-metrics-changed', (_e, d, changed) => log('display:changed', { id: d.id, changed }))
  app.on('did-become-active', () => log('app:active'))
  app.on('did-resign-active', () => log('app:inactive'))
})

// Windows only ever show the bundled renderer: block navigation and new windows.
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('will-redirect', (event) => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
})

app.on('will-quit', () => globalShortcut.unregisterAll())
app.on('window-all-closed', () => {})
