import { mkdtempSync, rmSync, appendFileSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AcpSessionJournal,
  FileSessionJournalStorage,
  MemorySessionJournalStorage,
} from './session-journal'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'montree-acp-journal-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('AcpSessionJournal', () => {
  it('recovers a long renderer outage while bounding the bytes retained for large tools', async () => {
    const journal = new AcpSessionJournal()
    for (let i = 0; i < 4400; i++) journal.append('runtime', 'text', { text: String(i) })
    const gap = await journal.replaySince('runtime', 'text', 1091)
    expect(gap.truncated).toBe(false)
    expect(gap.events).toHaveLength(3309)
    expect(gap.events[0]?.seq).toBe(1092)
    for (let i = 0; i < 64; i++) journal.append('runtime', 'tools', { text: '大'.repeat(65000) })
    const tools = await journal.replaySince('runtime', 'tools', 0)
    expect(tools.truncated).toBe(true)
    expect(tools.events.at(-1)?.seq).toBe(64)
    expect(Buffer.byteLength(JSON.stringify(tools.events))).toBeLessThanOrEqual(8 * 1024 * 1024)
    await journal.flush()
  })

  it('assigns monotonic seq per (runtimeId, sessionId) and replays strictly after sinceSeq', async () => {
    const journal = new AcpSessionJournal({
      storage: new MemorySessionJournalStorage(),
      maxMemoryEvents: 10,
    })

    const e1 = journal.append('codex-native', 's1', { sessionUpdate: 'agent_message_chunk', content: [{ type: 'text', text: 'A' }] })
    const e2 = journal.append('codex-native', 's1', { sessionUpdate: 'agent_message_chunk', content: [{ type: 'text', text: 'B' }] })
    const other = journal.append('antigravity-cli', 's1', { sessionUpdate: 'agent_message_chunk', content: [{ type: 'text', text: 'X' }] })

    expect(e1?.seq).toBe(1)
    expect(e2?.seq).toBe(2)
    expect(other?.seq).toBe(1)

    journal.setRunState('codex-native', 's1', 'running')
    const replayAll = await journal.replaySince('codex-native', 's1', 0)
    expect(replayAll.events.map((e) => e.seq)).toEqual([1, 2])
    expect(replayAll.lastSeq).toBe(2)
    expect(replayAll.runState).toBe('running')
    expect(replayAll.truncated).toBe(false)

    const replayDelta = await journal.replaySince('codex-native', 's1', 1)
    expect(replayDelta.events.map((e) => e.seq)).toEqual([2])
    expect(replayDelta.truncated).toBe(false)
  })

  it('persists JSONL to disk, tolerates corrupt trailing lines, hydrates across instances, and auto-compacts', async () => {
    const dir = makeTempDir()
    const storage1 = new FileSessionJournalStorage(() => dir)
    const journal1 = new AcpSessionJournal({
      storage: storage1,
      maxMemoryEvents: 20,
      maxDiskLinesBeforeCompact: 25,
      compactKeepEvents: 20,
    })

    for (let i = 1; i <= 30; i++) {
      journal1.append('codex-native', 'sess-disk', {
        sessionUpdate: 'agent_message_chunk',
        content: [{ type: 'text', text: `chunk-${i}` }],
      })
    }
    await journal1.flush()

    // Compact triggers at 25 -> 20 lines, then +5 more appends (26..30) = 25 -> compacts again to 20 lines
    const files = readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
    expect(files).toHaveLength(1)
    const filePath = join(dir, files[0]!)
    const linesBefore = readFileSync(filePath, 'utf8').trim().split('\n')
    expect(linesBefore.length).toBeLessThanOrEqual(25)

    // Inject a partial corrupt trailing line simulating an unclean crash
    appendFileSync(filePath, '{"seq":999,"broken":\n', 'utf8')

    // Re-open fresh journal instance on the same directory
    const journal2 = new AcpSessionJournal({
      storage: new FileSessionJournalStorage(() => dir),
      maxMemoryEvents: 20,
    })
    const replayed = await journal2.replaySince('codex-native', 'sess-disk', 0)
    expect(replayed.lastSeq).toBe(30)
    expect(replayed.events).toHaveLength(20)
    expect(replayed.events[0]?.seq).toBe(11)
    expect(replayed.events[replayed.events.length - 1]?.seq).toBe(30)
    expect(replayed.truncated).toBe(true)

    // Next append continues monotonically at seq 31
    const next = journal2.append('codex-native', 'sess-disk', {
      sessionUpdate: 'agent_message_chunk',
      content: [{ type: 'text', text: 'chunk-31' }],
    })
    expect(next?.seq).toBe(31)

    // clearSession removes disk & memory state
    await journal2.clearSession('codex-native', 'sess-disk')
    const afterClear = await journal2.replaySince('codex-native', 'sess-disk', 0)
    expect(afterClear.events).toEqual([])
    expect(afterClear.lastSeq).toBe(0)
  })
})
