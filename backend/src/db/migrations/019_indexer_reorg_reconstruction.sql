-- Migration 019: canonical reorg reconstruction (QT-57 review).
-- Append-only. Applied by the versioned PostgreSQL migration runner (QT-85);
-- initSchema/schema.sql intentionally does not mount it.
--
-- `created_block_number` records the first block in which an entity was
-- observed, so a chain reorg can rewind the read model to the fork point and
-- replay the original event instead of losing a row whose latest update lived
-- in an orphaned block. Existing rows are left NULL: their original creation
-- block predates this migration and cannot be reconstructed from the row's
-- latest block_number. NULL explicitly marks that unknown state; the indexer
-- fails closed and disables itself rather than under-rewinding a reorg that
-- touches such a row. A canonical rebuild is required before restart.

BEGIN;

ALTER TABLE assets ADD COLUMN IF NOT EXISTS created_block_number BIGINT;
ALTER TABLE attestations ADD COLUMN IF NOT EXISTS created_block_number BIGINT;
ALTER TABLE migrations ADD COLUMN IF NOT EXISTS created_block_number BIGINT;
ALTER TABLE audits ADD COLUMN IF NOT EXISTS created_block_number BIGINT;

COMMIT;
