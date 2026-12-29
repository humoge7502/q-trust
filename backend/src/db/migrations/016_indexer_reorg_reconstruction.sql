-- Migration 016: canonical reorg reconstruction (QT-57 review).
-- Append-only. Applied by the versioned PostgreSQL migration runner (QT-85);
-- initSchema/schema.sql intentionally does not mount it.
--
-- `created_block_number` records the first block in which an entity was
-- observed, so a chain reorg can rewind the read model to the fork point and
-- replay the original event instead of losing a row whose latest update lived
-- in an orphaned block. Existing rows are backfilled from their current
-- block_number: that is conservative (it can rewind further, never less far)
-- and preserves the pre-migration behaviour for already-indexed history.

BEGIN;

ALTER TABLE assets ADD COLUMN IF NOT EXISTS created_block_number BIGINT NOT NULL DEFAULT 0;
ALTER TABLE attestations ADD COLUMN IF NOT EXISTS created_block_number BIGINT NOT NULL DEFAULT 0;
ALTER TABLE migrations ADD COLUMN IF NOT EXISTS created_block_number BIGINT NOT NULL DEFAULT 0;
ALTER TABLE audits ADD COLUMN IF NOT EXISTS created_block_number BIGINT NOT NULL DEFAULT 0;

UPDATE assets SET created_block_number = block_number WHERE created_block_number = 0;
UPDATE attestations SET created_block_number = block_number WHERE created_block_number = 0;
UPDATE migrations SET created_block_number = block_number WHERE created_block_number = 0;
UPDATE audits SET created_block_number = block_number WHERE created_block_number = 0;

COMMIT;
