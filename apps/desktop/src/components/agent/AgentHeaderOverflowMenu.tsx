import { Archive, BookOpen, Code2, Columns2, Ellipsis, ExternalLink, GitBranch, LogOut, Minimize2, Plus, Plug, RotateCcw, Trash2, Unplug } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  DEFAULT_MONTREE_GENERATIVE_UI_ENABLED,
  DEFAULT_MONTREE_MCP_CODE_MODE,
  normalizeMontreeMcpCodeMode,
  type MontreeMcpCodeMode,
} from '../../../contracts/acp'

/**
 * Agent 聊天头部 ⋯ 溢出菜单：新对话 / 清空 / 模式切换。
 * 头部常驻只剩连接区（运行时下拉 + 状态 + 连接/断开）与关闭，
 * 其余动作收进此处——窄面板不再挤成一排。
 */
export interface AgentHeaderOverflowMenuProps {
  /** 悬浮小窗模式（决定展示最小化/停靠还是悬浮化） */
  floating: boolean
  /** 对话进行中：新建/清空致灰 */
  actionDisabled?: boolean
  /** Montree Code Mode 工具编排（off / read-only / full） */
  mcpCodeMode?: MontreeMcpCodeMode
  onChangeMcpCodeMode?: (mode: MontreeMcpCodeMode) => void
  /** 是否开启通用生成式 UI（默认开启；关闭时仍保留阅读预设与图解） */
  generativeUiEnabled?: boolean
  onChangeGenerativeUiEnabled?: (enabled: boolean) => void
  antigravityTrustMontreeMcp?: boolean
  onChangeAntigravityMcpTrust?: (enabled: boolean) => void
  /** 客户端全自动审批模式：对任意运行时的所有工具与终端请求直接自动同意 */
  autoApproveAllTools?: boolean
  onChangeAutoApproveAllTools?: (enabled: boolean) => void
  onNewThread: () => void
  onClearMessages: () => void
  onMinimizeToCapsule?: () => void
  onDockPanel?: () => void
  onFloatPanel?: () => void
  onInspectMcp?: () => void
  onInspectSkills?: () => void
  /** Agent 是否声明 logout 能力（已连接且声明时展示退出登录入口） */
  logoutSupported?: boolean
  onLogout?: () => void
  compactionSupported?: boolean
  compactionInstructionsSupported?: boolean
  onCompact?: () => void
  onCompactWithInstructions?: () => void
  forkSupported?: boolean
  onFork?: () => void
  rewindSupported?: boolean
  onRewind?: () => void
  /** 当前存活（已连接/连接中/待认证）的后台运行时数量，> 1 时展示「断开全部」入口 */
  connectedRuntimeCount?: number
  onDisconnectAll?: () => void
}

