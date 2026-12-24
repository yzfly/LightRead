-- 将迁移前已经投递的永久许愿箱会话补进统一反馈中心。
-- 详情和附件仍保留在 wishes 表，统一反馈记录提供队列、来源和状态视图。
INSERT OR IGNORE INTO feedback(
  id, created_at, kind, text, contact, version, platform,
  account_id, account_email, log_size, status, note, source, priority, wish_id
)
SELECT
  w.id,
  w.updated,
  'wish',
  substr(COALESCE(json_extract(w.payload, '$.messages[0].text'), ''), 1, 4000),
  '',
  '',
  '',
  NULL,
  NULL,
  0,
  CASE w.state WHEN 'done' THEN 'done' WHEN 'planned' THEN 'planned' ELSE 'new' END,
  '由历史许愿箱会话自动补入统一反馈中心',
  CASE w.source WHEN 'email' THEN 'email' WHEN 'agent' THEN 'agent' WHEN 'web' THEN 'web' ELSE 'app' END,
  'p2',
  w.id
FROM wishes AS w
WHERE w.expires IS NULL
  AND json_array_length(COALESCE(json_extract(w.payload, '$.messages'), '[]')) > 0
  AND NOT EXISTS (SELECT 1 FROM feedback AS f WHERE f.wish_id = w.id);
