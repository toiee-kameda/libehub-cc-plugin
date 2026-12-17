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
  heads?: Record<string, { upstream?: string; unpushed: number }>
  /** ネット上にあるブランチ */
  remoteRefs?: string[]
  /** リモートだけにあるコミット（`rev-list` の出力） */
  remoteOnly?: string
  /** `git remote` の出力（リモートの名前） */
  remotes?: string
}

const DEFAULT_REPO: Repo = { heads: { main: { upstream: 'origin/main', unpushed: 0 } }, remoteRefs: ['origin/main'] }

/** git の各コマンドに、それらしい出力を返す */
function fakeGit(argv: readonly string[], isRepo: boolean, log = LOG, unpushed = '', repo: Repo = DEFAULT_REPO) {
  const args = argv.slice(5) // git -c ... -c ... を除く
  const heads = repo.heads ?? {}
  const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false } })
  if (!isRepo) return { value: { exitCode: 128, stdout: '', stderr: 'not a git repository', isStdoutTruncated: false } }
  switch (args[0]) {
    case 'rev-parse':
      return args[1] === '--is-inside-work-tree' ? ok('true\n') : ok('origin/main\n')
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
        ? ok(Object.entries(heads).map(([n, h]) => `${n}\t${h.upstream ?? ''}\n`).join(''))
        : ok((repo.remoteRefs ?? []).map(r => r + '\n').join(''))
    case 'rev-list':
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

test('手元とネット上が分かれていたら 🔴 の信号を出し、ペインで頼み方を伝える', async ($, on) => {
  const repo = { ...DEFAULT_REPO, status: '', ahead: 2, behind: 2, heads: { main: { upstream: 'origin/main', unpushed: 2 } } }
  await setup($, on, true, undefined, undefined, repo)
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ type: 'Text', text: /^🔴 手元とリモートのコミットが分かれています$/ }))?.text).toBeDefined()
  await band.unmount()
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await pane.find({ type: 'Text', text: /リモートの変更をプルしてから、プッシュして/ }))?.text).toBeDefined()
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
  expect((await band.find({ type: 'Text', text: /^🟡 まだアップロード（プッシュ）していないコミットがあります$/ }))?.text).toBeDefined()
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
