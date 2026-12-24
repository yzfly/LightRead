import assert from 'node:assert/strict'
import test from 'node:test'
import { formatBeijingDateTime } from '../sync-server/src/wishMailTime.ts'

test('许愿箱转发时间按北京时间显示，包含完整日期和秒', () => {
  assert.equal(formatBeijingDateTime('2026-12-24T04:00:05Z'), '2026-12-24 12:00:05（北京时间）')
  assert.equal(formatBeijingDateTime(0), '1970-01-01 08:00:00（北京时间）')
})

test('无效或缺失的原始邮件时间明确显示未知', () => {
  assert.equal(formatBeijingDateTime(undefined), '未知')
  assert.equal(formatBeijingDateTime('not-a-date'), '未知')
})
