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
  await assert.rejects(() => questions.saveQuestion({ question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: [1] }), /003_knowledge_points/)
  await assert.rejects(() => questions.listKnowledgePoints({}), /003_knowledge_points/)
  await assert.rejects(() => questions.createKnowledgePoint({ name: '不应新建' }), /003_knowledge_points/)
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
  // 0.7.0 uses the migrated schema without changes: save/update link existing
  // IDs and never insert dictionary rows. Explicit create is the only writer.
  const beforeUpdate = await rows(`SELECT * FROM ${full}.math_questions WHERE id = 2`)
  await assert.rejects(() => questions.updateQuestion({ id: 2, knowledgePoints: [1, 999999], wrongAnswer: '禁止部分写入', errorReason: '禁止部分写入' }), /不存在于 knowledge_points/)
  assert.deepEqual(await rows(`SELECT * FROM ${full}.math_questions WHERE id = 2`), beforeUpdate)
  const updated = await questions.updateQuestion({ id: 2, knowledgePoints: [points[2].id, points[0].id, points[2].id] })
  assert.deepEqual(updated.knowledgePoints, [points[0], points[2]])
  assert.deepEqual(await rows(`SELECT * FROM ${full}.knowledge_points ORDER BY id`), points, 'update neither adds nor removes dictionary rows')
  assert.deepEqual(await rows(`SELECT knowledge_point_id FROM ${full}.question_knowledge_points ORDER BY knowledge_point_id`), [{ knowledge_point_id: 1 }, { knowledge_point_id: 3 }])
  const afterUpdate = await rows(`SELECT * FROM ${full}.math_questions WHERE id = 2`)
  assert.notEqual(afterUpdate[0].updated_at, beforeUpdate[0].updated_at, 'a real link replacement refreshes updated_at')
  assert.equal(afterUpdate[0].error_time, beforeUpdate[0].error_time)
  const added = await questions.createKnowledgePoint({ name: '变限积分求导' })
  assert.equal(added.created, true)
  assert.ok(Number.isSafeInteger(added.knowledgePoint.id) && added.knowledgePoint.id > points[2].id)
  const dictionary = [...points, added.knowledgePoint]
  const repeated = await questions.createKnowledgePoint({ name: ' 变限积分求导 ' })
  assert.equal(repeated.created, false)
  assert.deepEqual(repeated.knowledgePoint, added.knowledgePoint)
  const listed = await questions.listKnowledgePoints({ limit: 2, offset: 0 })
  assert.deepEqual(listed.knowledgePoints, dictionary.slice(0, 2))
  assert.equal(listed.total, dictionary.length)
  assert.equal(listed.count, 2)
  assert.equal(listed.nextOffset, 2)
  assert.equal(listed.hasMore, true)
  const listedNext = await questions.listKnowledgePoints({ limit: 2, offset: listed.nextOffset })
  assert.deepEqual(listedNext.knowledgePoints, dictionary.slice(2))
  if (dictionary.length > 4) {
    assert.equal(listedNext.hasMore, true)
    assert.equal(listedNext.nextOffset, 4)
    const listedLast = await questions.listKnowledgePoints({ limit: 2, offset: listedNext.nextOffset })
    assert.deepEqual(listedLast.knowledgePoints, dictionary.slice(4))
    assert.equal(listedLast.hasMore, false)
    assert.equal(listedLast.nextOffset, null)
  } else {
    assert.equal(listedNext.hasMore, false)
    assert.equal(listedNext.nextOffset, null)
  }
  // The existing question's row retains its text and time; explicit creation
  // has no automatic question association. New saving references the created ID and 1.
  assert.deepEqual(await rows(`SELECT * FROM ${full}.math_questions WHERE id = 2`), afterUpdate, 'explicit creation does not automatically associate the point with any question')
  assert.deepEqual(await rows(`SELECT * FROM ${full}.question_knowledge_points ORDER BY question_id, knowledge_point_id`), [{ question_id: 2, knowledge_point_id: 1 }, { question_id: 2, knowledge_point_id: 3 }])
  const saved = await questions.saveQuestion({ question: '迁移后新保存题', correctAnswer: '答案', analysis: '解析', knowledgePoints: [added.knowledgePoint.id, 1, added.knowledgePoint.id] })
  assert.deepEqual(saved.knowledgePoints, [points[0], added.knowledgePoint])
  assert.equal((await rows(`SELECT COUNT(*) AS n FROM ${full}.knowledge_points`))[0].n, dictionary.length)
})

