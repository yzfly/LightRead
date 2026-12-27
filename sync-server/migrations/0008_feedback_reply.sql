-- Migration 0008: what the reader sees about their own report (POST /v1/feedback/status). note stays internal.
-- Run it before deploying the Worker: updating a report writes these columns.
ALTER TABLE feedback ADD COLUMN reply TEXT NOT NULL DEFAULT '';
ALTER TABLE feedback ADD COLUMN fixed_in TEXT NOT NULL DEFAULT '';
