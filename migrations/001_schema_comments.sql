-- math 0.4.0 -> 0.4.1: table and column metadata comments only.
-- Run against the existing `math` schema with a UTF-8 connection, for example:
--   & 'C:\development\MySQL Server 9.7\bin\mysql.exe' --protocol=TCP -h 127.0.0.1 -P 3306 -u root -p --default-character-set=utf8mb4 math < migrations\001_schema_comments.sql
-- All column types, nullability, defaults, auto-increment, update timestamps,
-- indexes, CHECK and FOREIGN KEY rules are repeated exactly from the current
-- schema; only COMMENT metadata changes. Business rows are never touched.
-- The schema name is deliberately not in this file; the client must select math.
--
-- Foreign-key checks are disabled only for this session, while referenced
-- columns are re-declared to attach their comments. They are re-enabled before
-- the script completes. Confirm SELECT @@FOREIGN_KEY_CHECKS = 1 afterwards.
-- This is a one-time metadata migration; new schemas get comments directly from
-- schema.js. Re-running is harmless: it only re-applies the same comments.

SET NAMES utf8mb4;
SET @math_previous_foreign_key_checks = @@SESSION.foreign_key_checks;
SET SESSION foreign_key_checks = 0;

ALTER TABLE `math_questions`
  COMMENT = '错题表：保存题目、答案、解析及当前错因',
  MODIFY COLUMN `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '错题 ID，自增主键',
  MODIFY COLUMN `question` MEDIUMTEXT NOT NULL COMMENT '题目原文（含条件、选项与分问）',
  MODIFY COLUMN `correct_answer` MEDIUMTEXT NOT NULL COMMENT '经核验的正确答案',
  MODIFY COLUMN `analysis` MEDIUMTEXT NOT NULL COMMENT '完整关键解析与必要推导',
  MODIFY COLUMN `knowledge_point` VARCHAR(1024) NOT NULL COMMENT '具体考点',
  MODIFY COLUMN `error_time` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '错题首次入库时间（数据库本地时钟生成）',
  MODIFY COLUMN `wrong_answer` MEDIUMTEXT NULL COMMENT '学生实际提供的错误答案或关键错误式，可为空',
  MODIFY COLUMN `error_reason` MEDIUMTEXT NULL COMMENT '当前错因文字，可为空（不是错因 ID）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '首次创建时间（数据库生成）',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT '最后更新时间（数据库自动维护）';

ALTER TABLE `error_reason`
  COMMENT = '错因字典表：保存可复用的错误原因',
  MODIFY COLUMN `id` INT NOT NULL AUTO_INCREMENT COMMENT '错因 ID，自增主键',
  MODIFY COLUMN `reason` TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NULL COMMENT '错因文字，可被错题与学习统计复用关联';

ALTER TABLE `study_plans`
  COMMENT = '学习计划表：一行保存一份完整计划',
  MODIFY COLUMN `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '计划 ID，自增主键',
  MODIFY COLUMN `title` VARCHAR(255) NOT NULL COMMENT '计划标题',
  MODIFY COLUMN `subject` VARCHAR(16) NOT NULL DEFAULT '未指定' COMMENT '考型：未指定/数学一/数学二/数学三',
  MODIFY COLUMN `target_score` SMALLINT UNSIGNED NULL DEFAULT NULL COMMENT '数学单科目标分（1-150），可为空',
  MODIFY COLUMN `stage` VARCHAR(16) NOT NULL DEFAULT '未指定' COMMENT '当前阶段：未指定/基础/强化/冲刺',
  MODIFY COLUMN `plan_content` MEDIUMTEXT NOT NULL COMMENT '完整计划正文（含阶段建议、学习方法与注意事项）',
  MODIFY COLUMN `status` VARCHAR(16) NOT NULL DEFAULT '草稿' COMMENT '计划状态：草稿/进行中/暂停/已完成/已归档',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '首次创建时间（数据库生成）',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT '最后更新时间（数据库自动维护）';

ALTER TABLE `study_statistics`
  COMMENT = '学习统计表：一行记录对一道题的一次学习或复盘',
  MODIFY COLUMN `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '学习统计 ID，自增主键',
  MODIFY COLUMN `plan_id` BIGINT UNSIGNED NULL COMMENT '关联的学习计划 ID，可为空；计划删除时置空',
  MODIFY COLUMN `question_id` BIGINT UNSIGNED NOT NULL COMMENT '关联的错题 ID，非空',
  MODIFY COLUMN `error_reason_id` INT NULL COMMENT '关联的错因 ID，可为空（空不代表答对）',
  MODIFY COLUMN `note` MEDIUMTEXT NULL COMMENT '可选学习备注，可为空',
  MODIFY COLUMN `recorded_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '首次入库时间（数据库生成，非实际学习日期）',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT '最后更新时间（数据库自动维护）',
  MODIFY COLUMN `voided_at` DATETIME(3) NULL DEFAULT NULL COMMENT '作废时间；非空表示已作废且默认不计入统计';

-- Restore the session's original setting (normally 1) even if it was changed before running this script.
SET SESSION foreign_key_checks = @math_previous_foreign_key_checks;
