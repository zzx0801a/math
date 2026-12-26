import { databaseName, SchemaMigrationRequiredError } from './storage.js'

const OPTIONS = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci'

/** MySQL metadata comments shared by fresh DDL, documentation and schema checks. */
export const SCHEMA_COMMENTS = Object.freeze({
  tables: Object.freeze({
    math_questions: '错题表：保存题目、答案、解析及当前错因',
    error_reason: '错因字典表：保存可复用的错误原因',
    knowledge_points: '考点字典表：保存可复用的规范考点',
    question_knowledge_points: '题目考点关联表：一行表示一道题的一个考点',
    study_plans: '学习计划表：一行保存一份完整计划',
    study_statistics: '学习统计表：一行记录对一道题的一次学习或复盘',
  }),
  columns: Object.freeze({
    math_questions: Object.freeze({
      id: '错题 ID，自增主键',
      question: '题目原文（含条件、选项与分问）',
      correct_answer: '经核验的正确答案',
      analysis: '完整关键解析与必要推导',
      error_time: '错题首次入库时间（数据库本地时钟生成）',
      wrong_answer: '学生实际提供的错误答案或关键错误式，可为空',
      error_reason_id: '当前错因关联的 error_reason.id，可为空（空不代表答对）',
      created_at: '首次创建时间（数据库生成）',
      updated_at: '最后更新时间（数据库自动维护）',
    }),
    error_reason: Object.freeze({
      id: '错因 ID，自增主键',
      reason: '错因文字，可被错题与学习统计复用关联',
    }),
    knowledge_points: Object.freeze({
      id: '考点 ID，自增主键',
      name: '规范考点名称，唯一',
    }),
    question_knowledge_points: Object.freeze({
      question_id: '关联的错题 ID',
      knowledge_point_id: '关联的考点 ID',
    }),
    study_plans: Object.freeze({
      id: '计划 ID，自增主键',
      title: '计划标题',
      subject: '考型：未指定/数学一/数学二/数学三',
      target_score: '数学单科目标分（1-150），可为空',
      stage: '当前阶段：未指定/基础/强化/冲刺',
      plan_content: '完整计划正文（含阶段建议、学习方法与注意事项）',
      status: '计划状态：草稿/进行中/暂停/已完成/已归档',
      created_at: '首次创建时间（数据库生成）',
      updated_at: '最后更新时间（数据库自动维护）',
    }),
    study_statistics: Object.freeze({
      id: '学习统计 ID，自增主键',
      plan_id: '关联的学习计划 ID，可为空；计划删除时置空',
      question_id: '关联的错题 ID，非空',
      error_reason_id: '关联的错因 ID，可为空（空不代表答对）',
      note: '可选学习备注，可为空',
      recorded_at: '首次入库时间（数据库生成，非实际学习日期）',
      updated_at: '最后更新时间（数据库自动维护）',
      voided_at: '作废时间；非空表示已作废且默认不计入统计',
    }),
  }),
})

const TABLE = SCHEMA_COMMENTS.tables
const COL = SCHEMA_COMMENTS.columns

async function ensureDatabase(pool, db) {
  await pool.query(`CREATE DATABASE IF NOT EXISTS ${db} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`)
}

/**
 * All tables live in the same schema. The two dictionaries are created before
 * the question table, and the junction table last. IF NOT EXISTS cannot remove
 * the retired knowledge_point text column: an existing 0.5 schema must run
 * migrations/003_knowledge_points.sql before using these stores.
 */
export async function ensureQuestionSchema(pool, config) {
  const db = databaseName(config)
  const [legacy] = await pool.execute(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'math_questions' AND COLUMN_NAME = 'knowledge_point'`,
    [config.database],
  )
  if (Number(legacy[0].n) > 0) throw new SchemaMigrationRequiredError()
  await ensureDatabase(pool, db)
  await pool.query(`CREATE TABLE IF NOT EXISTS ${db}.\`error_reason\` (
    id INT NOT NULL AUTO_INCREMENT COMMENT '${COL.error_reason.id}',
    reason TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NULL COMMENT '${COL.error_reason.reason}',
    PRIMARY KEY (id)
  ) ${OPTIONS} COMMENT='${TABLE.error_reason}'`)
  await pool.query(`CREATE TABLE IF NOT EXISTS ${db}.\`knowledge_points\` (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '${COL.knowledge_points.id}',
    name VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL COMMENT '${COL.knowledge_points.name}',
    UNIQUE KEY uq_knowledge_points_name (name)
  ) ${OPTIONS} COMMENT='${TABLE.knowledge_points}'`)
  await pool.query(`CREATE TABLE IF NOT EXISTS ${db}.\`math_questions\` (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '${COL.math_questions.id}',
    question MEDIUMTEXT NOT NULL COMMENT '${COL.math_questions.question}',
    correct_answer MEDIUMTEXT NOT NULL COMMENT '${COL.math_questions.correct_answer}',
    analysis MEDIUMTEXT NOT NULL COMMENT '${COL.math_questions.analysis}',
    error_time DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '${COL.math_questions.error_time}',
    wrong_answer MEDIUMTEXT NULL COMMENT '${COL.math_questions.wrong_answer}',
    error_reason_id INT NULL COMMENT '${COL.math_questions.error_reason_id}',
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '${COL.math_questions.created_at}',
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT '${COL.math_questions.updated_at}',
    INDEX idx_math_questions_error_time (error_time),
    INDEX idx_math_questions_error_reason_id (error_reason_id),
    CONSTRAINT fk_math_questions_error_reason FOREIGN KEY (error_reason_id) REFERENCES error_reason (id) ON DELETE RESTRICT
  ) ${OPTIONS} COMMENT='${TABLE.math_questions}'`)
  await pool.query(`CREATE TABLE IF NOT EXISTS ${db}.\`question_knowledge_points\` (
    question_id BIGINT UNSIGNED NOT NULL COMMENT '${COL.question_knowledge_points.question_id}',
    knowledge_point_id INT UNSIGNED NOT NULL COMMENT '${COL.question_knowledge_points.knowledge_point_id}',
    PRIMARY KEY (question_id, knowledge_point_id),
    INDEX idx_qkp_knowledge_point (knowledge_point_id, question_id),
    CONSTRAINT fk_qkp_question FOREIGN KEY (question_id) REFERENCES math_questions (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_qkp_knowledge_point FOREIGN KEY (knowledge_point_id) REFERENCES knowledge_points (id) ON DELETE RESTRICT ON UPDATE RESTRICT
  ) ${OPTIONS} COMMENT='${TABLE.question_knowledge_points}'`)
}

