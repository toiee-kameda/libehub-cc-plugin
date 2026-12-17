// リベハブ Git の歴史マップ
// 会話の横のペインに、Git の記録（コミット）を線でつないだ地図として表示する。
// 見るだけ：このペインから Git を書き換えることはしない。
// 何かしたいときは、ボタンで「Claude への依頼文」を入力欄に入れる。

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Change, Commit, Detail, Snapshot } from '../types'
import {
  LOG_FORMAT,
  changeLabel,
  graphChunks,
  fullDate,
  laneColor,
  parseLog,
  parseNameStatus,
  parseStatus,
  relativeTime,
} from './graph'

const PLUGIN = 'libehub-git-map'
const PANE = 'libehub-git-map'
const TITLE = 'Git の歴史マップ'
const MAX_COMMITS = 120
// 選択リストに入れられる上限（これを超えると画面全体が表示されなくなる）
const MAX_OPTIONS = 64

const snapshot = atom({ plugin: 'libehub-git-map', key: 'snapshot' } as const, { status: 'loading' } as Snapshot, { shape: 'snapshot-1' })
const selected = atom({ plugin: 'libehub-git-map', key: 'selected' } as const, '')
const detail = atom({ plugin: 'libehub-git-map', key: 'detail' } as const, null as Detail | null, { shape: 'detail-1' })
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
  await update($, snapshot, (): Snapshot => ({
    status: 'ok',
    branch,
    commits,
    changes,
    upstream,
    ahead,
    behind,
    remotes,
    loadedAt: Date.now(),
  }))
  // 選んでいた記録が消えていたら選択を外す
  const sel = await read($, selected)
  if (sel && !commits.some(c => c.hash === sel)) await select($, '')
}

async function select($: EngineInterface, hash: string) {
  await update($, selected, () => hash)
  if (!hash) {
    await update($, detail, () => null)
    return
  }
  const [body, files] = await Promise.all([
    git($, ['log', '-1', '--format=%B', hash]),
    git($, ['diff-tree', '-r', '--no-commit-id', '--name-status', '--root', '-m', '--first-parent', hash]),
  ])
  // 待っている間に別の記録が選ばれていたら捨てる
  if ((await read($, selected)) !== hash) return
  await update($, detail, () => ({ hash, body: body.stdout.trim(), files: parseNameStatus(files.stdout) }))
}

async function ask($: EngineInterface, text: string) {
  const r = await $.prompt.fill({ text })
  await $.ui.toast(r.isFilled ? '依頼文を入力欄に入れました。内容を確かめてから送信してください。' : '入力欄に入れられませんでした。')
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
  const parts: string[] = []
  if (s.ahead > 0) parts.push(`まだアップロードしていない記録が ${s.ahead} 件`)
  if (s.behind > 0) parts.push(`ネット上にだけある新しい記録が ${s.behind} 件`)
  return parts.join('、') + 'あります'
}

