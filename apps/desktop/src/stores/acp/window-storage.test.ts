// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createWindowChatStorage,
  windowChatStorageKey,
  LEGACY_CHAT_KEY,
  readPersistedSessionSeqMap,
  writePersistedSessionSeqMap,
  clearPersistedSessionSeqMap,
} from './window-storage'

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})
describe('window chat persistence', () => {
  it('preserves primary history and only copies preferences into a new window', () => {
    const legacy = { state: { panelOpen: true, selectedRuntimeId: 'opencode', preferredConfigByRuntime: { opencode: { model: 'a' } }, activeThreadId: 'old', threads: [{ id: 'old', agentSessionIds: { opencode: 'old-session' } }], sessionId: 'old-session' }, version: 0 }
    localStorage.setItem(LEGACY_CHAT_KEY, JSON.stringify(legacy))
    expect(JSON.parse(createWindowChatStorage(localStorage, 'main').getItem(LEGACY_CHAT_KEY) as string)).toEqual(legacy)
    const key = windowChatStorageKey('second')
    const storage = createWindowChatStorage(localStorage, 'second')
    const inherited = JSON.parse(storage.getItem(key) as string).state
    expect(inherited.selectedRuntimeId).toBe('opencode')
    expect(inherited.activeThreadId).toBeUndefined()
    expect(inherited.threads).toBeUndefined()
    expect(inherited.sessionId).toBeUndefined()
    storage.setItem(key, JSON.stringify({ state: { activeThreadId: 'second-only' } }))
    expect(JSON.parse(storage.getItem(key) as string).state.activeThreadId).toBe('second-only')
    expect(localStorage.getItem(LEGACY_CHAT_KEY)).toBe(JSON.stringify(legacy))
    expect(windowChatStorageKey('third')).not.toBe(key)
  })

  it('persists session seq cursors per window scope in sessionStorage and ignores invalid values', () => {
    writePersistedSessionSeqMap('main', { 'mock-window::s1': 4, 'bad::neg': -1, 'bad::zero': 0 })
    writePersistedSessionSeqMap('win-2', { 'mock-window::s2': 9 })

    expect(readPersistedSessionSeqMap('main')).toEqual({ 'mock-window::s1': 4 })
    expect(readPersistedSessionSeqMap('win-2')).toEqual({ 'mock-window::s2': 9 })

    clearPersistedSessionSeqMap('main')
    expect(readPersistedSessionSeqMap('main')).toEqual({})
    expect(readPersistedSessionSeqMap('win-2')).toEqual({ 'mock-window::s2': 9 })
  })
})