/** One row per saved plan; this table intentionally has no task or stage tables. */
export async function ensureStudyPlanSchema(pool, config) {
  const db = databaseName(config)
  const [legacy] = await pool.execute(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'math_questions' AND COLUMN_NAME = 'knowledge_point'`,
    [config.database],
  )
  if (Number(legacy[0].n) > 0) throw new SchemaMigrationRequiredError()
  await ensureDatabase(pool, db)
  await pool.query(`CREATE TABLE IF NOT EXISTS ${db}.\`study_plans\` (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '${COL.study_plans.id}',
    title VARCHAR(255) NOT NULL COMMENT '${COL.study_plans.title}',
    subject VARCHAR(16) NOT NULL DEFAULT '未指定' COMMENT '${COL.study_plans.subject}',
    target_score SMALLINT UNSIGNED NULL DEFAULT NULL COMMENT '${COL.study_plans.target_score}',
    stage VARCHAR(16) NOT NULL DEFAULT '未指定' COMMENT '${COL.study_plans.stage}',
    plan_content MEDIUMTEXT NOT NULL COMMENT '${COL.study_plans.plan_content}',
    status VARCHAR(16) NOT NULL DEFAULT '草稿' COMMENT '${COL.study_plans.status}',
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '${COL.study_plans.created_at}',
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT '${COL.study_plans.updated_at}',
    CONSTRAINT chk_study_plans_target_score CHECK (target_score IS NULL OR target_score BETWEEN 1 AND 150),
    INDEX idx_study_plans_status (status)
  ) ${OPTIONS} COMMENT='${TABLE.study_plans}'`)
}

/**
 * Statistics references questions, plans and error reasons. Together with
 * math_questions.error_reason_id -> error_reason.id, these foreign keys guard
 * question and statistics links against missing dictionary or question rows.
 */
export async function ensureStudyStatisticsSchema(pool, config) {
  const db = databaseName(config)
  await ensureQuestionSchema(pool, config)
  await ensureStudyPlanSchema(pool, config)
  await pool.query(`CREATE TABLE IF NOT EXISTS ${db}.\`study_statistics\` (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '${COL.study_statistics.id}',
    plan_id BIGINT UNSIGNED NULL COMMENT '${COL.study_statistics.plan_id}',
    question_id BIGINT UNSIGNED NOT NULL COMMENT '${COL.study_statistics.question_id}',
    error_reason_id INT NULL COMMENT '${COL.study_statistics.error_reason_id}',
    note MEDIUMTEXT NULL COMMENT '${COL.study_statistics.note}',
    recorded_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '${COL.study_statistics.recorded_at}',
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT '${COL.study_statistics.updated_at}',
    voided_at DATETIME(3) NULL DEFAULT NULL COMMENT '${COL.study_statistics.voided_at}',
    INDEX idx_study_statistics_plan_recorded (plan_id, recorded_at),
    INDEX idx_study_statistics_question_recorded (question_id, recorded_at),
    INDEX idx_study_statistics_error_reason (error_reason_id),
    INDEX idx_study_statistics_recorded_at (recorded_at),
    CONSTRAINT fk_study_statistics_plan FOREIGN KEY (plan_id) REFERENCES study_plans (id) ON DELETE SET NULL,
    CONSTRAINT fk_study_statistics_question FOREIGN KEY (question_id) REFERENCES math_questions (id) ON DELETE RESTRICT,
    CONSTRAINT fk_study_statistics_error_reason FOREIGN KEY (error_reason_id) REFERENCES error_reason (id) ON DELETE RESTRICT
  ) ${OPTIONS} COMMENT='${TABLE.study_statistics}'`)
}
