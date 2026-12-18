import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'libehub-git-map',
  component: 'Pane',
  requestId: 'libehub-git-map',
  props: {
    title: 'Git の歴史マップ',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const LOG = [
  ['b'.repeat(40), 'a'.repeat(40), 'HEAD -> main, origin/main', '山田', '1700000000', 'トップページを修正', '本文の 1 行目\n<a href="x">記号</a> もそのまま'],
  ['a'.repeat(40), '', '', '山田', '1699000000', '最初の記録', ''],
]
  .map(f => f.join('\x1f'))
  .join('\x1e\n') + '\x1e'

/** ブランチごとの状態（未アップロードの数など）の作り物 */
type Repo = {
  /** いまいるブランチの「手元だけ」「ネット上だけ」の記録数 */
  ahead?: number
  behind?: number
  /** `git status --porcelain` の出力 */
  status?: string
  /** 手元のブランチ：名前 → 追いかけているネット上のブランチと、未アップロードの数 */
  heads?: Record<string, { upstream?: string; unpushed: number; gone?: boolean }>
  /** ネット上にあるブランチ */
  remoteRefs?: string[]
  /** リモートだけにあるコミット（`rev-list` の出力） */
  remoteOnly?: string
  /** `git remote` の出力（リモートの名前） */
  remotes?: string
  /** 途中で止まっている操作の目印（MERGE_HEAD など） */
  op?: string
  /** いまのブランチに追跡先がない（`@{u}` が失敗する） */
  noUpstream?: boolean
  /** 作業用のコピー（worktree）の中にいる */
  linked?: boolean
  /** `git worktree list --porcelain` の出力 */
  worktrees?: string
  /** ほかの作業場所の `git status --porcelain` の出力：パス → 出力 */
  worktreeStatus?: Record<string, string>
  /** あるファイル：パス → 更新時刻（ミリ秒） */
  files?: Record<string, number>
}

const DEFAULT_REPO: Repo = { heads: { main: { upstream: 'origin/main', unpushed: 0 } }, remoteRefs: ['origin/main'] }

/** git の各コマンドに、それらしい出力を返す */
function fakeGit(argv: readonly string[], isRepo: boolean, log = LOG, unpushed = '', repo: Repo = DEFAULT_REPO) {
  const args = argv.slice(5) // git -c ... -c ... を除く
  const heads = repo.heads ?? {}
  const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false } })
  const fail = { value: { exitCode: 128, stdout: '', stderr: 'fatal', isStdoutTruncated: false } }
  if (!isRepo) return { value: { exitCode: 128, stdout: '', stderr: 'not a git repository', isStdoutTruncated: false } }
  if (args[0] === '-C') return ok(repo.worktreeStatus?.[args[1]!] ?? '')
  switch (args[0]) {
    case 'rev-parse': {
      if (args[1] === '--is-inside-work-tree') return ok('true\n')
      if (args.includes('--verify')) return args.at(-1) === repo.op ? ok('c'.repeat(40) + '\n') : fail
      if (args.includes('--git-dir')) {
        return ok(repo.linked ? '/repo/.git/worktrees/wt\n/repo/.git\n/wt\n' : '/repo/.git\n/repo/.git\n/repo\n')
      }
      if (args.includes('--path-format=absolute')) {
        const gitDir = repo.linked ? '/repo/.git/worktrees/wt' : '/repo/.git'
        const out = args.flatMap((a, i) => (args[i - 1] === '--git-path' ? [`${gitDir}/${a}`] : a === '--git-common-dir' ? ['/repo/.git'] : []))
        return ok(out.join('\n') + '\n')
      }
      return repo.noUpstream ? fail : ok('origin/main\n')
    }
    case 'worktree':
      return ok(repo.worktrees ?? `worktree /repo\nHEAD ${'b'.repeat(40)}\nbranch refs/heads/main\n`)
    case 'branch':
      return ok('main\n')
    case 'status':
      return ok(repo.status ?? ' M index.html\n')
    case 'remote':
      return args[1] === 'get-url' ? ok('git@github.com:someone/site.git\n') : ok(repo.remotes ?? 'origin\n')
    case 'log':
      return ok(log + '\n')
    case 'for-each-ref':
      return args.includes('refs/heads')
        ? ok(Object.entries(heads).map(([n, h]) => `${n}\t${h.upstream ?? ''}\t${h.gone ? '[gone]' : ''}\n`).join(''))
        : ok((repo.remoteRefs ?? []).map(r => r + '\n').join(''))
    case 'rev-list':
      if (args.includes('--walk-reflogs')) return fail
      if (args.includes('--count') && args.includes('--branches')) {
        return ok(`${Object.values(heads).reduce((sum, h) => sum + h.unpushed, 0)}\n`)
      }
      if (args.includes('--count') && args.includes('--not')) {
        const name = String(args.find(a => a.startsWith('refs/heads/'))).slice('refs/heads/'.length)
        return ok(`${heads[name]?.unpushed ?? 0}\n`)
      }
      if (args[1] === '--remotes') return ok(repo.remoteOnly ?? '')
      if (args.includes('--not')) return ok(unpushed)
      return ok(`${repo.ahead ?? 0}\t${repo.behind ?? 0}\n`)
    default:
      return ok('')
  }
}

