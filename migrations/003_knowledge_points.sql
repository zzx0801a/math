-- math 0.5.0 -> 0.6.0: move question knowledge points into a dictionary and
-- a many-to-many junction table; then retire math_questions.knowledge_point.
--
-- STOP writers and back up the selected schema before running this script.
-- It contains no database name: select the intended `math` schema first.
-- Use a UTF-8 client connection (the script sets NAMES utf8mb4). It does not
-- disable foreign_key_checks and does not delete or rewrite any question row.
--
-- Runtime-owned mapping for the sole legacy 0.5.0 question (id=2):
--   math_questions.knowledge_point
--     = '交错级数的莱布尼茨判别法与绝对收敛、条件收敛的判定（$p$ 级数）'
--   -> knowledge_points.name:
--      '莱布尼茨判别法'、'绝对收敛与条件收敛'、'p 级数的敛散性'
-- Other legacy texts/rows are deliberately NOT guessed or split by punctuation;
-- the script stops with an error and keeps the old column intact. Inspect and
-- extend the explicit mapping before rerunning if such rows exist.
--
-- MySQL commits DDL implicitly, so this is not one atomic DDL transaction.
-- Steps are restartable: create tables -> seed the three canonical names ->
-- insert links idempotently -> verify every legacy row is mapped -> drop the
-- obsolete index and column. A failure before verification never discards the
-- legacy text. After success, rerunning is a no-op.

SET NAMES utf8mb4;

DROP PROCEDURE IF EXISTS `_math_003_migrate_knowledge_points`;

DELIMITER $$

