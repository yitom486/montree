/** 未换文件时，每隔多少轮重新提醒一次工作区状态 */
export const TURN_CONTEXT_INTERVAL = 5

const TRACKER_STORAGE_KEY = 'montree-acp-turn-context/v1'
const MAX_PERSISTED_TRACKERS = 64

export interface TurnContextTrackerState {
  /** 距离上次附加 turn-context 已经过去的轮数 */
  turnsSinceAttach: number
  /** 上次附加时的 documentKey */
  lastDocumentKey: string | null
  /** 是否已经附加过至少一次 */
  attachedOnce: boolean
  /** T2：上次附加时的位置键（翻页/换章即变，触发重贴） */
  lastLocationKey: string | null
  /** 上次观察到的生成式 UI 开关状态（开关切换或首次为 false 时触发重贴） */
  lastGenerativeUiEnabled?: boolean
}

export interface TurnContextDecision {
  attach: boolean
  documentChanged: boolean
  /** 本轮是否发生了会话内生成式 UI 开关从已有状态的真实切换（首轮为 false） */
  generativeUiToggled: boolean
  next: TurnContextTrackerState
}

export function createTurnContextTrackerState(): TurnContextTrackerState {
  return { turnsSinceAttach: 0, lastDocumentKey: null, attachedOnce: false, lastLocationKey: null }
}

/**
 * 决定本轮是否附加 turn-context。
 *
 * 附加条件（满足其一）：
 * 1. 打开的文档发生变化（含首次打开、关闭文档）；
 * 2. 距离上次附加已达 `interval` 轮；
 * 3. 发送时用户选区仍有效（带 hasSelection；正文走工具，本轮快照冻结）。
 * 4. T2：已附加过，且阅读位置键变化（含 null→有值、有值→null、页/章切换）；
 *    快照仍是位置不是正文，documentChanged 不因此置 true。
 *
 * 附加后计数清零，避免每轮都拼装、把上下文撑满。
 */
export function decideTurnContext(
  state: TurnContextTrackerState,
  currentDocumentKey: string | null,
  interval = TURN_CONTEXT_INTERVAL,
  hasSelection = false,
  locationKey: string | null = null,
  generativeUiEnabled?: boolean,
): TurnContextDecision {
  const documentChanged = state.attachedOnce
    ? currentDocumentKey !== state.lastDocumentKey
    : currentDocumentKey !== null

  const intervalReached = state.attachedOnce && state.turnsSinceAttach + 1 >= interval
  const locationChanged = state.attachedOnce && locationKey !== state.lastLocationKey
  const generativeUiToggled =
    generativeUiEnabled !== undefined &&
    state.lastGenerativeUiEnabled !== undefined &&
    state.lastGenerativeUiEnabled !== generativeUiEnabled
  const generativeUiChanged = generativeUiEnabled !== undefined && (
    state.lastGenerativeUiEnabled !== undefined
      ? state.lastGenerativeUiEnabled !== generativeUiEnabled
      : true
  )
  const attach = documentChanged || intervalReached || hasSelection || locationChanged || generativeUiChanged

  if (!attach) {
    return {
      attach: false,
      documentChanged: false,
      generativeUiToggled: false,
      next: {
        ...state,
        turnsSinceAttach: state.turnsSinceAttach + 1,
        ...(generativeUiEnabled !== undefined
          ? { lastGenerativeUiEnabled: state.lastGenerativeUiEnabled ?? generativeUiEnabled }
          : {}),
      },
    }
  }

  return {
    attach: true,
    documentChanged,
    generativeUiToggled,
    next: {
      turnsSinceAttach: 0,
      lastDocumentKey: currentDocumentKey,
      attachedOnce: true,
      lastLocationKey: locationKey,
      ...(generativeUiEnabled !== undefined
        ? { lastGenerativeUiEnabled: generativeUiEnabled }
        : state.lastGenerativeUiEnabled !== undefined
          ? { lastGenerativeUiEnabled: state.lastGenerativeUiEnabled }
          : {}),
    },
  }
}

