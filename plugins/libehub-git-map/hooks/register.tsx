// リベハブ Git の歴史マップ
// 会話の横のペインに、Git のコミットを線でつないだ地図として表示する。
// 見るだけ：このペインから Git を書き換えることはしない。

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { BranchSync, Change, Commit, Operation, OtherWorktree, Snapshot } from '../types'
import {
  COLORS,
  LOG_FORMAT,
  changeLabel,
  githubUrl,
  graphChunks,
  parseLog,
  parseStatus,
  placeOf,
  relativeTime,
} from './graph'
import { branchLine, busyBranches, otherBranches, signalOf } from './signal'

const PLUGIN = 'libehub-git-map'
const PANE = 'libehub-git-map'
const TITLE = 'Git の歴史マップ'
const MAX_COMMITS = 120
// 未プッシュを 1 本ずつ数えるブランチの上限（多すぎると読み込みが重くなる）
const MAX_BRANCHES = 50
// 未コミットの変更を数える、ほかの作業場所（worktree）の上限
const MAX_WORKTREES = 10
// 行の右に置くリンク（「a541af1 ↗」のようなコミット ID）のぶんの幅（px）
const LINK_WIDTH = 80

const snapshot = atom({ plugin: 'libehub-git-map', key: 'snapshot' } as const, { status: 'loading' } as Snapshot, { shape: 'snapshot-5' })

// 読み込みが重ならないようにする（読み込み中に頼まれたら、終わってからもう一度だけ読む）
let running: Promise<void> | null = null
let again = false
// git を実行するフォルダ（読み込みのたびに、会話のプロジェクトのフォルダを読み直す）
let here: string | undefined

// ---------------------------------------------------------------------------
// git の実行（読み取りだけ）
// ---------------------------------------------------------------------------

