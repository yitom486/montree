import { describe, expect, it, vi } from 'vitest'
import {
  formatAuthTerminalCommand,
  requestOpenAuthTerminal,
  requestOpenWorkspaceLocation,
  subscribeOpenAuthTerminal,
  subscribeOpenWorkspaceLocation,
} from './agent-host-bus'

describe('agent-host-bus', () => {
  it('dispatches workspace file location requests to subscriber and unsubscribes cleanly', () => {
    expect(requestOpenWorkspaceLocation({ path: '/w/a.ts', line: 10 })).toBe(false)
    const received = vi.fn()
    const stop = subscribeOpenWorkspaceLocation(received)
    expect(requestOpenWorkspaceLocation({ path: '/w/a.ts', line: 10 })).toBe(true)
    expect(received).toHaveBeenCalledWith({ path: '/w/a.ts', line: 10 })
    stop()
    expect(requestOpenWorkspaceLocation({ path: '/w/a.ts', line: 10 })).toBe(false)
  })

  it('dispatches auth terminal launch requests to subscriber', () => {
    const received = vi.fn()
    const stop = subscribeOpenAuthTerminal(received)
    expect(
      requestOpenAuthTerminal({ command: 'codex', args: ['login'], env: { FOO: 'bar' } }),
    ).toBe(true)
    expect(received).toHaveBeenCalledWith({
      command: 'codex',
      args: ['login'],
      env: { FOO: 'bar' },
    })
    stop()
  })

  it('formats POSIX and PowerShell auth terminal commands with safe quoting and env filtering', () => {
    expect(
      formatAuthTerminalCommand(
        {
          command: '/usr/local/bin/my agent',
          args: ['login', "--scope=a'b"],
          env: { API_HOST: 'https://example.com', 'BAD;KEY': 'drop-me' },
        },
        'posix',
      ),
    ).toBe("API_HOST=https://example.com '/usr/local/bin/my agent' login '--scope=a'\\''b'")

    expect(
      formatAuthTerminalCommand(
        {
          command: 'C:\\Program Files\\agent.exe',
          args: ['auth', "it's ok"],
          env: { TOKEN_ENV: 'val 1', '123INVALID': 'ignored' },
        },
        'win32',
      ),
    ).toBe("$env:TOKEN_ENV='val 1'; & 'C:\\Program Files\\agent.exe' auth 'it''s ok'")
  })
})
