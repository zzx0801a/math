-- math 0.4.x (or 0.4.1) -> 0.5.0:
-- replace math_questions.error_reason (MEDIUMTEXT) with
-- math_questions.error_reason_id INT NULL referencing error_reason(id).
--
-- STOP the math plugin (or the DSH process) before applying this script, and
-- back up the selected schema. The script edits the schema selected by the
-- current connection; the database name is deliberately not embedded. Use a
-- UTF-8 connection, for example (PowerShell/cmd; the client handles stdin like
-- `type <file> | mysql ...`; replace -p interactively or use a local dev env):
--   "C:\development\MySQL Server 9.7\bin\mysql.exe" --protocol=TCP -h 127.0.0.1 -P 3306 -u root -p --default-character-set=utf8mb4 math < migrations\002_math_questions_error_reason_fk.sql
--
-- What it does, in order:
--   1. Adds nullable error_reason_id INT when it is missing.
--   2. For each non-NULL legacy text, reuses the dictionary row with the same
--      bytes (reason is compared as BINARY; smallest id wins when duplicate
--      dictionary texts already exist) or inserts a new dictionary row. The
--      exact legacy text is preserved, including case, spaces and newlines.
--      Legacy NULL stays NULL and creates no dictionary row.
--   3. Refuses to drop the old column if any non-NULL legacy reason could not
--      be mapped to the same text in error_reason.
--   4. Adds index idx_math_questions_error_reason_id and foreign key
--      fk_math_questions_error_reason (... ON DELETE RESTRICT). Invalid
--      references are rejected by InnoDB while adding the constraint.
--   5. Drops the legacy text column only after the FK is in place.
--
-- Existing question/plan/statistics rows, IDs, timestamps and other columns are
-- not deleted or rewritten. The operation is NOT one atomic DDL transaction:
-- MySQL commits DDL implicitly. If interrupted, fix the reported problem and
-- re-run; completed steps are detected and skipped. Re-running after success
-- is a no-op. Stop writers for the whole run; do not run during active writes.
-- The script does not disable foreign_key_checks.

SET NAMES utf8mb4;

DROP PROCEDURE IF EXISTS `_math_002_migrate_error_reason_fk`;

DELIMITER $$

CREATE PROCEDURE `_math_002_migrate_error_reason_fk`()
BEGIN
  DECLARE v_has_old INT DEFAULT 0;
  DECLARE v_has_new INT DEFAULT 0;
  DECLARE v_has_index INT DEFAULT 0;
  DECLARE v_has_fk INT DEFAULT 0;
  DECLARE v_unmatched INT DEFAULT 0;

  SELECT COUNT(*) INTO v_has_old
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'math_questions'
    AND COLUMN_NAME = 'error_reason';

  SELECT COUNT(*) INTO v_has_new
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'math_questions'
    AND COLUMN_NAME = 'error_reason_id';

  IF v_has_old = 0 AND v_has_new = 0 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'math 0.5.0 migration: select the math schema containing math_questions.error_reason (or error_reason_id)';
  END IF;

  IF v_has_new = 0 THEN
    ALTER TABLE `math_questions`
      ADD COLUMN `error_reason_id` INT NULL
        COMMENT '当前错因关联的 error_reason.id，可为空（空不代表答对）'
        AFTER `wrong_answer`;
  END IF;

  IF v_has_old = 1 THEN
    -- Preserve every distinct non-NULL legacy text, including case variants.
    -- Only texts missing from the dictionary are inserted. ANY_VALUE returns
    -- the original bytes for the binary group; it is the exact reason text.
    INSERT INTO `error_reason` (`reason`)
    SELECT ANY_VALUE(q.`error_reason`)
    FROM `math_questions` q
    WHERE q.`error_reason` IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM `error_reason` r
        WHERE CAST(r.`reason` AS BINARY) = CAST(q.`error_reason` AS BINARY)
      )
    GROUP BY CAST(q.`error_reason` AS BINARY);

    -- Match like the plugin's dictionary resolver: exact binary equality,
    -- smallest dictionary id when the same text already exists more than once.
    UPDATE `math_questions` q
    SET q.`error_reason_id` = (
          SELECT MIN(r.`id`)
          FROM `error_reason` r
          WHERE CAST(r.`reason` AS BINARY) = CAST(q.`error_reason` AS BINARY)
        ),
        -- An explicit no-op assignment suppresses ON UPDATE CURRENT_TIMESTAMP
        -- while backfilling this new foreign key (this is not a user edit).
        q.`updated_at` = q.`updated_at`
    WHERE q.`error_reason` IS NOT NULL
      AND q.`error_reason_id` IS NULL;

    -- Never discard a legacy reason that does not point to identical text.
    SELECT COUNT(*) INTO v_unmatched
    FROM `math_questions` q
    LEFT JOIN `error_reason` r ON r.`id` = q.`error_reason_id`
    WHERE q.`error_reason` IS NOT NULL
      AND (r.`id` IS NULL
        OR r.`reason` IS NULL
        OR CAST(r.`reason` AS BINARY) <> CAST(q.`error_reason` AS BINARY));

    IF v_unmatched > 0 THEN
      SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'math 0.5.0 migration: some non-NULL legacy error_reason values could not be mapped; old column retained';
    END IF;
  END IF;

  SELECT COUNT(*) INTO v_has_index
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'math_questions'
    AND INDEX_NAME = 'idx_math_questions_error_reason_id';

  IF v_has_index = 0 THEN
    ALTER TABLE `math_questions`
      ADD INDEX `idx_math_questions_error_reason_id` (`error_reason_id`);
  END IF;

  SELECT COUNT(*) INTO v_has_fk
  FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'math_questions'
    AND CONSTRAINT_NAME = 'fk_math_questions_error_reason'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY';

  IF v_has_fk = 0 THEN
    ALTER TABLE `math_questions`
      ADD CONSTRAINT `fk_math_questions_error_reason`
        FOREIGN KEY (`error_reason_id`) REFERENCES `error_reason` (`id`)
        ON DELETE RESTRICT;
  END IF;

  IF v_has_old = 1 THEN
    ALTER TABLE `math_questions` DROP COLUMN `error_reason`;
  END IF;
END$$

DELIMITER ;

CALL `_math_002_migrate_error_reason_fk`();
DROP PROCEDURE IF EXISTS `_math_002_migrate_error_reason_fk`;
