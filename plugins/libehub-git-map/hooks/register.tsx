// リベハブ Git の歴史マップ
// 会話の横のペインに、Git の記録（コミット）を線でつないだ地図として表示する。
// 見るだけ：このペインから Git を書き換えることはしない。

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { BranchSync, Change, Commit, Snapshot } from '../types'
import {
  LOG_FORMAT,
  changeLabel,
  githubUrl,
  graphChunks,
  laneColor,
  parseLog,
  parseStatus,
  relativeTime,
} from './graph'
import { branchLine, otherBranches, signalOf } from './signal'

const PLUGIN = 'libehub-git-map'
const PANE = 'libehub-git-map'
const TITLE = 'Git の歴史マップ'
const MAX_COMMITS = 120
// 未アップロードを 1 本ずつ数えるブランチの上限（多すぎると読み込みが重くなる）
const MAX_BRANCHES = 50
// 行の右に置く「GitHub ↗」のぶんの幅（px）
const LINK_WIDTH = 80

const snapshot = atom({ plugin: 'libehub-git-map', key: 'snapshot' } as const, { status: 'loading' } as Snapshot, { shape: 'snapshot-3' })
const showGuide = atom({ plugin: 'libehub-git-map', key: 'showGuide' } as const, false)

// 読み込みが重ならないようにする（読み込み中に頼まれたら、終わってからもう一度だけ読む）
let running: Promise<void> | null = null
let again = false

// ---------------------------------------------------------------------------
// git の実行（読み取りだけ）
// ---------------------------------------------------------------------------