async function setup($: any, on: any, isRepo: boolean, log?: string, unpushed?: string, repo?: Repo) {
  on('command.register', () => ({ value: { command: 'git-map' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('process.run', (_: unknown, e: { argv: readonly string[] }) => fakeGit(e.argv, isRepo, log, unpushed, repo))
  on('fs.stat', (_: unknown, e: { path: string }) => {
    const mtimeMs = repo?.files?.[e.path]
    return mtimeMs === undefined ? { deny: 'ENOENT' } : { value: { kind: 'file', size: 0, mtimeMs, isLink: false, version: 1 } }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'git-map', args: '' })
  // 読み込みが終わるのを少し待つ
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

test('デスクトップでは線の図（SVG）と日本語の状態を表示する', async ($, on) => {
  await setup($, on, true)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /ブランチ「main」/ }))?.text).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /未コミットの変更が 1 件/ }))?.text).toBeDefined()
  expect(await ui.find({ type: 'Svg' })).toBeDefined()
  // 見るだけの地図：詳しく見る欄と依頼ボタンは出さない
  expect(await ui.find({ type: 'Select' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'ask-state' })).toBeUndefined()
  await ui.unmount()
})

test('記録が多くても、地図は縮めずに原寸の大きさで表示する', async ($, on) => {
  const long = Array.from({ length: 100 }, (_, i) =>
    [`c${i}`, i < 99 ? `c${i + 1}` : '', i === 0 ? 'HEAD -> main' : '', '山田', String(1700000000 - i), `記録 ${i}`].join('\x1f'),
  ).join('\x1e\n')
  await setup($, on, true, long)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const svgs: any[] = await ui.findAll({ type: 'Svg' })
  // 100 件 + まだ記録していない変更の 1 行 = 101 行 × 44px
  expect(svgs.reduce((sum, k) => sum + k.props.height, 0)).toBe(101 * 44)
  expect(svgs.every(k => k.props.width > 0 && k.props.height <= 4096)).toBe(true)
  await ui.unmount()
})

test('GitHub とつながっていれば、行ごとにコミット ID のリンクと、上にリポジトリへのリンクを出し、本文はツールチップに入れる', async ($, on) => {
  await setup($, on, true)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const links: any[] = (await ui.findAll({ type: 'Link' })).filter((l: any) => l.props.href.includes('/commit/'))
  expect(links.map(l => l.props.href)).toEqual(['b', 'a'].map(h => `https://github.com/someone/site/commit/${h.repeat(40)}`))
  // リンクの文字はコミット ID。図の中には同じ ID を出さない
  expect(links.map(l => l.props.label)).toEqual(['bbbbbbb ↗', 'aaaaaaa ↗'])
  // ペインの上に、リポジトリのページへのリンクを 1 つ出す
  expect((await ui.find({ type: 'Link', label: 'GitHub で開く ↗' }) as any)?.props.href).toBe('https://github.com/someone/site')
  const svgs: any[] = await ui.findAll({ type: 'Svg' })
  expect(svgs.some(k => k.props.source.includes('本文の 1 行目'))).toBe(true)
  await ui.unmount()
})

