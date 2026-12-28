import { test } from 'node:test'
import assert from 'node:assert/strict'
import { attachmentName } from './feedback-attachments.mjs'

test('attachments are named by their content, never by the sender', () => {
  const id = '24d0d0a5-0000-4000-8000-000000000000'
  const b = s => Buffer.from(s, 'latin1')
  assert.equal(attachmentName(id, 0, b('\x89PNG\r\n\x1a\nxxxx')), 'feedback-24d0d0a5-1.png')
  assert.equal(attachmentName(id, 1, b('\xff\xd8\xff\xe0')), 'feedback-24d0d0a5-2.jpg')
  assert.equal(attachmentName(id, 2, b('RIFF\0\0\0\0WEBPVP8 ')), 'feedback-24d0d0a5-3.webp')
  assert.equal(attachmentName(id, 0, b('PK\x03\x04')), 'feedback-24d0d0a5-1.zip')
  assert.equal(attachmentName(id, 0, b('#!/bin/sh')), 'feedback-24d0d0a5-1.bin')
  assert.equal(attachmentName('../../etc', 0, b('')), 'feedback-ec-1.bin', 'no path can get in')
})