async function git($: EngineInterface, args: string[]) {
  try {
    // 日本語のファイル名をそのまま表示するため quotepath を切る
    return await $.process.run(['git', '-c', 'core.quotepath=false', '-c', 'color.ui=false', ...args], {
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
  const inside = await git($, ['rev-parse', '--is-inside-work-tree'])
  if (inside.exitCode !== 0 || inside.stdout.trim() !== 'true') {
    const noGit = inside.exitCode === 127
    await update($, snapshot, (): Snapshot => ({
      status: 'not-repo',
      message: noGit ? 'このパソコンで Git が見つかりませんでした。' : 'このフォルダはまだ Git で管理されていません。',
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
  // GitHub とつながっていれば、記録のページを開けるようにする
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

  const { unpushedTotal, branches } = await branchSync($, remotes)

  await update($, snapshot, (): Snapshot => ({
    status: 'ok',
    webUrl,
    unpushed,
    unpushedTotal,
    branches,
    branch,
    commits,
    changes,
    upstream,
    ahead,
    behind,
    remotes,
    loadedAt: Date.now(),
  }))
}

/**
 * すべてのブランチについて、ネット上のどこにもない記録を数える。
 * いまいるブランチだけを見ていると、ほかのブランチのアップロード忘れに気づけないため。
 */
async function branchSync($: EngineInterface, remotes: string[]): Promise<{ unpushedTotal: number; branches: BranchSync[] }> {
  // ネット上の保管場所がなければ、アップロードのしようがないので数えない
  if (remotes.length === 0) return { unpushedTotal: 0, branches: [] }
  const [heads, remoteRefs, total] = await Promise.all([
    git($, ['for-each-ref', '--format=%(refname:short)%09%(upstream:short)', 'refs/heads']),
    git($, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes']),
    git($, ['rev-list', '--count', '--branches', '--not', '--remotes']),
  ])
  if (heads.exitCode !== 0 || total.exitCode !== 0) return { unpushedTotal: 0, branches: [] }
  const onRemote = new Set(lines(remoteRefs.stdout))
  const list = lines(heads.stdout)
    .slice(0, MAX_BRANCHES)
    .map(l => {
      const [name = '', upstream = ''] = l.split('\t')
      return { name, upstream: upstream || null }
    })
    .filter(b => b.name)
  const counted = await Promise.all(
    list.map(async (b): Promise<BranchSync> => {
      const out = await git($, ['rev-list', '--count', `refs/heads/${b.name}`, '--not', '--remotes'])
      return {
        ...b,
        unpushed: out.exitCode === 0 ? Number(out.stdout.trim()) || 0 : 0,
        onRemote: remotes.some(r => onRemote.has(`${r}/${b.name}`)),
      }
    }),
  )
  return { unpushedTotal: Number(total.stdout.trim()) || 0, branches: counted.filter(b => b.unpushed > 0) }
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
  if (s.remotes.length === 0) return 'GitHub などのネット上の保管場所とはつながっていません（このパソコンの中だけの記録です）'
  if (!s.upstream) return 'このブランチは、まだネット上（GitHub など）にアップロードされていません'
  if (s.ahead === 0 && s.behind === 0) return `ネット上（${s.upstream}）と同じ状態です`
  if (s.ahead > 0 && s.behind > 0) {
    return `手元とネット上（${s.upstream}）で、別々の記録が進んでいます（手元だけに ${s.ahead} 件、ネット上だけに ${s.behind} 件）。Claude に「ネット上の記録を取り込んでから、アップロードして」と頼むと整えてもらえます`
  }
  const parts: string[] = []
  if (s.ahead > 0) parts.push(`まだアップロードしていない記録が ${s.ahead} 件`)
  if (s.behind > 0) parts.push(`ネット上にだけある新しい記録が ${s.behind} 件`)
  return parts.join('、') + 'あります'
}

const GUIDE = `
**信号の見方**

- **🟢 安全** … 変更はすべて記録（コミット）済みで、ネット上（GitHub など）にもアップロード済みです。
- **🟡 要注意** … まだ記録していない変更か、まだアップロードしていない記録があります。**どのブランチにあっても**数えます。作業の区切りで Claude に「記録してアップロードして」と頼みましょう。
- **🔴 対処が必要** … 手元とネット上で、別々の記録が進んでいます。Claude に「ネット上の記録を取り込んでから、アップロードして」と頼んでください。

**この図の見方**

- **● 点** … 1 回ぶんの「記録（コミット）」です。ゲームのセーブポイントのようなものです。上ほど新しく、下ほど古い記録です。
- **線** … 記録のつながりです。色ちがいの線は「ブランチ（作業の流れ）」で、本流から枝分かれして別の作業を進めていることを表します。
- **○ 白抜きの点** … 「合流（マージ）」です。枝分かれした作業を本流にまとめた記録です。
- **● いまここ（オレンジのラベル）** … あなた（と Claude）がいま作業している場所です。
- **色つきのラベル** … ブランチの名前です。**☁** が付いていたら、ネット上（GitHub など）にも同じ位置の記録があります。
- **☁ 枠だけのラベル** … ネット上にだけあるブランチです。
- **◆ 黄色のラベル** … 「タグ」。「v1.0」のように、大事な記録に付けた名札です。
- **点線の丸** … まだ記録していない変更です。ファイルは保存されていますが、セーブポイントはまだ作っていません。

記録にマウスを乗せると、コミットメッセージの全文が表示されます。行の右の **GitHub ↗** を押すと、その記録のページが開きます（アップロード済みの記録だけ）。
このペインは見るだけで、Git を操作することはありません。
`.trim()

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
    const where = snap.branch ? `ブランチ「${snap.branch}」` : 'ブランチの外'
    const rest = [where, ...(signal?.notes ?? [])].join(' ・ ')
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
    const Markdown = 'Markdown' in el ? el.Markdown : undefined
    const snap = await read($, snapshot)
    const guide = await read($, showGuide)
    const columns = e.props.bodyColumns || e.viewport?.columns || 80

    const header = (
      <Box key="header" justifyContent="space-between" alignItems="center">
        <Text size="heading" weight="semibold">
          🗺 {TITLE}
        </Text>
        <Box gap={1}>
          <Button key="guide" hotkey="h" onPress={() => void update($, showGuide, g => !g)}>
            {guide ? '見方を閉じる' : '❓ 見方'}
          </Button>
          <Button key="refresh" hotkey="r" onPress={() => void refresh($)}>
            🔄 最新にする
          </Button>
        </Box>
      </Box>
    )

    const guideBox =
      guide &&
      (Markdown ? (
        <Box key="guide-box" borderStyle="round" padding={1}>
          <Markdown text={GUIDE} />
        </Box>
      ) : (
        <Text key="guide-box">{GUIDE.replace(/\*\*/g, '')}</Text>
      ))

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
          {guideBox}
          <Text>{snap.message}</Text>
          <Text dimColor>
            Git は、ファイルの変更を「記録（コミット）」として残しておく仕組みです。いつ・誰が・何を変えたかを後から見返したり、前の状態に戻したりできます。
          </Text>
        </Box>
      )
    }

    const changes: Change[] = snap.changes
    const changeSummary =
      changes.length === 0
        ? '✅ 変更はすべて記録（コミット）済みです'
        : `✏️ まだ記録していない変更が ${changes.length} 件あります：${changes
            .slice(0, 3)
            .map(c => `${c.path.split('/').pop()}（${changeLabel(c.status)}）`)
            .join('、')}${changes.length > 3 ? ' など' : ''}`

    const signal = signalOf(snap)
    const others = snap.status === 'ok' ? otherBranches(snap) : []
    const statusCard = (
      <Box key="status" flexDirection="column" borderStyle="round" paddingX={1} paddingY={0.5} gap={0.5}>
        {signal && (
          <Text key="signal" color={signal.color} weight="semibold">
            {signal.icon} {signal.headline}
          </Text>
        )}
        <Text>
          📍 いま作業している場所：
          <Text weight="semibold">{snap.branch ? `ブランチ「${snap.branch}」` : '特定の記録（ブランチの外）'}</Text>
        </Text>
        <Text>{changeSummary}</Text>
        {snap.status === 'ok' && <Text>☁ {syncText(snap)}</Text>}
        {others.length > 0 && (
          <Box key="others" flexDirection="column">
            <Text>📤 ほかのブランチにも、まだアップロードしていない記録があります：</Text>
            {others.map(b => (
              <Text key={`branch:${b.name}`} wrap="truncate-end">
                {'　・'}
                {branchLine(b)}
              </Text>
            ))}
          </Box>
        )}
      </Box>
    )

    if (snap.status === 'empty') {
      return (
        <Box flexDirection="column" gap={1}>
          {header}
          {statusCard}
          <Text dimColor>まだ記録（コミット）が 1 件もありません。最初の記録を作ると、ここに地図が表示されます。</Text>
        </Box>
      )
    }

    const commits: Commit[] = snap.commits
    // --- 地図（線の描画） ---
    let graph
    if (Svg) {
      const webUrl = snap.webUrl
      const unpushed = new Set(snap.unpushed)
      // GitHub のリンクを置くときは、その列のぶん図を細くする
      const width = Math.max(360, Math.min(1400, columns * 8 - 24 - (webUrl ? LINK_WIDTH : 0)))
      // リンクを置くときは 1 行ずつの画像にして、横にリンクを並べる
      const chunks = graphChunks({ commits, changes: changes.length, width }, webUrl ? 1 : undefined)
      // まだ記録していない変更の行には、対応する記録がない
      const top = changes.length > 0 ? 1 : 0
      // 大きさを指定しないと、記録が多いときに全体が小さく縮んで読めなくなる。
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
                alt={i === 0 ? `Git の記録 ${commits.length} 件を線でつないだ図。最新は「${commits[0]?.subject ?? ''}」` : (c?.subject ?? `図の続き（${i + 1}）`)}
                isInteractive
              />
            )
            if (!webUrl) return image
            return (
              <Box key={`row:${i}`} gap={1} alignItems="center">
                {image}
                {c && !unpushed.has(c.hash) && <Link href={`${webUrl}/commit/${c.hash}`} label="GitHub ↗" />}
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
              <Text color={laneColor(0)}>● </Text>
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
        {guideBox}
        {statusCard}
        {graph}
      </Box>
    )
  })
}