export function AgentHeaderOverflowMenu({
  floating,
  actionDisabled = false,
  mcpCodeMode = DEFAULT_MONTREE_MCP_CODE_MODE,
  onChangeMcpCodeMode,
  generativeUiEnabled = DEFAULT_MONTREE_GENERATIVE_UI_ENABLED,
  onChangeGenerativeUiEnabled,
  antigravityTrustMontreeMcp = false,
  onChangeAntigravityMcpTrust,
  autoApproveAllTools = false,
  onChangeAutoApproveAllTools,
  onNewThread,
  onClearMessages,
  onMinimizeToCapsule,
  onDockPanel,
  onFloatPanel,
  onInspectMcp,
  onInspectSkills,
  logoutSupported = false,
  onLogout,
  compactionSupported = false,
  compactionInstructionsSupported = false,
  onCompact,
  onCompactWithInstructions,
  forkSupported = false,
  onFork,
  rewindSupported = false,
  onRewind,
  connectedRuntimeCount = 0,
  onDisconnectAll,
}: AgentHeaderOverflowMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 rounded-lg"
          title="更多面板操作"
          aria-label="更多面板操作"
        >
          <Ellipsis className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem disabled={actionDisabled} onClick={onNewThread}>
          <Plus className="size-4" />
          新对话
        </DropdownMenuItem>
        <DropdownMenuItem disabled={actionDisabled} onClick={onClearMessages}>
          <Trash2 className="size-4" />
          清空当前对话
        </DropdownMenuItem>
        {compactionSupported && onCompact ? (
          <DropdownMenuItem disabled={actionDisabled} onClick={onCompact}>
            <Archive className="size-4" />
            压缩上下文
          </DropdownMenuItem>
        ) : null}
        {compactionSupported && compactionInstructionsSupported && onCompactWithInstructions ? (
          <DropdownMenuItem disabled={actionDisabled} onSelect={onCompactWithInstructions}>
            <Archive className="size-4" />
            按指令压缩上下文…
          </DropdownMenuItem>
        ) : null}
        {forkSupported && onFork ? (
          <DropdownMenuItem disabled={actionDisabled} onClick={onFork}>
            <GitBranch className="size-4" />
            分支当前对话
          </DropdownMenuItem>
        ) : null}
        {rewindSupported && onRewind ? (
          <DropdownMenuItem disabled={actionDisabled} onClick={onRewind}>
            <RotateCcw className="size-4" />
            回退上一轮
          </DropdownMenuItem>
        ) : null}
        {onInspectMcp ? <DropdownMenuItem onSelect={onInspectMcp}><Plug className="size-4" />MCP 连接详情</DropdownMenuItem> : null}
        {onInspectSkills ? <DropdownMenuItem onSelect={onInspectSkills}><BookOpen className="size-4" />Skills 技能详情</DropdownMenuItem> : null}
        {onChangeAutoApproveAllTools ? (
          <DropdownMenuCheckboxItem
            checked={autoApproveAllTools}
            onCheckedChange={(checked) => onChangeAutoApproveAllTools(checked === true)}
            title="开启后，客户端将自动同意所有运行时的全部工具调用与终端命令审批请求（即时生效，无需重启；仍保留工作区路径与电子书只读沙箱）。"
          >
            全自动审批（全部工具免确认）
          </DropdownMenuCheckboxItem>
        ) : null}
        {onChangeAntigravityMcpTrust && <DropdownMenuCheckboxItem
          checked={antigravityTrustMontreeMcp}
          onCheckedChange={checked => onChangeAntigravityMcpTrust(checked === true)}
          title="只读内置工具默认免确认；开启 Full mode 后，Montree 编辑、保存、书签等写入工具也免弹窗（即时生效，不影响终端与外部 MCP 审批）。"
        >Full mode</DropdownMenuCheckboxItem>}
        {onChangeMcpCodeMode ? (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Code2 className="size-4" />
              <span className="flex-1 truncate">Code Mode</span>
              <span className="text-[10px] text-muted-foreground">
                {mcpCodeMode === 'read-only' ? '只读' : mcpCodeMode === 'full' ? '读写' : '关闭'}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-52">
              <DropdownMenuRadioGroup
                value={mcpCodeMode}
                onValueChange={(value) => onChangeMcpCodeMode(normalizeMontreeMcpCodeMode(value))}
              >
                <DropdownMenuRadioItem value="read-only">只读编排（默认・推荐阅读）</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="full">读写编排（全工具精简）</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="off">关闭</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : null}
        {onChangeGenerativeUiEnabled ? (
          <DropdownMenuCheckboxItem
            checked={generativeUiEnabled}
            onCheckedChange={(checked) => onChangeGenerativeUiEnabled(checked === true)}
            title="默认开启；Agent 可流式渲染交互式声明 UI 或定制 React/HTML 小应用。关闭后保留章节对比、引文导览、阅读测验与图解预设。"
          >
            生成式 UI
          </DropdownMenuCheckboxItem>
        ) : null}
        {floating ? (
          <>
            {onMinimizeToCapsule ? (
              <DropdownMenuItem onClick={onMinimizeToCapsule}>
                <Minimize2 className="size-4" />
                最小化为极简胶囊
              </DropdownMenuItem>
            ) : null}
            {onDockPanel ? (
              <DropdownMenuItem onClick={onDockPanel}>
                <Columns2 className="size-4" />
                停靠回侧栏
              </DropdownMenuItem>
            ) : null}
          </>
        ) : onFloatPanel ? (
          <DropdownMenuItem onClick={onFloatPanel}>
            <ExternalLink className="size-4" />
            切换为悬浮伴读小窗
          </DropdownMenuItem>
        ) : null}
        {onDisconnectAll && connectedRuntimeCount > 1 ? (
          <DropdownMenuItem onClick={onDisconnectAll}>
            <Unplug className="size-4" />
            断开全部后台 Agent ({connectedRuntimeCount})
          </DropdownMenuItem>
        ) : null}
        {logoutSupported && onLogout ? (
          <DropdownMenuItem disabled={actionDisabled} onClick={onLogout}>
            <LogOut className="size-4" />
            退出 Agent 登录
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