CREATE PROCEDURE `_math_003_migrate_knowledge_points`()
migration_done: BEGIN
  DECLARE v_has_reason_fk INT DEFAULT 0;
  DECLARE v_has_old INT DEFAULT 0;
  DECLARE v_points_table INT DEFAULT 0;
  DECLARE v_links_table INT DEFAULT 0;
  DECLARE v_old_rows INT DEFAULT 0;
  DECLARE v_unmapped INT DEFAULT 0;
  DECLARE v_mapped INT DEFAULT 0;
  DECLARE v_orphans INT DEFAULT 0;
  DECLARE v_index INT DEFAULT 0;
  DECLARE v_canonical INT DEFAULT 0;
  DECLARE v_q2_expected VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci DEFAULT
    '交错级数的莱布尼茨判别法与绝对收敛、条件收敛的判定（$p$ 级数）';

  -- Require the 0.5.0 error-reason foreign-key schema, not an older unrelated
  -- or incomplete database. A completed 0.6.0 schema still has this FK.
  SELECT COUNT(*) INTO v_has_reason_fk
  FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'math_questions'
    AND CONSTRAINT_NAME = 'fk_math_questions_error_reason'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY';
  IF v_has_reason_fk = 0 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'math 0.6.0 migration: select a 0.5.0 math schema with fk_math_questions_error_reason';
  END IF;

  SELECT COUNT(*) INTO v_has_old
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'math_questions'
    AND COLUMN_NAME = 'knowledge_point';

  SELECT COUNT(*) INTO v_points_table
  FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'knowledge_points';
  SELECT COUNT(*) INTO v_links_table
  FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'question_knowledge_points';

  IF v_has_old = 0 THEN
    -- Already completed; do not touch rows, constraints or AUTO_INCREMENT.
    IF v_points_table = 1 AND v_links_table = 1 THEN
      SELECT COUNT(*) INTO v_orphans
      FROM `math_questions` q
      LEFT JOIN `question_knowledge_points` qkp ON qkp.question_id = q.id
      WHERE qkp.question_id IS NULL;
      IF v_orphans > 0 THEN
        SIGNAL SQLSTATE '45000'
          SET MESSAGE_TEXT = 'math 0.6.0 migration: schema is 0.6.0 but some questions have no knowledge-point link';
      END IF;
      SELECT 'math 0.6.0 knowledge-point migration already complete; no changes made' AS migration_result;
      LEAVE migration_done;
    ELSE
      SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'math 0.6.0 migration: old knowledge_point column is absent but new tables are incomplete';
    END IF;
  END IF;

  -- Create in foreign-key order. These definitions match schema.js and carry
  -- the same table/column metadata comments as the fresh-install path.
  CREATE TABLE IF NOT EXISTS `knowledge_points` (
    `id` INT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '考点 ID，自增主键',
    `name` VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL COMMENT '规范考点名称，唯一',
    PRIMARY KEY (`id`),
    UNIQUE KEY `uq_knowledge_points_name` (`name`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='考点字典表：保存可复用的规范考点';

  CREATE TABLE IF NOT EXISTS `question_knowledge_points` (
    `question_id` BIGINT UNSIGNED NOT NULL COMMENT '关联的错题 ID',
    `knowledge_point_id` INT UNSIGNED NOT NULL COMMENT '关联的考点 ID',
    PRIMARY KEY (`question_id`, `knowledge_point_id`),
    INDEX `idx_qkp_knowledge_point` (`knowledge_point_id`, `question_id`),
    CONSTRAINT `fk_qkp_question` FOREIGN KEY (`question_id`) REFERENCES `math_questions` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT `fk_qkp_knowledge_point` FOREIGN KEY (`knowledge_point_id`) REFERENCES `knowledge_points` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='题目考点关联表：一行表示一道题的一个考点';

  -- Only these three approved canonical names are introduced. Reuse an existing
  -- name if a previous partial run created it; never duplicate it.
  INSERT INTO `knowledge_points` (`name`) VALUES ('莱布尼茨判别法')
    ON DUPLICATE KEY UPDATE `id` = LAST_INSERT_ID(`id`);
  INSERT INTO `knowledge_points` (`name`) VALUES ('绝对收敛与条件收敛')
    ON DUPLICATE KEY UPDATE `id` = LAST_INSERT_ID(`id`);
  INSERT INTO `knowledge_points` (`name`) VALUES ('p 级数的敛散性')
    ON DUPLICATE KEY UPDATE `id` = LAST_INSERT_ID(`id`);

  -- Refuse unknown legacy data BEFORE inserting links. Binary comparison is
  -- intentional: an edited spell/whitespace of the old text must not silently
  -- inherit the approved semantic mapping.
  SELECT COUNT(*) INTO v_old_rows FROM `math_questions` WHERE `knowledge_point` IS NOT NULL;
  SELECT COUNT(*) INTO v_unmapped
  FROM `math_questions` q
  WHERE q.`knowledge_point` IS NOT NULL
    AND NOT (q.`id` = 2 AND CAST(q.`knowledge_point` AS BINARY) = CAST(v_q2_expected AS BINARY));
  IF v_unmapped > 0 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'math 0.6.0 migration: unregistered legacy knowledge_point rows/text; add an explicit verified mapping; old column retained';
  END IF;
  IF v_old_rows = 1 AND NOT EXISTS (SELECT 1 FROM `math_questions` WHERE `id` = 2) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'math 0.6.0 migration: approved question id=2 was not found; old column retained';
  END IF;

  -- Insert only the approved pairs. ON DUPLICATE KEY UPDATE makes retries safe
  -- after a partial failure; the composite primary key prevents extra rows.
  IF v_old_rows = 1 THEN
    INSERT INTO `question_knowledge_points` (`question_id`, `knowledge_point_id`)
    SELECT 2, k.`id` FROM `knowledge_points` k
    WHERE k.`name` IN ('莱布尼茨判别法', '绝对收敛与条件收敛', 'p 级数的敛散性')
    ORDER BY k.`id`
    ON DUPLICATE KEY UPDATE `question_id` = `question_knowledge_points`.`question_id`;

    -- Every intended pair must exist and every canonical row must have been
    -- found once. If a trigger or other obstruction lost a link, keep old text.
    SELECT COUNT(*) INTO v_mapped
    FROM `question_knowledge_points` qkp
    JOIN `knowledge_points` k ON k.`id` = qkp.`knowledge_point_id`
    WHERE qkp.`question_id` = 2
      AND k.`name` IN ('莱布尼茨判别法', '绝对收敛与条件收敛', 'p 级数的敛散性');
    SELECT COUNT(*) INTO v_canonical FROM `knowledge_points`
    WHERE `name` IN ('莱布尼茨判别法', '绝对收敛与条件收敛', 'p 级数的敛散性');
    IF v_mapped <> 3 OR v_canonical <> 3 THEN
      SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'math 0.6.0 migration: expected exactly three verified links for question id=2; old column retained';
    END IF;
  END IF;

  -- No question may lose its classification. This also guards an interrupted
  -- earlier run or concurrently inserted rows; writers are expected to be off.
  SELECT COUNT(*) INTO v_orphans
  FROM `math_questions` q
  LEFT JOIN `question_knowledge_points` qkp ON qkp.`question_id` = q.`id`
  WHERE qkp.`question_id` IS NULL;
  IF v_orphans > 0 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'math 0.6.0 migration: some questions would have no knowledge point; old column retained';
  END IF;

  -- Retire the redundant text storage only after the links and constraints
  -- are verified. Drop the old prefix index explicitly as well as the column.
  SELECT COUNT(*) INTO v_index
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'math_questions'
    AND INDEX_NAME = 'idx_math_questions_knowledge_point';
  IF v_index > 0 THEN
    ALTER TABLE `math_questions` DROP INDEX `idx_math_questions_knowledge_point`;
  END IF;
  ALTER TABLE `math_questions` DROP COLUMN `knowledge_point`;
  SELECT 'math 0.6.0 knowledge-point migration complete' AS migration_result;
END migration_done$$

DELIMITER ;

CALL `_math_003_migrate_knowledge_points`();
DROP PROCEDURE IF EXISTS `_math_003_migrate_knowledge_points`;