function parseTrackerState(value: unknown): TurnContextTrackerState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  if (typeof row.turnsSinceAttach !== 'number' || !Number.isFinite(row.turnsSinceAttach) || row.turnsSinceAttach < 0) {
    return null
  }
  if (typeof row.attachedOnce !== 'boolean') return null
  if (row.lastDocumentKey !== null && typeof row.lastDocumentKey !== 'string') return null
  if (row.lastLocationKey !== null && typeof row.lastLocationKey !== 'string') return null
  if (row.lastGenerativeUiEnabled !== undefined && typeof row.lastGenerativeUiEnabled !== 'boolean') {
    return null
  }
  return {
    turnsSinceAttach: Math.floor(row.turnsSinceAttach),
    lastDocumentKey: row.lastDocumentKey,
    attachedOnce: row.attachedOnce,
    lastLocationKey: row.lastLocationKey,
    ...(row.lastGenerativeUiEnabled !== undefined ? { lastGenerativeUiEnabled: row.lastGenerativeUiEnabled } : {}),
  }
}

/** 按对话线程持久化追踪上次文档/位置/开关状态，避免刷新或重连后误报 documentChanged。 */
let trackerByThread = new Map<string, TurnContextTrackerState>()
let trackerLoaded = false

function readPersistedTrackers(): Map<string, TurnContextTrackerState> {
  const map = new Map<string, TurnContextTrackerState>()
  if (typeof localStorage === 'undefined' || typeof localStorage.getItem !== 'function') {
    return map
  }
  try {
    const raw = localStorage.getItem(TRACKER_STORAGE_KEY)
    if (!raw) return map
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return map
    for (const entry of parsed) {
      if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || !entry[0].trim()) {
        continue
      }
      const state = parseTrackerState(entry[1])
      if (state) map.set(entry[0], state)
    }
  } catch {
    // 忽略损坏或受限的本地存储
  }
  return map
}

function writePersistedTrackers(map: Map<string, TurnContextTrackerState>): void {
  if (typeof localStorage === 'undefined' || typeof localStorage.setItem !== 'function') {
    return
  }
  try {
    localStorage.setItem(TRACKER_STORAGE_KEY, JSON.stringify(Array.from(map.entries())))
  } catch {
    // 存储配额不足或只读环境时退化为仅内存缓存
  }
}

function ensureTrackerLoaded(): Map<string, TurnContextTrackerState> {
  if (!trackerLoaded) {
    trackerByThread = readPersistedTrackers()
    trackerLoaded = true
  }
  return trackerByThread
}

export function takeTurnContextDecision(
  threadId: string,
  currentDocumentKey: string | null,
  interval = TURN_CONTEXT_INTERVAL,
  hasSelection = false,
  locationKey: string | null = null,
  generativeUiEnabled?: boolean,
): TurnContextDecision {
  const map = ensureTrackerLoaded()
  const state = map.get(threadId) ?? createTurnContextTrackerState()
  const decision = decideTurnContext(state, currentDocumentKey, interval, hasSelection, locationKey, generativeUiEnabled)
  if (map.has(threadId)) map.delete(threadId)
  map.set(threadId, decision.next)
  while (map.size > MAX_PERSISTED_TRACKERS) {
    const oldest = map.keys().next().value
    if (!oldest) break
    map.delete(oldest)
  }
  writePersistedTrackers(map)
  return decision
}

export function resetTurnContextTracker(threadId?: string): void {
  const map = ensureTrackerLoaded()
  if (threadId) {
    map.delete(threadId)
  } else {
    map.clear()
  }
  writePersistedTrackers(map)
}

/** 仅用于单测模拟进程重启：清空内存视图并从 localStorage 重新惰性加载。 */
export function reloadTurnContextTrackerForTests(): void {
  trackerByThread = new Map<string, TurnContextTrackerState>()
  trackerLoaded = false
}
