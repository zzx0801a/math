// Dedicated opt-in integration checks for migration 003 (isolated scratch schemas only).
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import mysql from 'mysql2/promise'
import { normalizeConfig } from '../prompt.js'
import { createQuestionStore } from '../question-store.js'
import { createStudyPlanStore } from '../study-plan-store.js'
import { createStudyStatisticsStore } from '../study-statistics-store.js'
import { SchemaMigrationRequiredError } from '../storage.js'

const password = '1234', host = '127.0.0.1', port = 3306, user = 'root'
const baseName = `math_test_${process.pid}_${randomBytes(5).toString('hex')}`
const storage = { host, port, user, password }
const legacy = `${baseName}_003`
const full = `\`${legacy}\``
const config = normalizeConfig({ host, port, user, password, database: legacy })
const migration003 = readFileSync(new URL('../migrations/003_knowledge_points.sql', import.meta.url), 'utf8')
const migration002 = readFileSync(new URL('../migrations/002_math_questions_error_reason_fk.sql', import.meta.url), 'utf8')
const migration001 = readFileSync(new URL('../migrations/001_schema_comments.sql', import.meta.url), 'utf8')

let admin
let questions, plans, stats

function runSqlFile(database, sql) {
  const bin = process.env.MYSQL_EXE ?? 'C:\\development\\MySQL Server 9.7\\bin\\mysql.exe'
  const result = spawnSync(bin, ['--protocol=TCP', `--host=${host}`, `--port=${port}`, `--user=${user}`, '--default-character-set=utf8mb4', '--batch', '--raw', database], {
    input: sql, encoding: 'utf8', env: { ...process.env, MYSQL_PWD: password }, timeout: 30_000,
  })
  if (result.error) throw result.error
  return result
}

function sqlFile(database, sql) {
  const result = runSqlFile(database, sql)
  assert.equal(result.status, 0, `mysql migration failed: ${result.stderr}\n${result.stdout}`)
  return result
}

async function rows(sql, args = []) {
  return (await admin.query(sql, args))[0]
}

async function columns(table) {
  return admin.query(`SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA, CHARACTER_SET_NAME, COLLATION_NAME, COLUMN_COMMENT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`, [legacy, table]).then(r => r[0])
}

async function definitionSnapshot(database, tables) {
  const [cols, statsRows, checks, fks, rules] = await Promise.all([
    admin.query(`SELECT TABLE_NAME, ORDINAL_POSITION, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA, CHARACTER_SET_NAME, COLLATION_NAME, COLUMN_COMMENT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION`, [database]),
    admin.query(`SELECT TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX, COLUMN_NAME, NON_UNIQUE, SUB_PART, INDEX_TYPE, COLLATION FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`, [database]),
    admin.query(`SELECT CONSTRAINT_NAME, CHECK_CLAUSE FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ? ORDER BY CONSTRAINT_NAME`, [database]),
    admin.query(`SELECT CONSTRAINT_NAME, TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY CONSTRAINT_NAME`, [database]),
    admin.query(`SELECT CONSTRAINT_NAME, TABLE_NAME, UPDATE_RULE, DELETE_RULE FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ? ORDER BY CONSTRAINT_NAME`, [database]),
  ])
  return { cols: cols[0], stats: statsRows[0], checks: checks[0], fks: fks[0], rules: rules[0] }
}

const LEGACY_TEXT = '交错级数的莱布尼茨判别法与绝对收敛、条件收敛的判定（$p$ 级数）'

test.before(async () => {
  admin = await mysql.createConnection({ ...storage, dateStrings: true })
})

test.after(async () => {
  try {
    for (const store of [questions, plans, stats]) await store?.close().catch(() => {})
    if (admin !== undefined) {
      assert.match(legacy, /^math_test_\d+_[a-f0-9]+_003$/)
      await admin.query(`DROP DATABASE IF EXISTS ${full}`)
    }
  } finally { await admin?.end() }
})