test('まだアップロードしていない記録には、リンクを出さない', async ($, on) => {
  await setup($, on, true, undefined, 'b'.repeat(40) + '\n')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const links: any[] = (await ui.findAll({ type: 'Link' })).filter((l: any) => l.props.href.includes('/commit/'))
  expect(links.map(l => l.props.href)).toEqual([`https://github.com/someone/site/commit/${'a'.repeat(40)}`])
  // リンクのないコミットは、図の中に ID を残す
  const svgs: any[] = await ui.findAll({ type: 'Svg' })
  expect(svgs.some(k => k.props.source.includes('bbbbbbb</text>'))).toBe(true)
  expect(svgs.some(k => k.props.source.includes('aaaaaaa</text>'))).toBe(false)
  await ui.unmount()
})

test('地図の上に凡例を出し、手元だけのコミットは青の点線、リモートだけは紫にする', async ($, on) => {
  await setup($, on, true, undefined, 'b'.repeat(40) + '\n', { ...DEFAULT_REPO, remoteOnly: 'a'.repeat(40) + '\n' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /手元だけ（未プッシュ/ }))?.text).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /リモートだけ（手元にない）/ }))?.text).toBeDefined()
  const all = ((await ui.findAll({ type: 'Svg' })) as any[]).map(k => k.props.source).join('')
  expect(all.includes('stroke="#2f6fdb" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="5 4"')).toBe(true)
  expect(all.includes('fill="#8e4ec6" class="ring"')).toBe(true)
  await ui.unmount()
})

test('リモートがなければ色分けせず、凡例は「いまここ」だけにする', async ($, on) => {
  await setup($, on, true, undefined, 'b'.repeat(40) + '\n', { ...DEFAULT_REPO, remotes: '' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /● いまここ/ }))?.text).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /手元だけ（未プッシュ/ })).toBeUndefined()
  const all = ((await ui.findAll({ type: 'Svg' })) as any[]).map(k => k.props.source).join('')
  expect(all.includes('stroke-dasharray="5 4"')).toBe(false)
  await ui.unmount()
})

test('ターミナルでは文字の一覧に切り替える', async ($, on) => {
  await setup($, on, true)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: "Text", text: /Claude Desktop/ }))?.text).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /トップページを修正/ }))?.text).toBeDefined()
  await ui.unmount()
})

test('Git でないフォルダでは、やさしい説明を出す', async ($, on) => {
  await setup($, on, false)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /まだ Git リポジトリではありません/ }))?.text).toBeDefined()
  await ui.unmount()
})

const BAND = {
  plugin: 'libehub-git-map',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

test('プロンプトの上に、状態とマップを開くボタンを出す', async ($, on) => {
  await setup($, on, true)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /ブランチ「main」.*未コミットの変更 1 件/ }))?.text).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'open-map' })).toBeDefined()
  await ui.unmount()
})

test('記録していない変更があると、帯に 🟡 の信号を出す', async ($, on) => {
  await setup($, on, true)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^🟡 未コミットの変更があります$/ }))?.text).toBeDefined()
  await ui.unmount()
})

test('すべて記録・アップロード済みなら 🟢 の信号を出す', async ($, on) => {
  await setup($, on, true, undefined, undefined, { ...DEFAULT_REPO, status: '' })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^🟢 すべてコミット・アップロード（プッシュ）済みです$/ }))?.text).toBeDefined()
  await ui.unmount()
})

