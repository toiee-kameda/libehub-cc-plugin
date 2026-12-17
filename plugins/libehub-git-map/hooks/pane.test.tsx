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

/** git の各コマンドに、それらしい出力を返す */
function fakeGit(argv: readonly string[], isRepo: boolean, log = LOG, unpushed = '') {
  const args = argv.slice(5) // git -c ... -c ... を除く
  const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false } })
  if (!isRepo) return { value: { exitCode: 128, stdout: '', stderr: 'not a git repository', isStdoutTruncated: false } }
  switch (args[0]) {
    case 'rev-parse':
      return args[1] === '--is-inside-work-tree' ? ok('true\n') : ok('origin/main\n')
    case 'branch':
      return ok('main\n')
    case 'status':
      return ok(' M index.html\n')
    case 'remote':
      return args[1] === 'get-url' ? ok('git@github.com:someone/site.git\n') : ok('origin\n')
    case 'log':
      return ok(log + '\n')
    case 'rev-list':
      return ok(args.includes('--not') ? unpushed : '0\t0\n')
    default:
      return ok('')
  }
}

async function setup($: any, on: any, isRepo: boolean, log?: string, unpushed?: string) {
  on('command.register', () => ({ value: { command: 'git-map' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('process.run', (_: unknown, e: { argv: readonly string[] }) => fakeGit(e.argv, isRepo, log, unpushed))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'git-map', args: '' })
  // 読み込みが終わるのを少し待つ
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

test('デスクトップでは線の図（SVG）と日本語の状態を表示する', async ($, on) => {
  await setup($, on, true)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /ブランチ「main」/ }))?.text).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /まだ記録していない変更が 1 件/ }))?.text).toBeDefined()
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

test('GitHub とつながっていれば、行ごとに記録のページへのリンクを出し、本文はツールチップに入れる', async ($, on) => {
  await setup($, on, true)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const links: any[] = await ui.findAll({ type: 'Link' })
  expect(links.map(l => l.props.href)).toEqual(['b', 'a'].map(h => `https://github.com/someone/site/commit/${h.repeat(40)}`))
  const svgs: any[] = await ui.findAll({ type: 'Svg' })
  expect(svgs.some(k => k.props.source.includes('本文の 1 行目'))).toBe(true)
  await ui.unmount()
})

test('まだアップロードしていない記録には、リンクを出さない', async ($, on) => {
  await setup($, on, true, undefined, 'b'.repeat(40) + '\n')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const links: any[] = await ui.findAll({ type: 'Link' })
  expect(links.map(l => l.props.href)).toEqual([`https://github.com/someone/site/commit/${'a'.repeat(40)}`])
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
  expect((await ui.find({ type: 'Text', text: /まだ Git で管理されていません/ }))?.text).toBeDefined()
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
  expect((await ui.find({ type: 'Text', text: /ブランチ「main」.*まだ記録していない変更 1 件/ }))?.text).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'open-map' })).toBeDefined()
  await ui.unmount()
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