test('explicit creation concurrency, transaction rollback and concurrent ID-only save/update: no orphan rows or mixed links', async () => {
  // Use a fresh schema via the public DDL path.
  const freshName = `${baseName}_fresh`, fresh = `\`${freshName}\``
  const freshConfig = { ...config, database: freshName }
  const q = createQuestionStore(freshConfig), p = createStudyPlanStore(freshConfig), s = createStudyStatisticsStore(freshConfig)
  await admin.query(`CREATE DATABASE ${fresh} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`)
  try {
    await q.ensureSchema(); await p.ensureSchema(); await s.ensureSchema()
    const pointA = (await q.createKnowledgePoint({ name: '既有知识点A' })).knowledgePoint
    const pointB = (await q.createKnowledgePoint({ name: '既有知识点B' })).knowledgePoint
    const pointC = (await q.createKnowledgePoint({ name: '既有知识点C' })).knowledgePoint
    assert.deepEqual([pointA.id, pointB.id, pointC.id], [1, 2, 3])
    await assert.rejects(() => q.saveQuestion({ question: '未知考点ID不写题', correctAnswer: 'a', analysis: 'p', knowledgePoints: [pointA.id, 2_000_000_000], wrongAnswer: '错', errorReason: '不应自动建立该错因' }), /不存在于 knowledge_points/)
    assert.equal((await admin.query(`SELECT COUNT(*) AS n FROM ${fresh}.error_reason WHERE reason = '不应自动建立该错因'`))[0][0].n, 0)
    const base = { question: '事务失败题', correctAnswer: 'a', analysis: 'p', knowledgePoints: [pointA.id, pointB.id, pointA.id] }
    await q.ensureSchema()
    assert.equal((await admin.query(`SELECT COUNT(*) AS n FROM ${fresh}.knowledge_points`))[0][0].n, 3)
    const ok = await q.saveQuestion(base)
    assert.equal(ok.knowledgePoints.length, 2)
    assert.deepEqual(ok.knowledgePoints, [pointA, pointB])
    const before = {
      q: (await admin.query(`SELECT * FROM ${fresh}.math_questions ORDER BY id`))[0],
      kp: (await admin.query(`SELECT * FROM ${fresh}.knowledge_points ORDER BY id`))[0],
      links: (await admin.query(`SELECT * FROM ${fresh}.question_knowledge_points ORDER BY question_id, knowledge_point_id`))[0],
    }
    await admin.query(`CREATE TRIGGER ${fresh}.\`trg_fail_point_insert\` BEFORE INSERT ON ${fresh}.\`knowledge_points\` FOR EACH ROW
      BEGIN IF NEW.name = '触发新增考点失败' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'induced point insert failure'; END IF; END`)
    try {
      await assert.rejects(() => q.createKnowledgePoint({ name: '触发新增考点失败' }), /考点字典创建失败.*induced point insert failure/)
      assert.deepEqual((await admin.query(`SELECT * FROM ${fresh}.knowledge_points ORDER BY id`))[0], before.kp)
      await admin.query(`DROP TRIGGER ${fresh}.\`trg_fail_point_insert\``)
      await admin.query(`CREATE TRIGGER ${fresh}.\`trg_fail_qkp_link\` BEFORE INSERT ON ${fresh}.\`question_knowledge_points\` FOR EACH ROW
        BEGIN IF NEW.knowledge_point_id = 3 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'induced link insert failure'; END IF; END`)
      // The first two links are already inserted when the third fails. The new
      // question, its links and a newly parsed error-reason row must all roll back.
      await assert.rejects(() => q.saveQuestion({ ...base, question: '回滚新增题', knowledgePoints: [1, 2, 3], wrongAnswer: '错', errorReason: 'FORCE_DICTIONARY_FAILURE' }), /错题写入失败/)
      // Updating deletes both old links first, then inserts 1 successfully and
      // fails on 3. Question text, error reason and both original links restore.
      await assert.rejects(() => q.updateQuestion({ id: ok.id, question: '应该回滚', analysis: '也不能变', knowledgePoints: [1, 3], wrongAnswer: '错', errorReason: 'FORCE_DICTIONARY_FAILURE' }), /错题更新失败/)
    } finally {
      await admin.query(`DROP TRIGGER IF EXISTS ${fresh}.\`trg_fail_point_insert\``)
      await admin.query(`DROP TRIGGER IF EXISTS ${fresh}.\`trg_fail_qkp_link\``)
    }
    assert.deepEqual((await admin.query(`SELECT * FROM ${fresh}.math_questions ORDER BY id`))[0], before.q)
    assert.deepEqual((await admin.query(`SELECT * FROM ${fresh}.knowledge_points ORDER BY id`))[0], before.kp)
    assert.deepEqual((await admin.query(`SELECT * FROM ${fresh}.question_knowledge_points ORDER BY question_id, knowledge_point_id`))[0], before.links)
    assert.equal((await admin.query(`SELECT COUNT(*) AS n FROM ${fresh}.knowledge_points WHERE name = '触发新增考点失败'`))[0][0].n, 0)
    assert.equal((await admin.query(`SELECT COUNT(*) AS n FROM ${fresh}.math_questions WHERE question = '回滚新增题'`))[0][0].n, 0)
    assert.equal((await admin.query(`SELECT COUNT(*) AS n FROM ${fresh}.error_reason WHERE reason = 'FORCE_DICTIONARY_FAILURE'`))[0][0].n, 0)

    // Only explicit creation adds names. Concurrent attempts with the same name
    // (including collation-equivalent spelling) resolve to one canonical row.
    const names = Array.from({ length: 4 }, (_, i) => `并发新建规范考点${String.fromCharCode(65 + i)}`)
    const creations = names.flatMap(name => [
      q.createKnowledgePoint({ name }),
      q.createKnowledgePoint({ name: `  ${name}  ` }),
      q.createKnowledgePoint({ name: name.toLowerCase() }),
    ])
    const created = await Promise.all(creations)
    assert.equal(created.length, 12)
    for (const [i, name] of names.entries()) {
      const group = created.slice(i * 3, i * 3 + 3)
      assert.equal(group.filter(result => result.created === true).length, 1, `exactly one actual INSERT for ${name}`)
      assert.equal(group.every(result => result.knowledgePoint.id === group[0].knowledgePoint.id && result.knowledgePoint.name === name), true)
      const dbRows = (await admin.query(`SELECT id, name FROM ${fresh}.knowledge_points WHERE id = ?`, [group[0].knowledgePoint.id]))[0]
      assert.deepEqual(dbRows, [{ id: group[0].knowledgePoint.id, name }])
      assert.equal((await admin.query(`SELECT COUNT(*) AS n FROM ${fresh}.knowledge_points WHERE name = ?`, [name]))[0][0].n, 1)
    }
    const dictionaryIds = [1, 2, 3, ...created.filter(result => result.created).map(result => result.knowledgePoint.id)].sort((a, b) => a - b)
    const dictionaryCount = (await admin.query(`SELECT COUNT(*) AS n FROM ${fresh}.knowledge_points`))[0][0].n
    assert.equal(dictionaryCount, 7)
    // Concurrent saves with different orderings/repetitions of existing IDs.
    // They must share canonical dictionary rows without adding any, and each
    // new question must receive its complete set once.
    const saves = await Promise.all(Array.from({ length: 10 }, (_, i) => {
      const chosen = dictionaryIds.filter((_, j) => (i + j) % 3 !== 0)
      return q.saveQuestion({ question: `并发保存已有ID题${i}`, correctAnswer: 'a', analysis: `并发保存解析${i}`, knowledgePoints: [...chosen, chosen[0]].reverse() })
    }))
    assert.equal(saves.length, 10)
    assert.equal(new Set(saves.map(result => result.id)).size, 10)
    for (const [i, saved] of saves.entries()) {
      const chosen = dictionaryIds.filter((_, j) => (i + j) % 3 !== 0)
      assert.deepEqual(saved.knowledgePoints.map(point => point.id), chosen)
      assert.deepEqual((await admin.query(`SELECT knowledge_point_id FROM ${fresh}.question_knowledge_points WHERE question_id = ? ORDER BY knowledge_point_id`, [saved.id]))[0].map(r => r.knowledge_point_id), chosen)
    }
    assert.equal((await admin.query(`SELECT COUNT(*) AS n FROM ${fresh}.knowledge_points`))[0][0].n, dictionaryCount, 'concurrent saves never insert dictionary rows')
    // Concurrent updates of the same question must serialize on its row lock;
    // final analysis and final links come from the same update (no lost/torn set).
    const c1 = await q.saveQuestion({ ...base, question: '并发更新同一道题', knowledgePoints: [pointA.id] })
    const c2 = await q.saveQuestion({ ...base, question: '并发更新第二道题', knowledgePoints: [pointA.id] })
    const setPositions = [
      [1, 2], [2, 3], [1, 3], [4, 5, 6], [5, 7], [2, 4, 7], [1, 6, 7], [3, 4],
    ]
    // Concurrent explicit creates may consume auto_increment IDs on duplicate
    // attempts; use the IDs actually stored for the created canonical rows.
    const sets = setPositions.map(positions => positions.map(position => dictionaryIds[position - 1]))
    const updates = await Promise.allSettled(sets.map((set, i) => q.updateQuestion({ id: c1.id, knowledgePoints: set, analysis: `并发解析${i}` })))
    const rejected = updates.filter(r => r.status === 'rejected')
    for (const failure of rejected) assert.match(String(failure.reason?.message), /死锁|Deadlock|锁等待|Lock wait|错题更新失败|ER_LOCK_DEADLOCK|ER_LOCK_WAIT_TIMEOUT/i)
    for (const [i, outcome] of updates.entries()) {
      if (outcome.status === 'fulfilled') assert.deepEqual(outcome.value.knowledgePoints.map(point => point.id), sets[i], `successful update ${i} returned its own complete set`)
    }
    const finalQuestion = (await admin.query(`SELECT question, analysis, updated_at, error_time, error_reason_id FROM ${fresh}.math_questions WHERE id = ?`, [c1.id]))[0][0]
    const storedLinks = (await admin.query(`SELECT knowledge_point_id FROM ${fresh}.question_knowledge_points WHERE question_id = ? ORDER BY knowledge_point_id`, [c1.id]))[0].map(r => r.knowledge_point_id)
    const finalIndex = Number(finalQuestion.analysis.replace('并发解析', ''))
    assert.equal(Number.isInteger(finalIndex), true)
    assert.deepEqual(storedLinks, sets[finalIndex], 'the last committed analysis is paired with its complete submitted set, never a mix or empty')
    assert.deepEqual(updates[finalIndex].value.knowledgePoints.map(point => point.id), storedLinks)
    assert.equal(await admin.query(`SELECT COUNT(*) AS n FROM ${fresh}.knowledge_points`).then(([r]) => r[0].n), dictionaryCount)
    // Another independent question keeps its own set after concurrent edits to the first.
    assert.deepEqual((await admin.query(`SELECT knowledge_point_id FROM ${fresh}.question_knowledge_points WHERE question_id = ?`, [c2.id]))[0].map(r => r.knowledge_point_id), [1])
    console.log(`concurrent same-question updates: success=${updates.length - rejected.length}, rejected=${rejected.length}, final=${finalIndex} => IDs ${storedLinks.join(',')}`)
    await q.close(); await p.close(); await s.close()
  } finally {
    await q.close().catch(() => {}); await p.close().catch(() => {}); await s.close().catch(() => {})
    await admin.query(`DROP DATABASE IF EXISTS ${fresh}`)
  }
})