test('手元とネット上が分かれていたら 🔴 の信号を出し、帯とペインで頼み方を伝える', async ($, on) => {
  const repo = { ...DEFAULT_REPO, status: '', ahead: 2, behind: 2, heads: { main: { upstream: 'origin/main', unpushed: 2 } } }
  await setup($, on, true, undefined, undefined, repo)
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ type: 'Text', text: /^🔴 手元とリモートのコミットが分かれています$/ }))?.text).toBeDefined()
  expect((await band.find({ type: 'Text', text: /頼み方の例：「リモートの変更をプルして、プッシュして」/ }))?.text).toBeDefined()
  await band.unmount()
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await pane.find({ type: 'Text', text: /Claude への頼み方の例/ }))?.text).toBeDefined()
  await pane.unmount()
})

test('いまいないブランチのアップロード忘れも、帯とペインで知らせる', async ($, on) => {
  const repo: Repo = {
    status: '',
    heads: {
      main: { upstream: 'origin/main', unpushed: 0 },
      'claude/astro-starlight': { unpushed: 2 },
    },
    remoteRefs: ['origin/main'],
  }
  await setup($, on, true, undefined, undefined, repo)
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ type: 'Text', text: /^🟡 ほかのブランチに、まだアップロード（プッシュ）していないコミットがあります$/ }))?.text).toBeDefined()
  expect((await band.find({ type: 'Text', text: /頼み方の例：「ブランチ「claude\/astro-starlight」もプッシュして」/ }))?.text).toBeDefined()
  expect((await band.find({ type: 'Text', text: /未アップロード（プッシュ） 2 件（ブランチ「claude\/astro-starlight」を含む）/ }))?.text).toBeDefined()
  await band.unmount()
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await pane.find({ type: 'Text', text: /ほかのブランチにも/ }))?.text).toBeDefined()
  expect(
    (await pane.find({ type: 'Text', text: /ブランチ「claude\/astro-starlight」に 2 件（リモートにまだないブランチです）/ }))?.text,
  ).toBeDefined()
  await pane.unmount()
})

test('Git でないフォルダでは、帯に何も出さない', async ($, on) => {
  await setup($, on, false)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Button', key: 'open-map' })).toBeUndefined()
  await ui.unmount()
})

test('画面がまだないときは、つながったあとで地図を開き直す', async ($, on) => {
  let surface = false
  let placed = false
  let opens = 0
  on('command.register', () => ({ value: { command: 'git-map' } }))
  on('ui.open', () => {
    opens++
    placed = surface
    return { value: surface ? { isPlaced: true } : { isPlaced: false, reason: 'no-surface: no surface is attached' } }
  })
  on('ui.panes', () => ({ value: [{ id: 'libehub-git-map', title: 'Git の歴史マップ', isShown: false, isFocused: false, isPlaced: placed }] }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('process.run', (_: unknown, e: { argv: readonly string[] }) => fakeGit(e.argv, true))
  on('session.attach', (_: unknown, e: { clientId: string }) => {
    surface = true
    return { clientId: e.clientId }
  })
  await $.session.start({ cwd: '/', isInteractive: true })
  const ran = await $.command.run({ command: 'git-map', args: '' })
  expect(ran.text).toContain('画面の準備ができしだい表示します')
  expect(opens).toBe(1)
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' })
  expect(opens).toBe(2)
})

test('マージが途中で止まっていたら 🔴 の信号と、続けるか取り消すかの頼み方を出す', async ($, on) => {
  await setup($, on, true, undefined, undefined, { ...DEFAULT_REPO, status: 'UU index.html\n', op: 'MERGE_HEAD' })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ type: 'Text', text: /^🔴 マージ（合流）が途中で止まっています$/ }))?.text).toBeDefined()
  expect((await band.find({ type: 'Text', text: /続けるか取り消すか一緒に決めて/ }))?.text).toBeDefined()
  await band.unmount()
})

test('リベース中のフォルダ（rebase-merge）があれば、リベースが途中だと知らせる', async ($, on) => {
  await setup($, on, true, undefined, undefined, { ...DEFAULT_REPO, status: '', files: { '/repo/.git/rebase-merge': 1 } })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ type: 'Text', text: /^🔴 リベース（付け替え）が途中で止まっています$/ }))?.text).toBeDefined()
  await band.unmount()
})

