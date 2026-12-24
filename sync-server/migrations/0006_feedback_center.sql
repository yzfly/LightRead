-- 统一反馈中心。保留旧 feedback/wishes 入口，新增来源、优先级和许愿箱关联。
ALTER TABLE feedback ADD COLUMN source TEXT NOT NULL DEFAULT 'app';
ALTER TABLE feedback ADD COLUMN priority TEXT NOT NULL DEFAULT 'p2';
ALTER TABLE feedback ADD COLUMN wish_id TEXT;
CREATE INDEX IF NOT EXISTS feedback_source_created ON feedback(source, created_at);
CREATE INDEX IF NOT EXISTS feedback_wish_id ON feedback(wish_id);
