import { expect, test } from 'claude-code/testing'

import type { Commit } from '../types'
import { SVG_LIMIT, githubUrl, graphChunks, graphSvg, layout, parseLog, parseRefs, parseStatus, relativeTime, xml } from './graph'

const c = (hash: string, parents: string[], subject = ''): Commit => ({ hash, parents, refs: [], author: 'テスト', time: 0, subject, body: '' })

test('一本道の記録は 1 本の線に並ぶ', () => {
  const lay = layout([c('c', ['b']), c('b', ['a']), c('a', [])])
  expect(lay.cols).toEqual([0, 0, 0])
  expect(lay.lanes).toBe(1)
  expect(lay.edges.map(e => [e.fromRow, e.toRow])).toEqual([
    [0, 1],
    [1, 2],
  ])
})

test('枝分かれと合流は 2 本目の線を使う', () => {
  // m は b に x を合流させた記録。x と b はどちらも a から分かれた
  const lay = layout([c('m', ['b', 'x']), c('x', ['a']), c('b', ['a']), c('a', [])])
  expect(lay.cols).toEqual([0, 1, 0, 0])
  expect(lay.lanes).toBe(2)
  // x から a への線は 2 本目を下りて、a の点（1 本目）に入る
  expect(lay.edges).toContainEqual({ fromRow: 1, fromCol: 1, lane: 1, toRow: 3, toCol: 0 })
})

test('表示範囲より古い親へは下端へ抜ける線を引く', () => {
  const lay = layout([c('b', ['a'])])
  expect(lay.edges).toEqual([{ fromRow: 0, fromCol: 0, lane: 0, toRow: 1, toCol: 0 }])
})

test('目印を読み取り、ネット上と同じ位置のブランチをまとめる', () => {
  const refs = parseRefs('HEAD -> main, origin/main, origin/HEAD, origin/feature, tag: v1.0', ['origin'])
  expect(refs).toEqual([
    { kind: 'branch', name: 'main', isHead: true, onRemote: true },
    { kind: 'remote', name: 'origin/feature' },
    { kind: 'tag', name: 'v1.0' },
  ])
})

test('一時退避（stash）の目印は表示しない', () => {
  expect(parseRefs('refs/stash, tag: v2', [])).toEqual([{ kind: 'tag', name: 'v2' }])
})

test('git log の 1 行を記録に読み取る', () => {
  const [one] = parseLog('abc\x1fdef ghi\x1f\x1f山田\x1f1700000000\x1fトップページを修正', [])
  expect(one).toEqual({ hash: 'abc', parents: ['def', 'ghi'], refs: [], author: '山田', time: 1700000000, subject: 'トップページを修正', body: '' })
})

test('まだ記録していない変更を読み取る', () => {
  expect(parseStatus(' M src/a.ts\n?? 新しい.md\n D old.txt\n')).toEqual([
    { status: 'M', path: 'src/a.ts' },
    { status: 'A', path: '新しい.md' },
    { status: 'D', path: 'old.txt' },
  ])
})

test('日付を日本語の言い方にする', () => {
  const now = 1_700_000_000_000
  expect(relativeTime(now / 1000 - 10, now)).toBe('たった今')
  expect(relativeTime(now / 1000 - 3 * 3600, now)).toBe('3時間前')
  expect(relativeTime(now / 1000 - 86400, now)).toBe('昨日')
  expect(relativeTime(now / 1000 - 3 * 86400, now)).toBe('3日前')
})

test('メッセージの記号は SVG を壊さない', () => {
  expect(xml(`A & B <tag> "q" 'x'`)).toBe('A &amp; B &lt;tag&gt; &quot;q&quot; &#39;x&#39;')
  const { svg } = graphSvg({ commits: [c('a', [], 'Tom & Jerry <script>')], changes: 0, width: 600 })
  expect(svg.includes('<script>')).toBe(false)
  expect(svg.includes('Tom &amp; Jerry')).toBe(true)
})

test('記録が多くても SVG の長さ制限に収まる', () => {
  const many: Commit[] = []
  for (let i = 0; i < 400; i++) {
    const parents = i < 399 ? [`h${i + 1}`, ...(i % 7 === 0 && i < 390 ? [`h${i + 5}`] : [])] : []
    many.push({ ...c(`h${i}`, parents, `とても長い日本語のコミットメッセージ ${i} `.repeat(3)), refs: [{ kind: 'tag', name: `v${i}` }] })
  }
  const chunks = graphChunks({ commits: many, changes: 3, width: 900 })
  expect(chunks.every(k => k.svg.length <= SVG_LIMIT && k.height <= 4096)).toBe(true)
  // 分けても、全部の記録がどこかの画像に入っている
  const all = chunks.map(k => k.svg).join('')
  expect(many.every(m => all.includes(m.hash.slice(0, 7)))).toBe(true)
})

test('本文に改行があるコミットも 1 件として読み取る', () => {
  const log = 'a\x1f\x1f\x1f山田\x1f1\x1f件名\x1f1行目\n2行目\n\x1e\nb\x1f\x1f\x1f山田\x1f1\x1f次\x1f\x1e\n'
  expect(parseLog(log, []).map(x => [x.hash, x.body])).toEqual([['a', '1行目\n2行目'], ['b', '']])
})

test('本文が長いコミットが並んでも、画像は長さ制限に収まる', () => {
  const many = Array.from({ length: 120 }, (_, i) => ({ ...c(`h${i}`, i < 119 ? [`h${i + 1}`] : [], '件名'), body: '&"<>あ'.repeat(600) }))
  for (const rows of [1, 20]) {
    expect(graphChunks({ commits: many, changes: 1, width: 900 }, rows).every(k => k.svg.length <= SVG_LIMIT)).toBe(true)
  }
})

test('GitHub のリモート URL からページの URL を作り、認証情報は残さない', () => {
  const page = 'https://github.com/o/r.js'
  expect(githubUrl('git@github.com:o/r.js.git\n')).toBe(page)
  expect(githubUrl('https://user:token@github.com/o/r.js')).toBe(page)
  expect(githubUrl('ssh://git@github.com/o/r.js.git')).toBe(page)
  expect(githubUrl('https://gitlab.com/o/r.git')).toBe(null)
  expect(githubUrl('https://example.com/github.com/o/r')).toBe(null)
})