test('作業用のコピー（worktree）では、ペインで知らせ、ほかの作業場所のブランチはプッシュを頼まない', async ($, on) => {
  const repo: Repo = {
    status: '',
    linked: true,
    heads: {
      main: { upstream: 'origin/main', unpushed: 1 },
      'claude/topic': { upstream: 'origin/claude/topic', unpushed: 0 },
    },
    remoteRefs: ['origin/main', 'origin/claude/topic'],
    worktreeStatus: { '/repo': ' M a.txt\n?? b.txt\n' },
    worktrees: `worktree /repo\nHEAD ${'b'.repeat(40)}\nbranch refs/heads/main\n\nworktree /wt\nHEAD ${'b'.repeat(40)}\nbranch refs/heads/claude/topic\n`,
  }
  await setup($, on, true, undefined, undefined, repo)
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  // いまいるのは main（作り物の git は常に main と答える）なので、未プッシュは「いまのブランチ」側に入る
  expect((await band.find({ type: 'Text', text: /作業用のコピー（worktree）で作業中/ }))?.text).toBeDefined()
  expect((await band.find({ type: 'Text', text: /うち 1 個に未コミットの変更あり/ }))?.text).toBeDefined()
  await band.unmount()
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await pane.find({ type: 'Text', text: /作業用のコピー（worktree）で作業しています/ }))?.text).toBeDefined()
  expect((await pane.find({ type: 'Text', text: /ほかの作業場所（worktree）が 1 個あります/ }))?.text).toBeDefined()
  expect((await pane.find({ type: 'Text', text: /ブランチ「main」：未コミットの変更 2 件/ }))?.text).toBeDefined()
  await pane.unmount()
})

test('しばらくフェッチしていなければ、確認（フェッチ）を促す', async ($, on) => {
  const old = Date.now() - 3 * 24 * 60 * 60 * 1000
  await setup($, on, true, undefined, undefined, { ...DEFAULT_REPO, status: '', files: { '/repo/.git/FETCH_HEAD': old } })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ type: 'Text', text: /^🟡 しばらくリモートを確認（フェッチ）していません$/ }))?.text).toBeDefined()
  expect((await band.find({ type: 'Text', text: /頼み方の例：「リモートを確認して（フェッチして）」/ }))?.text).toBeDefined()
  await band.unmount()
})

test('Claude がコマンドで worktree に移っても、プロジェクトのフォルダのブランチを表示し、切り替えを最新にするで反映する', async ($, on) => {
  let branch = 'main'
  const cwds = new Set<string | undefined>()
  on('command.register', () => ({ value: { command: 'git-map' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  // シェルの cd で、いまいるフォルダだけが worktree に移った状態
  on('session.cwd', () => ({ value: '/repo/.claude/worktrees/wt' }))
  on('session.root', () => ({ value: '/repo' }))
  on('process.run', (_: unknown, e: { argv: readonly string[]; init?: { cwd?: string } }) => {
    cwds.add(e.init?.cwd)
    // worktree はブランチの外にいる。プロジェクトのフォルダはいまのブランチ
    const inRoot = e.init?.cwd === '/repo'
    const args = e.argv.slice(5)
    if (args[0] === 'branch') return { value: { exitCode: 0, stdout: inRoot ? `${branch}\n` : '', stderr: '', isStdoutTruncated: false } }
    return fakeGit(e.argv, true)
  })
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'git-map', args: '' })
  for (let i = 0; i < 20; i++) await Promise.resolve()
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await pane.find({ type: 'Text', text: /いま作業している場所：ブランチ「main」/ }))?.text).toBeDefined()
  expect([...cwds]).toEqual(['/repo'])
  // エディタでブランチを切り替えてから「最新にする」を押すと、地図に反映される
  branch = 'feature'
  await pane.press({ key: 'refresh' })
  expect((await pane.find({ type: 'Text', text: /いま作業している場所：ブランチ「feature」/ }))?.text).toBeDefined()
  branch = 'main'
  await pane.press({ key: 'refresh' })
  expect((await pane.find({ type: 'Text', text: /いま作業している場所：ブランチ「main」/ }))?.text).toBeDefined()
  await pane.unmount()
})