async function git($: EngineInterface, args: string[]) {
  try {
    // 日本語のファイル名をそのまま表示するため quotepath を切る
    return await $.process.run(['git', '-c', 'core.quotepath=false', '-c', 'color.ui=false', ...args], {
      cwd: here,
      env: { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    })
  } catch (err) {
    return { exitCode: 127, stdout: '', stderr: String(err), isStdoutTruncated: false }
  }
}

const lines = (s: string) => s.split('\n').map(l => l.trim()).filter(Boolean)

function refresh($: EngineInterface): Promise<void> {
  if (running) {
    again = true
    return running
  }
  running = load($)
    .catch(() => {})
    .finally(() => {
      running = null
      if (again) {
        again = false
        void refresh($)
      }
    })
  return running
}

async function load($: EngineInterface) {
  // 会話の中で Claude がコマンドで別のフォルダ（worktree など）へ移っても、
  // プロジェクトのフォルダの Git を見る。いまいるフォルダで見ると、Zed などで
  // ブランチを切り替えても地図が変わらなくなる
  here = await $.session.root().catch(() => undefined)
  const inside = await git($, ['rev-parse', '--is-inside-work-tree'])
  if (inside.exitCode !== 0 || inside.stdout.trim() !== 'true') {
    const noGit = inside.exitCode === 127
    await update($, snapshot, (): Snapshot => ({
      status: 'not-repo',
      message: noGit ? 'このパソコンで Git が見つかりませんでした。' : 'このフォルダはまだ Git リポジトリではありません（Git で管理されていません）。',
    }))
    return
  }

  const [branchOut, statusOut, remoteOut] = await Promise.all([
    git($, ['branch', '--show-current']),
    git($, ['status', '--porcelain']),
    git($, ['remote']),
  ])
  const branch = branchOut.stdout.trim() || null
  const changes = parseStatus(statusOut.stdout)
  const remotes = lines(remoteOut.stdout)

  const log = await git($, ['log', '--exclude=refs/stash', '--all', '--date-order', '-n', String(MAX_COMMITS), `--format=${LOG_FORMAT}`])
  if (log.exitCode !== 0 || !log.stdout.trim()) {
    await update($, snapshot, (): Snapshot => ({ status: 'empty', branch, changes }))
    return
  }

  let upstream: string | null = null
  let ahead = 0
  let behind = 0
  const up = await git($, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
  if (up.exitCode === 0 && up.stdout.trim()) {
    upstream = up.stdout.trim()
    const count = await git($, ['rev-list', '--left-right', '--count', 'HEAD...@{u}'])
    const [a = '0', b = '0'] = count.stdout.trim().split(/\s+/)
    ahead = Number(a) || 0
    behind = Number(b) || 0
  }

  const commits = parseLog(log.stdout, remotes)
  // 出力が長すぎて途中で切れたときは、読みかけの最後の 1 件を捨てる
  if (log.isStdoutTruncated) commits.pop()
  // GitHub とつながっていれば、コミットのページを開けるようにする
  let webUrl: string | null = null
  let unpushed: string[] = []
  for (const name of [...remotes].sort((a, b) => Number(b === 'origin') - Number(a === 'origin'))) {
    const url = await git($, ['remote', 'get-url', name])
    webUrl = url.exitCode === 0 ? githubUrl(url.stdout) : null
    if (!webUrl) continue
    const local = await git($, ['rev-list', '--exclude=refs/stash', '--all', '--not', `--remotes=${name}`])
    // 調べられなかったときは、開けないページへのリンクを出さないようにする
    if (local.exitCode === 0) unpushed = lines(local.stdout)
    else webUrl = null
    break
  }

  // 色分けのため、手元だけ・リモートだけにあるコミットを調べる。
  // リモートがなければ比べる相手がないので、色は分けない。
  // 保存するのは、地図に出すコミットの分だけにする
  const shown = new Set(commits.map(c => c.hash))
  const only = async (args: string[]) => {
    if (remotes.length === 0) return []
    const out = await git($, ['rev-list', ...args])
    return out.exitCode === 0 ? lines(out.stdout).filter(h => shown.has(h)) : []
  }
  const [localOnly, remoteOnly] = await Promise.all([
    only(['--exclude=refs/stash', '--all', '--not', '--remotes']),
    only(['--remotes', '--not', '--branches', 'HEAD']),
  ])

  const [{ unpushedTotal, branches, upstreamGone }, operation, worktrees, defaultBranch, stashes, fetchedAt, orphans] = await Promise.all([
    branchSync($, remotes, branch),
    operationOf($),
    worktreesOf($),
    defaultBranchOf($, remotes),
    stashCount($),
    fetchedAtOf($, remotes),
    branch ? Promise.resolve(0) : orphanCount($),
  ])

  await update($, snapshot, (): Snapshot => ({
    status: 'ok',
    webUrl,
    unpushed,
    localOnly,
    remoteOnly,
    unpushedTotal,
    branches,
    branch,
    commits,
    changes,
    upstream,
    ahead,
    behind,
    remotes,
    operation,
    upstreamGone,
    orphans,
    linkedWorktree: worktrees.linked,
    otherWorktrees: worktrees.others,
    defaultBranch,
    stashes,
    fetchedAt,
    loadedAt: Date.now(),
  }))
}

/**
 * すべてのブランチについて、リモートのどこにもないコミットを数える。
 * いまいるブランチだけを見ていると、ほかのブランチのプッシュ忘れに気づけないため。
 */
async function branchSync(
  $: EngineInterface,
  remotes: string[],
  current: string | null,
): Promise<{ unpushedTotal: number; branches: BranchSync[]; upstreamGone: string | null }> {
  // リモートがなければ、プッシュのしようがないので数えない
  if (remotes.length === 0) return { unpushedTotal: 0, branches: [], upstreamGone: null }
  const [heads, remoteRefs, total] = await Promise.all([
    git($, ['for-each-ref', '--format=%(refname:short)%09%(upstream:short)%09%(upstream:track)', 'refs/heads']),
    git($, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes']),
    git($, ['rev-list', '--count', '--branches', '--not', '--remotes']),
  ])
  if (heads.exitCode !== 0 || total.exitCode !== 0) return { unpushedTotal: 0, branches: [], upstreamGone: null }
  const onRemote = new Set(lines(remoteRefs.stdout))
  const all = lines(heads.stdout)
    .map(l => {
      const [name = '', upstream = '', track = ''] = l.split('\t')
      return { name, upstream: upstream || null, gone: track.includes('gone') }
    })
    .filter(b => b.name)
  // リモートで消されたブランチを追いかけている（プルリクエストのマージ後によくある）
  const here = all.find(b => b.name === current)
  const upstreamGone = here?.gone ? here.upstream : null
  // いまいるブランチは、数が多くても必ず数える
  const list = [...all.filter(b => b.name === current), ...all.filter(b => b.name !== current)].slice(0, MAX_BRANCHES)
  const counted = await Promise.all(
    list.map(async ({ gone: _gone, ...b }): Promise<BranchSync> => {
      const out = await git($, ['rev-list', '--count', `refs/heads/${b.name}`, '--not', '--remotes'])
      return {
        ...b,
        unpushed: out.exitCode === 0 ? Number(out.stdout.trim()) || 0 : 0,
        onRemote: remotes.some(r => onRemote.has(`${r}/${b.name}`)),
      }
    }),
  )
  return { unpushedTotal: Number(total.stdout.trim()) || 0, branches: counted.filter(b => b.unpushed > 0), upstreamGone }
}

/** git が置くファイルの場所（worktree でも正しい場所）。調べられなければ空 */
async function gitPaths($: EngineInterface, names: string[]): Promise<string[]> {
  const out = await git($, ['rev-parse', '--path-format=absolute', ...names.flatMap(n => ['--git-path', n])])
  return out.exitCode === 0 ? lines(out.stdout) : []
}

const exists = ($: EngineInterface, path: string) =>
  $.fs.stat(path).then(
    () => true,
    () => false,
  )

/** マージ・リベースなどが途中で止まっていないか */
async function operationOf($: EngineInterface): Promise<Operation | null> {
  for (const p of await gitPaths($, ['rebase-merge', 'rebase-apply'])) if (await exists($, p)) return 'rebase'
  const verify = async (ref: string) => (await git($, ['rev-parse', '-q', '--verify', ref])).exitCode === 0
  if (await verify('MERGE_HEAD')) return 'merge'
  if (await verify('CHERRY_PICK_HEAD')) return 'cherry-pick'
  if (await verify('REVERT_HEAD')) return 'revert'
  return null
}

/** いまの作業場所が作業用のコピー（worktree）か、ほかにどんな作業場所があるか */
async function worktreesOf($: EngineInterface): Promise<{ linked: boolean; others: OtherWorktree[] }> {
  const [dirs, list] = await Promise.all([
    git($, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel']),
    git($, ['worktree', 'list', '--porcelain']),
  ])
  const [gitDir, commonDir, top] = dirs.exitCode === 0 ? lines(dirs.stdout) : []
  const linked = !!gitDir && !!commonDir && gitDir !== commonDir
  if (list.exitCode !== 0) return { linked, others: [] }
  const found: Omit<OtherWorktree, 'changes'>[] = []
  for (const block of list.stdout.split(/\n\s*\n/)) {
    const rows = lines(block)
    const path = rows.find(r => r.startsWith('worktree '))?.slice('worktree '.length)
    // フォルダが消えて片付け待ちのもの、いまの作業場所は除く
    if (!path || path === top || rows.some(r => r.startsWith('prunable'))) continue
    const ref = rows.find(r => r.startsWith('branch '))?.slice('branch '.length)
    found.push({ path, branch: ref ? ref.replace(/^refs\/heads\//, '') : null })
  }
  // それぞれの作業場所の未コミットの変更を数える（前の会話のコミット忘れに気づけるように）
  const others = await Promise.all(
    found.map(async (w, i): Promise<OtherWorktree> => {
      if (i >= MAX_WORKTREES) return { ...w, changes: null }
      const out = await git($, ['-C', w.path, 'status', '--porcelain'])
      return { ...w, changes: out.exitCode === 0 ? lines(out.stdout).length : null }
    }),
  )
  return { linked, others }
}

/** リモートの既定のブランチ（例：main） */
async function defaultBranchOf($: EngineInterface, remotes: string[]): Promise<string | null> {
  const remote = remotes.includes('origin') ? 'origin' : remotes[0]
  if (!remote) return null
  const out = await git($, ['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`])
  const name = out.exitCode === 0 ? out.stdout.trim() : ''
  return name.startsWith(`${remote}/`) ? name.slice(remote.length + 1) : null
}

async function stashCount($: EngineInterface): Promise<number> {
  const out = await git($, ['rev-list', '--walk-reflogs', '--count', 'refs/stash'])
  return out.exitCode === 0 ? Number(out.stdout.trim()) || 0 : 0
}

/** ブランチの外にいるとき、どのブランチ・タグにも入っていないコミットの数（切り替えると見失う） */
async function orphanCount($: EngineInterface): Promise<number> {
  const out = await git($, ['rev-list', '--count', 'HEAD', '--not', '--branches', '--remotes', '--tags'])
  return out.exitCode === 0 ? Number(out.stdout.trim()) || 0 : 0
}

/**
 * 最後にリモートを確認（フェッチ）した時刻。
 * FETCH_HEAD は作業場所（worktree）ごとにできるので、元のフォルダのものと新しいほうを使う
 */
async function fetchedAtOf($: EngineInterface, remotes: string[]): Promise<number | null> {
  if (remotes.length === 0) return null
  const dirs = await git($, ['rev-parse', '--path-format=absolute', '--git-path', 'FETCH_HEAD', '--git-common-dir'])
  if (dirs.exitCode !== 0) return null
  const [own, common] = lines(dirs.stdout)
  const paths = [own, common && `${common}/FETCH_HEAD`].filter((p): p is string => !!p)
  const times = await Promise.all(paths.map(p => $.fs.stat(p).then(s => s.mtimeMs, () => 0)))
  const latest = Math.max(0, ...times)
  return latest > 0 ? latest : null
}

async function openPane($: EngineInterface) {
  const opened = await $.ui.open({ id: PANE, title: TITLE, focus: true, closeOnEscape: true })
  refresh($).catch(() => {})
  return opened
}

// ---------------------------------------------------------------------------
// 表示用の言い回し
// ---------------------------------------------------------------------------

function syncText(s: Extract<Snapshot, { status: 'ok' }>): string {
  if (s.remotes.length === 0) return 'リモートリポジトリ（GitHub など）とつながっていません（このパソコンの中だけのコミットです）'
  if (s.upstreamGone) return `追いかけていたリモートのブランチ（${s.upstreamGone}）は、リモートで削除されています`
  if (!s.branch) return 'ブランチの外にいるため、リモートとは比べていません'
  if (!s.upstream) return 'このブランチは、まだリモート（GitHub など）にアップロード（プッシュ）されていません'
  if (s.ahead === 0 && s.behind === 0) return `リモート（${s.upstream}）と同じ状態です`
  if (s.ahead > 0 && s.behind > 0) {
    return `手元とリモート（${s.upstream}）で、別々のコミットが進んでいます（手元だけに ${s.ahead} 件、リモートだけに ${s.behind} 件）`
  }
  const parts: string[] = []
  if (s.ahead > 0) parts.push(`まだアップロード（プッシュ）していないコミットが ${s.ahead} 件`)
  if (s.behind > 0) parts.push(`まだ取り込んで（プルして）いないリモートのコミットが ${s.behind} 件`)
  return parts.join('、') + 'あります'
}

// ---------------------------------------------------------------------------
// フック
// ---------------------------------------------------------------------------

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'git-map', description: 'Git の歴史を線の地図で表示します（見るだけ）' })
    // プロンプト上部の帯に状態を出すため、最初に一度読んでおく
    void refresh($)
    return next(e)
  })

  on('command.run', { command: 'git-map' }, async $ => {
    const opened = await openPane($)
    if (opened.isPlaced) return { text: `${TITLE}を開きました。` }
    // 画面（アプリの表示部分）がまだつながっていないだけなら、つながった時点で表示する
    if (opened.reason.startsWith('no-surface')) {
      return { text: `${TITLE}は、画面の準備ができしだい表示します。少し待っても出ないときは、もう一度 /git-map を実行してください。` }
    }
    return { text: `${TITLE}を表示できませんでした（${opened.reason}）` }
  })

  // 画面（デスクトップアプリ・スマホなど）が後からつながったら、待っている地図を表示し直す
  on('session.attach', async ($, e, next) => {
    const attached = await next(e)
    refresh($).catch(() => {})
    const waiting = (await $.ui.panes()).some(p => p.id === PANE && !p.isPlaced)
    if (waiting) await openPane($).catch(() => {})
    return attached
  })

  // Claude が git やファイルを触ったら、地図を自動で最新にする
  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    const touches =
      (e.tool === 'Bash' && /\bgit\b/.test(String((e as { command?: unknown }).command ?? ''))) ||
      e.tool === 'Edit' ||
      e.tool === 'Write' ||
      e.tool === 'NotebookEdit'
    if (touches) refresh($).catch(() => {})
    return ran
  })

  // プロンプトの上の帯：いまの状態をひとこと＋地図を開くボタン
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const snap = await read($, snapshot)
    // Git で管理していないフォルダでは何も出さない（アンケートが出ているときも譲る）
    if (e.props.hasSurvey || snap.status === 'loading' || snap.status === 'not-repo') return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const signal = signalOf(snap)
    const where = snap.branch ? `ブランチ「${snap.branch}」` : 'detached HEAD（ブランチの外）'
    // 帯は長いと右端が切れるので、いちばん役に立つ頼み方の例を、見出しのすぐ後ろに置く
    const ask = signal?.ask ? [`頼み方の例：「${signal.ask}」`] : []
    const rest = [...ask, where, ...(signal?.notes ?? [])].join(' ・ ')
    return (
      <Box gap={1} alignItems="center" justifyContent="space-between">
        <Text wrap="truncate-end">
          {signal && (
            <Text key="signal" color={signal.color} weight="semibold">
              {signal.icon} {signal.headline}
            </Text>
          )}
          <Text key="rest" dimColor>
            {signal ? ' ・ ' : ''}
            {rest}
          </Text>
        </Text>
        <Button key="open-map" hotkey="g" onPress={() => void openPane($)}>
          Git の歴史マップを開く
        </Button>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const el = $.ui.resolve(e)
    const { Box, Text, Button, Link } = el
    const Svg = e.surface !== 'terminal' && 'Svg' in el ? el.Svg : undefined
    const snap = await read($, snapshot)
    const columns = e.props.bodyColumns || e.viewport?.columns || 80

    const header = (
      <Box key="header" justifyContent="space-between" alignItems="center">
        <Text size="heading" weight="semibold">
          🗺 {TITLE}
        </Text>
        <Box gap={1} alignItems="center">
          {snap.status === 'ok' && snap.webUrl && <Link key="repo" href={snap.webUrl} label="GitHub で開く ↗" />}
          <Button key="refresh" hotkey="r" onPress={() => void refresh($)}>
            🔄 最新にする
          </Button>
        </Box>
      </Box>
    )

    // --- 読み込み中・Git でないフォルダ ---
    if (snap.status === 'loading') {
      return (
        <Box flexDirection="column" gap={1}>
          {header}
          <Text dimColor>読み込んでいます…</Text>
        </Box>
      )
    }
    if (snap.status === 'not-repo') {
      return (
        <Box flexDirection="column" gap={1}>
          {header}
          <Text>{snap.message}</Text>
          <Text dimColor>
            Git は、ファイルの変更を「コミット（変更の記録）」として残しておく仕組みです。いつ・誰が・何を変えたかを後から見返したり、前の状態に戻したりできます。Git を使い始めるときは、Claude に「このフォルダで git init して」と頼んでください。
          </Text>
        </Box>
      )
    }

    const changes: Change[] = snap.changes
    const changeSummary =
      changes.length === 0
        ? '✅ 変更はすべてコミット済みです'
        : `✏️ 未コミットの変更が ${changes.length} 件あります：${changes
            .slice(0, 3)
            .map(c => `${c.path.split('/').pop()}（${changeLabel(c.status)}）`)
            .join('、')}${changes.length > 3 ? ' など' : ''}`

    const signal = signalOf(snap)
    const others = snap.status === 'ok' ? otherBranches(snap) : []
    const busy = snap.status === 'ok' ? busyBranches(snap) : new Set<string>()
    const statusCard = (
      <Box key="status" flexDirection="column" borderStyle="round" paddingX={1} paddingY={0.5} gap={0.5}>
        {signal && (
          <Text key="signal" color={signal.color} weight="semibold">
            {signal.icon} {signal.headline}
          </Text>
        )}
        {signal?.ask && (
          <Text key="ask">
            💬 Claude への頼み方の例：<Text weight="semibold">「{signal.ask}」</Text>
          </Text>
        )}
        <Text>
          📍 いま作業している場所：
          <Text weight="semibold">{snap.branch ? `ブランチ「${snap.branch}」` : '特定のコミット（detached HEAD）'}</Text>
        </Text>
        {snap.status === 'ok' && snap.linkedWorktree && (
          <Text key="worktree">🗂 作業用のコピー（worktree）で作業しています。元のフォルダとは別の場所です</Text>
        )}
        <Text>{changeSummary}</Text>
        {snap.status === 'ok' && <Text>☁ {syncText(snap)}</Text>}
        {others.length > 0 && (
          <Box key="others" flexDirection="column">
            <Text>📤 ほかのブランチにも、まだアップロード（プッシュ）していないコミットがあります：</Text>
            {others.map(b => (
              <Text key={`branch:${b.name}`} wrap="truncate-end">
                {'　・'}
                {branchLine(b, busy.has(b.name))}
              </Text>
            ))}
          </Box>
        )}
        {snap.status === 'ok' && snap.otherWorktrees.length > 0 && (
          <Box key="worktrees" flexDirection="column">
            <Text>🗂 ほかの作業場所（worktree）が {snap.otherWorktrees.length} 個あります：</Text>
            {snap.otherWorktrees.map(w => (
              <Text key={`wt:${w.path}`} wrap="truncate-end" dimColor>
                {'　・'}
                {w.branch ? `ブランチ「${w.branch}」` : 'ブランチの外'}
                {w.changes ? `：未コミットの変更 ${w.changes} 件` : ''}（{w.path}）
              </Text>
            ))}
          </Box>
        )}
        {snap.status === 'ok' && snap.stashes > 0 && (
          <Text key="stash" dimColor>
            📦 一時保存（stash）した変更が {snap.stashes} 件あります（必要なら Claude に「一時保存している変更の中身を見せて」と頼めます）
          </Text>
        )}
      </Box>
    )

    if (snap.status === 'empty') {
      return (
        <Box flexDirection="column" gap={1}>
          {header}
          {statusCard}
          <Text dimColor>まだコミットが 1 件もありません。最初のコミットを作ると、ここに地図が表示されます。</Text>
        </Box>
      )
    }

    const commits: Commit[] = snap.commits
    const localOnly = new Set(snap.localOnly)
    const remoteOnly = new Set(snap.remoteOnly)
    // 色の意味（地図の上に出す）。リモートがなければ色分けしないので「いまここ」だけ
    const legend = (
      <Box key="legend" gap={2} flexWrap="wrap">
        {snap.remotes.length > 0 && <Text color={COLORS.local}>● 手元だけ（未プッシュ・点線）</Text>}
        {snap.remotes.length > 0 && <Text color={COLORS.remote}>● リモートだけ（手元にない）</Text>}
        {snap.remotes.length > 0 && <Text color={COLORS.both}>● 両方にある</Text>}
        <Text color={COLORS.here}>● いまここ</Text>
      </Box>
    )

    // --- 地図（線の描画） ---
    let graph
    if (Svg) {
      const webUrl = snap.webUrl
      const unpushed = new Set(snap.unpushed)
      // GitHub のリンクを置くときは、その列のぶん図を細くする
      const width = Math.max(360, Math.min(1400, columns * 8 - 24 - (webUrl ? LINK_WIDTH : 0)))
      // リンクを置くときは 1 行ずつの画像にして、横にリンクを並べる
      // リンクを出すコミットは、図の中の ID を省く（同じ ID が 2 回並ばないように）
      const linked = new Set(webUrl ? commits.filter(c => !unpushed.has(c.hash)).map(c => c.hash) : [])
      const chunks = graphChunks({ commits, changes: changes.length, width, linked, localOnly, remoteOnly }, webUrl ? 1 : undefined)
      // 未コミットの変更の行には、対応するコミットがない
      const top = changes.length > 0 ? 1 : 0
      // 大きさを指定しないと、コミットが多いときに全体が小さく縮んで読めなくなる。
      // 原寸の画像をすき間なく縦に並べ、ペインをスクロールして読めるようにする
      graph = (
        <Box key="graph" flexDirection="column">
          {chunks.map((k, i) => {
            const c = webUrl ? commits[i - top] : undefined
            const image = (
              <Svg
                key={`graph:${i}`}
                source={k.svg}
                width={k.width}
                height={k.height}
                alt={i === 0 ? `Git のコミット ${commits.length} 件を線でつないだ図。最新は「${commits[0]?.subject ?? ''}」` : (c?.subject ?? `図の続き（${i + 1}）`)}
                isInteractive
              />
            )
            if (!webUrl) return image
            return (
              <Box key={`row:${i}`} gap={1} alignItems="center">
                {image}
                {c && !unpushed.has(c.hash) && <Link href={`${webUrl}/commit/${c.hash}`} label={`${c.hash.slice(0, 7)} ↗`} />}
              </Box>
            )
          })}
          {commits.length >= MAX_COMMITS && <Text dimColor size="caption">新しい順に {MAX_COMMITS} 件を表示しています</Text>}
        </Box>
      )
    } else {
      // ターミナルなど、線を描けない画面では文字だけで一覧にする
      graph = (
        <Box key="graph" flexDirection="column">
          <Text dimColor>（線の図は Claude Desktop アプリで表示されます。ここでは一覧だけを表示します）</Text>
          {commits.slice(0, Math.max(5, (e.viewport?.rows ?? 30) - 14)).map(c => (
            <Text key={c.hash} wrap="truncate-end">
              <Text color={COLORS[placeOf(c.hash, localOnly, remoteOnly)]}>● </Text>
              {c.refs.map(r =>
                r.kind === 'branch' ? `[${r.isHead ? '📍' : ''}${r.name}] ` : r.kind === 'tag' ? `[🏷${r.name}] ` : r.kind === 'detached' ? '[📍いまここ] ' : '',
              )}
              {c.subject}
              <Text dimColor>
                {'  '}
                {c.author}・{relativeTime(c.time)}
              </Text>
            </Text>
          ))}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1}>
        {header}
        {statusCard}
        {legend}
        {graph}
      </Box>
    )
  })
}