test('migrate 003 builds an actual 0.5.0 fixture: idempotent, preserves rows, exact three links, old index/column retired', async () => {
  await admin.query(`CREATE DATABASE ${full} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`)
  // Seed the four 0.4.1-shaped tables first so migrations 001 (comments) and
  // 002 (error-reason FK) themselves build the actual 0.5.0 schema under test.
  await admin.query(`CREATE TABLE ${full}.\`math_questions\` (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, question MEDIUMTEXT NOT NULL,
    correct_answer MEDIUMTEXT NOT NULL, analysis MEDIUMTEXT NOT NULL, knowledge_point VARCHAR(1024) NOT NULL,
    error_time DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), wrong_answer MEDIUMTEXT NULL,
    error_reason MEDIUMTEXT NULL, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    INDEX idx_math_questions_error_time (error_time), INDEX idx_math_questions_knowledge_point (knowledge_point(255))
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`)
  await admin.query(`CREATE TABLE ${full}.\`error_reason\` (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, reason TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`)
  await admin.query(`CREATE TABLE ${full}.\`study_plans\` (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, title VARCHAR(255) NOT NULL,
    subject VARCHAR(16) NOT NULL DEFAULT '未指定', target_score SMALLINT UNSIGNED NULL DEFAULT NULL,
    stage VARCHAR(16) NOT NULL DEFAULT '未指定', plan_content MEDIUMTEXT NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT '草稿', created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT chk_study_plans_target_score CHECK (target_score IS NULL OR target_score BETWEEN 1 AND 150),
    INDEX idx_study_plans_status (status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`)
  await admin.query(`CREATE TABLE ${full}.\`study_statistics\` (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    plan_id BIGINT UNSIGNED NULL, question_id BIGINT UNSIGNED NOT NULL, error_reason_id INT NULL,
    note MEDIUMTEXT NULL, recorded_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    voided_at DATETIME(3) NULL DEFAULT NULL,
    INDEX idx_study_statistics_plan_recorded (plan_id, recorded_at),
    INDEX idx_study_statistics_question_recorded (question_id, recorded_at),
    INDEX idx_study_statistics_error_reason (error_reason_id),
    INDEX idx_study_statistics_recorded_at (recorded_at),
    CONSTRAINT fk_study_statistics_plan FOREIGN KEY (plan_id) REFERENCES study_plans (id) ON DELETE SET NULL,
    CONSTRAINT fk_study_statistics_question FOREIGN KEY (question_id) REFERENCES math_questions (id) ON DELETE RESTRICT,
    CONSTRAINT fk_study_statistics_error_reason FOREIGN KEY (error_reason_id) REFERENCES error_reason (id) ON DELETE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`)
  for (const sql of [migration001, migration002]) sqlFile(legacy, sql)
  // Use the real 0.5.0 output as the fixed schema fixture, then seed data in it.
  await admin.execute(`INSERT INTO ${full}.error_reason (id, reason) VALUES (1, ?)`, ['迁移前已存在的真实错因。'])
  const questionSql = `INSERT INTO ${full}.math_questions
    (id, question, correct_answer, analysis, knowledge_point, error_time, wrong_answer, error_reason_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  await admin.execute(questionSql, [1, '应保留的先前题目：重音略去，不强行拆成考点。', '答案一', '解析一', '先前已确认的考点（历史文字）', '2026-12-20 08:00:00.123', null, null, '2026-12-20 08:00:00.123', '2026-12-21 08:00:00.123'])
  await admin.execute(questionSql, [2, '判断级数 $\\sum_{n=1}^{\\infty}\\frac{(-1)^n}{\\sqrt n}$ 的敛散性。', '条件收敛。', '完整解析：莱布尼茨判别法 + p 级数。', LEGACY_TEXT, '2026-12-23 19:57:06.583', '错把通项趋于 0 当成绝对收敛。', 1, '2026-12-23 19:57:06.583', '2026-12-23 19:57:06.583'])
  await admin.execute(questionSql, [7, '另一道有考点但非待迁移题。', '答案七', '解析七', '另一考点', '2026-12-24 09:00:00.000', null, null, '2026-12-24 09:00:00.000', '2026-12-24 09:00:00.000'])
  await admin.execute(`ALTER TABLE ${full}.math_questions AUTO_INCREMENT = 100`)
  await admin.execute(`INSERT INTO ${full}.error_reason (id, reason) VALUES (20, '保留的无关错因')`)
  await admin.query(`INSERT INTO ${full}.study_plans (id,title,subject,target_score,stage,plan_content,status) VALUES (50,'保留计划','数学二',110,'强化','不重建，只迁移考点。','进行中')`)
  await admin.query(`INSERT INTO ${full}.study_statistics (id,plan_id,question_id,error_reason_id,note,recorded_at,updated_at,voided_at) VALUES
    (60,50,2,1,'保留的学习记录','2026-12-22 10:00:00.000','2026-12-22 10:00:00.000',NULL),
    (61,NULL,2,NULL,'保留作废记录','2026-12-22 11:00:00.000','2026-12-22 11:00:00.000','2026-12-22 11:30:00.000')`)

  const beforeTables = ['error_reason', 'math_questions', 'study_plans', 'study_statistics']
  const beforeDefs = await definitionSnapshot(legacy, beforeTables)
  const beforeRows = await rows(`SELECT * FROM ${full}.math_questions ORDER BY id`)
  const beforeReasons = await rows(`SELECT * FROM ${full}.error_reason ORDER BY id`)
  const beforePlans = await rows(`SELECT * FROM ${full}.study_plans ORDER BY id`)
  const beforeStats = await rows(`SELECT * FROM ${full}.study_statistics ORDER BY id`)

  // Refuse before creating extra objects. All three store entry points guard the retired layout.
  questions = createQuestionStore(config)
  await assert.rejects(() => questions.saveQuestion({ question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: ['k'] }), /003_knowledge_points/)
  await assert.rejects(() => questions.listKnowledgePoints({}), /003_knowledge_points/)
  const guardPlans = createStudyPlanStore(config), guardStats = createStudyStatisticsStore(config)
  try {
    await assert.rejects(() => guardPlans.ensureSchema(), /003_knowledge_points/)
    await assert.rejects(() => guardStats.ensureSchema(), /003_knowledge_points/)
  } finally { await guardPlans.close(); await guardStats.close() }

  // Other legacy text means the script must stop and keep old storage intact.
  const unknown = runSqlFile(legacy, migration003)
  assert.notEqual(unknown.status, 0)
  assert.match(`${unknown.stderr}\n${unknown.stdout}`, /unregistered legacy knowledge_point/i)
  const afterFirstFailure = await definitionSnapshot(legacy, [...beforeTables, 'knowledge_points', 'question_knowledge_points'])
  assert.deepEqual(afterFirstFailure.cols.filter(c => !['knowledge_points', 'question_knowledge_points'].includes(c.TABLE_NAME)), beforeDefs.cols, 'existing columns intact (modulo comments metadata)')
  assert.deepEqual(await rows(`SELECT * FROM ${full}.math_questions ORDER BY id`), beforeRows)
  assert.equal((await columns('math_questions')).some(c => c.COLUMN_NAME === 'knowledge_point'), true)
  assert.equal((await rows(`SELECT COUNT(*) AS n FROM ${full}.question_knowledge_points`))[0].n, 0)

  // Remove the unregistered fixture rows/tests only in this scratch schema, leaving
  // the approved id=2 row and real metadata. Now rerun the exact same migration.
  await admin.query(`DELETE FROM ${full}.math_questions WHERE id IN (1, 7)`)
  const result = sqlFile(legacy, migration003)
  assert.match(result.stdout, /complete/i)
  const afterTables = (await rows(`SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`, [legacy])).map(r => r.TABLE_NAME)
  assert.deepEqual(afterTables, ['error_reason', 'knowledge_points', 'math_questions', 'question_knowledge_points', 'study_plans', 'study_statistics'])
  const finalCols = await columns('math_questions')
  assert.deepEqual(finalCols.map(c => c.COLUMN_NAME), ['id', 'question', 'correct_answer', 'analysis', 'error_time', 'wrong_answer', 'error_reason_id', 'created_at', 'updated_at'])
  assert.equal((await rows(`SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'math_questions' AND INDEX_NAME = 'idx_math_questions_knowledge_point'`, [legacy]))[0].n, 0)
  const migratedQuestion = (await rows(`SELECT * FROM ${full}.math_questions WHERE id = 2`))[0]
  const { knowledge_point: _, ...originalWithoutText } = beforeRows.find(row => row.id === 2)
  assert.deepEqual(migratedQuestion, originalWithoutText, 'only the retired text column disappears from the approved row')
  assert.deepEqual(await rows(`SELECT * FROM ${full}.error_reason ORDER BY id`), beforeReasons)
  assert.deepEqual(await rows(`SELECT * FROM ${full}.study_plans ORDER BY id`), beforePlans)
  assert.deepEqual(await rows(`SELECT * FROM ${full}.study_statistics ORDER BY id`), beforeStats)
  const points = await rows(`SELECT id, name FROM ${full}.knowledge_points ORDER BY id`)
  assert.deepEqual(points.map(p => p.name), ['莱布尼茨判别法', '绝对收敛与条件收敛', 'p 级数的敛散性'])
  const links = await rows(`SELECT q.question_id AS id, k.name FROM ${full}.question_knowledge_points q JOIN ${full}.knowledge_points k ON k.id = q.knowledge_point_id ORDER BY k.id`)
  assert.equal(links.length, 3)
  assert.ok(links.every(row => row.id === 2))
  assert.deepEqual(links.map(row => row.name), points.map(p => p.name))
  const newKpCols = await columns('knowledge_points'), newLinkCols = await columns('question_knowledge_points')
  assert.deepEqual(newKpCols.map(c => [c.COLUMN_NAME, c.COLUMN_TYPE, c.IS_NULLABLE, c.COLUMN_COMMENT]), [['id', 'int unsigned', 'NO', '考点 ID，自增主键'], ['name', 'varchar(255)', 'NO', '规范考点名称，唯一']])
  assert.deepEqual(newLinkCols.map(c => [c.COLUMN_NAME, c.COLUMN_TYPE, c.IS_NULLABLE, c.COLUMN_COMMENT]), [['question_id', 'bigint unsigned', 'NO', '关联的错题 ID'], ['knowledge_point_id', 'int unsigned', 'NO', '关联的考点 ID']])
  const rules = beforeDefs.rules
  const afterRules = (await definitionSnapshot(legacy, afterTables)).rules
  assert.ok(rules.every(old => afterRules.some(now => JSON.stringify(now) === JSON.stringify(old))))
  const deletedBefore = beforeDefs.cols.filter(c => c.TABLE_NAME === 'math_questions')
  const afterCols = (await definitionSnapshot(legacy, afterTables)).cols
  // Existing columns/tables survive with identical SQL metadata, other than table comment/create-time metadata of math_questions being rewritten by ALTER.
  for (const old of deletedBefore.filter(c => c.COLUMN_NAME !== 'knowledge_point')) {
    const actual = afterCols.find(c => c.TABLE_NAME === old.TABLE_NAME && c.COLUMN_NAME === old.COLUMN_NAME)
    assert.equal(actual.COLUMN_TYPE, old.COLUMN_TYPE)
    assert.equal(actual.IS_NULLABLE, old.IS_NULLABLE)
    assert.equal(actual.COLUMN_DEFAULT, old.COLUMN_DEFAULT)
    assert.equal(actual.EXTRA, old.EXTRA)
    assert.equal(actual.CHARACTER_SET_NAME, old.CHARACTER_SET_NAME)
    assert.equal(actual.COLLATION_NAME, old.COLLATION_NAME)
    assert.equal(actual.COLUMN_COMMENT, old.COLUMN_COMMENT)
  }
  // Second run is a no-op and does not touch existing comments, rows, IDs, or schema.
  const id2Before = await rows(`SELECT * FROM ${full}.math_questions WHERE id = 2`)
  const second = sqlFile(legacy, migration003)
  assert.match(second.stdout, /already complete/i)
  assert.deepEqual(await rows(`SELECT * FROM ${full}.math_questions`), id2Before)
  assert.deepEqual(await rows(`SELECT * FROM ${full}.knowledge_points ORDER BY id`), points)
  assert.equal((await definitionSnapshot(legacy, afterTables)).cols.length, afterCols.length)
  // The new store now works on the migrated schema with no reset of existing rows.
  const updated = await questions.updateQuestion({ id: 2, knowledgePoints: ['莱布尼茨判别法', 'p 级数的敛散性'] })
  assert.deepEqual(updated.knowledgePoints, [points[0], points[2]])
  assert.ok((await questions.listKnowledgePoints({ query: '判别法' })).total >= 1)
})

test('transaction rollback and concurrent dictionary reuse: no orphan questions/links on failures', async () => {
  // Use a fresh schema via the public DDL path.
  const freshName = `${baseName}_fresh`, fresh = `\`${freshName}\``
  const freshConfig = { ...config, database: freshName }
  const q = createQuestionStore(freshConfig), p = createStudyPlanStore(freshConfig), s = createStudyStatisticsStore(freshConfig)
  await admin.query(`CREATE DATABASE ${fresh} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`)
  try {
    await q.ensureSchema(); await p.ensureSchema(); await s.ensureSchema()
    const base = { question: '事务失败题', correctAnswer: 'a', analysis: 'p', knowledgePoints: ['既有知识点A', '新知识点B'] }
    const ok = await q.saveQuestion(base)
    assert.equal(ok.knowledgePoints.length, 2)
    const before = {
      q: (await admin.query(`SELECT * FROM ${fresh}.math_questions ORDER BY id`))[0],
      kp: (await admin.query(`SELECT * FROM ${fresh}.knowledge_points ORDER BY id`))[0],
      links: (await admin.query(`SELECT * FROM ${fresh}.question_knowledge_points ORDER BY question_id, knowledge_point_id`))[0],
    }
    await admin.query(`CREATE TRIGGER ${fresh}.\`trg_fail_point_insert\` BEFORE INSERT ON ${fresh}.\`knowledge_points\` FOR EACH ROW
      BEGIN IF NEW.name = '触发新增考点失败' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'induced point insert failure'; END IF; END`)
    try {
      await assert.rejects(() => q.saveQuestion({ ...base, question: '回滚新增题', knowledgePoints: ['既有知识点A', '触发新增考点失败'] }), /错题写入失败/)
      // Existing failed dict insert is before q2 insertion; also inject link failure on q1 update.
      await admin.query(`DROP TRIGGER ${fresh}.\`trg_fail_point_insert\``)
      await admin.query(`CREATE TRIGGER ${fresh}.\`trg_fail_qkp_link\` BEFORE INSERT ON ${fresh}.\`question_knowledge_points\` FOR EACH ROW
        BEGIN IF NEW.knowledge_point_id = (SELECT id FROM ${fresh}.\`knowledge_points\` WHERE name = '新知识点B') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'induced link insert failure'; END IF; END`)
      await assert.rejects(() => q.updateQuestion({ id: ok.id, question: '应该回滚', knowledgePoints: ['既有知识点A', '新知识点B', '新知识点C'] }), /错题更新失败/)
    } finally {
      await admin.query(`DROP TRIGGER IF EXISTS ${fresh}.\`trg_fail_point_insert\``)
      await admin.query(`DROP TRIGGER IF EXISTS ${fresh}.\`trg_fail_qkp_link\``)
    }
    assert.deepEqual((await admin.query(`SELECT * FROM ${fresh}.math_questions ORDER BY id`))[0], before.q)
    assert.deepEqual((await admin.query(`SELECT * FROM ${fresh}.knowledge_points ORDER BY id`))[0].filter(k => k.id <= ok.knowledgePoints.at(-1).id), before.kp)
    assert.deepEqual((await admin.query(`SELECT * FROM ${fresh}.question_knowledge_points ORDER BY question_id, knowledge_point_id`))[0], before.links)
    assert.equal((await admin.query(`SELECT COUNT(*) AS n FROM ${fresh}.knowledge_points WHERE name = '触发新增考点失败'`))[0][0].n, 0)
    assert.equal((await admin.query(`SELECT COUNT(*) AS n FROM ${fresh}.math_questions WHERE question = '回滚新增题'`))[0][0].n, 0)

    // Concurrent first insertion of the same new canonical names in opposite orders.
    const pairs = Array.from({ length: 4 }, (_, i) => [`并发新考点A${i}`, `并发新考点B${i}`])
    const submissions = pairs.flatMap(set => [
      q.saveQuestion({ ...base, question: `并发写${set[0]}`, knowledgePoints: set }),
      q.saveQuestion({ ...base, question: `并发写${set[1]}`, knowledgePoints: [...set].reverse() }),
    ])
    const results = await Promise.all(submissions)
    assert.equal(results.length, 8)
    for (const result of results) assert.equal(result.knowledgePoints.length, 2)
    for (const [a, b] of pairs) {
      const dbRows = (await admin.query(`SELECT id, name FROM ${fresh}.knowledge_points WHERE name IN (?, ?) ORDER BY id`, [a, b]))[0]
      assert.equal(dbRows.length, 2)
      assert.equal((await admin.query(`SELECT COUNT(*) AS n FROM ${fresh}.knowledge_points WHERE name = ?`, [a]))[0][0].n, 1)
      assert.equal((await admin.query(`SELECT COUNT(*) AS n FROM ${fresh}.knowledge_points WHERE name = ?`, [b]))[0][0].n, 1)
    }
    // Concurrent update of the same question's two fields and different sets must never lose its knowledge-point links.
    const c1 = await q.saveQuestion({ ...base, question: '并发更新同一道题', knowledgePoints: ['旧考点A'] })
    const c2 = await q.saveQuestion({ ...base, question: '并发更新第二道题', knowledgePoints: ['旧考点A'] })
    const sets = [['并发集合A', '并发集合B'], ['并发集合B', '并发集合C'], ['并发集合A', '并发集合C'], ['并发集合D']]
    const updates = await Promise.allSettled(sets.map((set, i) => q.updateQuestion({ id: c1.id, knowledgePoints: set, analysis: `并发解析${i}` })))
    const rejected = updates.filter(r => r.status === 'rejected')
    for (const failure of rejected) assert.match(String(failure.reason?.message), /死锁|Deadlock|锁等待|Lock wait|错题更新失败|ER_LOCK_DEADLOCK|ER_LOCK_WAIT_TIMEOUT/i)
    const storedLinks = (await admin.query(`SELECT k.name FROM ${fresh}.question_knowledge_points qkp JOIN ${fresh}.knowledge_points k ON k.id = qkp.knowledge_point_id WHERE qkp.question_id = ? ORDER BY k.id`, [c1.id]))[0].map(r => r.name)
    assert.ok(storedLinks.length >= 1, 'a successful update leaves a nonempty, complete set')
    assert.ok(sets.some(set => [...set].sort().join('|') === [...storedLinks].sort().join('|')), 'stored links equal one whole submitted set, never a partial mix')
    // Another independent question keeps its own set after concurrent edits to the first.
    assert.deepEqual((await admin.query(`SELECT k.name FROM ${fresh}.question_knowledge_points qkp JOIN ${fresh}.knowledge_points k ON k.id = qkp.knowledge_point_id WHERE qkp.question_id = ?`, [c2.id]))[0].map(r => r.name), ['旧考点A'])
    console.log(`concurrent same-question updates: success=${updates.length - rejected.length}, rejected=${rejected.length}, final=${storedLinks.join(',')}`)
    await q.close(); await p.close(); await s.close()
  } finally {
    await q.close().catch(() => {}); await p.close().catch(() => {}); await s.close().catch(() => {})
    await admin.query(`DROP DATABASE IF EXISTS ${fresh}`)
  }
})