const GUIDE = `
**この図の見方**

- **● 点** … 1 回ぶんの「記録（コミット）」です。ゲームのセーブポイントのようなものです。上ほど新しく、下ほど古い記録です。
- **線** … 記録のつながりです。色ちがいの線は「ブランチ（作業の流れ）」で、本流から枝分かれして別の作業を進めていることを表します。
- **○ 白抜きの点** … 「合流（マージ）」です。枝分かれした作業を本流にまとめた記録です。
- **● いまここ（オレンジのラベル）** … あなた（と Claude）がいま作業している場所です。
- **色つきのラベル** … ブランチの名前です。**☁** が付いていたら、ネット上（GitHub など）にも同じ位置の記録があります。
- **☁ 枠だけのラベル** … ネット上にだけあるブランチです。
- **◆ 黄色のラベル** … 「タグ」。「v1.0」のように、大事な記録に付けた名札です。
- **点線の丸** … まだ記録していない変更です。ファイルは保存されていますが、セーブポイントはまだ作っていません。

記録にマウスを乗せると、くわしい内容が表示されます。
このペインから Git を操作することはありません。何かしたいときは、「Claude に頼む」ボタンで依頼文を入れて送信してください。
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
    const where = snap.branch ? `ブランチ「${snap.branch}」` : 'ブランチの外'
    const n = snap.changes.length
    const notes = [n > 0 ? `まだ記録していない変更 ${n} 件` : '変更はすべて記録済み']
    if (snap.status === 'ok' && snap.ahead > 0) notes.push(`未アップロード ${snap.ahead} 件`)
    if (snap.status === 'ok' && snap.behind > 0) notes.push(`ネット上に新しい記録 ${snap.behind} 件`)
    return (
      <Box gap={1} alignItems="center" justifyContent="space-between">
        <Text dimColor wrap="truncate-end">
          🗺 {where} ・ {notes.join(' ・ ')}
        </Text>
        <Button key="open-map" hotkey="g" onPress={() => void openPane($)}>
          Git の歴史マップを開く
        </Button>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const el = $.ui.resolve(e)
    const { Box, Text, Button } = el
    const Svg = e.surface !== 'terminal' && 'Svg' in el ? el.Svg : undefined
    const Select = 'Select' in el ? el.Select : undefined
    const Markdown = 'Markdown' in el ? el.Markdown : undefined
    const snap = await read($, snapshot)
    const sel = await read($, selected)
    const info = await read($, detail)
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

    const askButton = (key: string, label: string, text: string) => (
      <Button key={key} onPress={() => void ask($, text)}>
        {label}
      </Button>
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
          {guideBox}
          <Text>{snap.message}</Text>
          <Text dimColor>
            Git は、ファイルの変更を「記録（コミット）」として残しておく仕組みです。いつ・誰が・何を変えたかを後から見返したり、前の状態に戻したりできます。
          </Text>
          <Box gap={1} flexWrap="wrap">
            {askButton('ask-init', '💬 Git を使い始めたい', 'このフォルダで Git を使い始めたいです。Git とは何か、何をするのかを専門用語を使わずに説明してから、進めてください。')}
          </Box>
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

    const statusCard = (
      <Box key="status" flexDirection="column" borderStyle="round" paddingX={1} paddingY={0.5} gap={0.5}>
        <Text>
          📍 いま作業している場所：
          <Text weight="semibold">{snap.branch ? `ブランチ「${snap.branch}」` : '特定の記録（ブランチの外）'}</Text>
        </Text>
        <Text>{changeSummary}</Text>
        {snap.status === 'ok' && <Text>☁ {syncText(snap)}</Text>}
      </Box>
    )

    if (snap.status === 'empty') {
      return (
        <Box flexDirection="column" gap={1}>
          {header}
          {statusCard}
          <Text dimColor>まだ記録（コミット）が 1 件もありません。最初の記録を作ると、ここに地図が表示されます。</Text>
          <Box gap={1} flexWrap="wrap">
            {askButton('ask-first', '💬 最初の記録を作って', 'いまの変更を確認して、最初の記録（コミット）を作ってください。何をするのか、先に専門用語を使わずに説明してください。')}
          </Box>
        </Box>
      )
    }

    const commits: Commit[] = snap.commits
    const picked = commits.find(c => c.hash === sel)
    const idx = picked ? commits.indexOf(picked) : -1

    // --- 地図（線の描画） ---
    let graph
    if (Svg) {
      const width = Math.max(360, Math.min(1400, columns * 8 - 24))
      const chunks = graphChunks({ commits, changes: changes.length, selected: sel, width })
      // 大きさを指定しないと、記録が多いときに全体が小さく縮んで読めなくなる。
      // 原寸の画像をすき間なく縦に並べ、ペインをスクロールして読めるようにする
      graph = (
        <Box key="graph" flexDirection="column">
          {chunks.map((k, i) => (
            <Svg
              key={`graph:${i}`}
              source={k.svg}
              width={k.width}
              height={k.height}
              alt={i === 0 ? `Git の記録 ${commits.length} 件を線でつないだ図。最新は「${commits[0]?.subject ?? ''}」` : `図の続き（${i + 1}）`}
              isInteractive
            />
          ))}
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

    // --- 記録を詳しく見る ---
    // 選択リストは、選んでいる記録の前後を切り出す（↑↓ボタンで全件をたどれる）
    const from = Math.max(0, Math.min(idx - MAX_OPTIONS / 2, commits.length - MAX_OPTIONS))
    const short = picked?.hash.slice(0, 7) ?? ''
    const detailBox = (
      <Box key="detail" flexDirection="column" gap={0.5}>
        <Text weight="semibold">🔎 記録を詳しく見る</Text>
        <Box gap={1} alignItems="center" flexWrap="wrap">
          {Select && (
            <Select
              key="pick"
              label="記録を選ぶ"
              value={sel || undefined}
              options={commits.slice(from, from + MAX_OPTIONS).map(c => ({ value: c.hash, label: `${relativeTime(c.time)}　${c.subject}` }))}
              onSelect={(hash: string) => void select($, hash)}
            />
          )}
          <Button key="newer" hotkey="k" onPress={() => void select($, commits[Math.max(0, idx - 1)]?.hash ?? '')}>
            ↑ 新しい方へ
          </Button>
          <Button key="older" hotkey="j" onPress={() => void select($, commits[Math.min(commits.length - 1, idx + 1)]?.hash ?? '')}>
            ↓ 古い方へ
          </Button>
          {picked && (
            <Button key="unpick" onPress={() => void select($, '')}>
              選択をやめる
            </Button>
          )}
        </Box>
        {picked && (
          <Box key={`card:${picked.hash}`} flexDirection="column" borderStyle="round" borderColor="fill-accent" paddingX={1} paddingY={0.5} gap={0.5}>
            <Text weight="semibold">{picked.subject}</Text>
            <Text dimColor size="footnote">
              {picked.author} ・ {fullDate(picked.time)}（{relativeTime(picked.time)}）・ 記録番号 {short}
              {picked.parents.length > 1 ? ' ・ 合流（マージ）の記録' : ''}
            </Text>
            {info?.hash === picked.hash && info.body && info.body !== picked.subject && (
              <Text dimColor>{info.body.split('\n').slice(1).join('\n').trim()}</Text>
            )}
            {info?.hash === picked.hash ? (
              <Box flexDirection="column">
                <Text size="footnote" weight="semibold">
                  変わったファイル（{info.files.length} 件）
                </Text>
                {info.files.slice(0, 20).map(f => (
                  <Text key={`f:${f.path}`} size="footnote" wrap="truncate-middle">
                    {changeLabel(f.status)}　{f.path}
                  </Text>
                ))}
                {info.files.length > 20 && <Text dimColor size="footnote">ほか {info.files.length - 20} 件</Text>}
              </Box>
            ) : (
              <Text dimColor size="footnote">読み込んでいます…</Text>
            )}
            <Box gap={1} flexWrap="wrap">
              {askButton('ask-explain', '💬 何が変わったか説明して', `記録 ${short}（「${picked.subject}」）で何が変わったのか、専門用語を使わずにわかりやすく説明してください。`)}
              {askButton('ask-look', '💬 この時点を見てみたい', `記録 ${short}（「${picked.subject}」）の時点で、ファイルがどうなっていたか見てみたいです。いまの作業を壊さない安全な方法で、何をするか説明してから進めてください。`)}
              {askButton('ask-undo', '💬 この変更を取り消したい', `記録 ${short}（「${picked.subject}」）の変更を取り消したいです。どんな方法があり、それぞれどんな影響があるかを説明してください。まだ実行はしないでください。`)}
            </Box>
          </Box>
        )}
      </Box>
    )

    // --- Claude に頼む ---
    const askBox = (
      <Box key="ask" flexDirection="column" gap={0.5}>
        <Text weight="semibold">💬 Claude に頼む</Text>
        <Text dimColor size="footnote">
          ボタンを押すと、依頼文が入力欄に入ります（まだ送信されません）。内容を確かめてから送信してください。
        </Text>
        <Box gap={1} flexWrap="wrap">
          {askButton('ask-state', 'いまの状態を説明して', 'いまの Git の状態（どのブランチにいるか、記録していない変更、ネット上との違い）を、専門用語を使わずに説明してください。')}
          {changes.length > 0 &&
            askButton('ask-commit', '変更を記録（コミット）して', 'まだ記録していない変更を確認して、内容がわかるメッセージを付けて記録（コミット）してください。何を記録するか先に教えてください。')}
          {snap.ahead > 0 &&
            askButton('ask-push', 'ネット上にアップロードして', 'まだアップロードしていない記録を、ネット上（GitHub など）にアップロード（プッシュ）してください。実行する前に、何をするか教えてください。')}
          {snap.behind > 0 &&
            askButton('ask-pull', 'ネット上の新しい記録を取り込んで', 'ネット上（GitHub など）にある新しい記録を取り込んで（プル）ください。実行する前に、何が起きるか説明してください。')}
          {askButton('ask-branches', 'ブランチについて教えて', 'このフォルダにあるブランチ（作業の流れ）の一覧と、それぞれ何の作業をしているのかを、わかりやすく説明してください。')}
        </Box>
      </Box>
    )

    return (
      <Box flexDirection="column" gap={1}>
        {header}
        {guideBox}
        {statusCard}
        {detailBox}
        {askBox}
        {graph}
      </Box>
    )
  })
}
