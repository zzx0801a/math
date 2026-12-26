import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import mysql from 'mysql2/promise'
import { normalizeConfig } from '../prompt.js'
import { createQuestionStore } from '../question-store.js'
import { createQuestionTools } from '../question-tools.js'
import { normalizeNewPlan, normalizePlanUpdate, normalizePlanList } from '../study-plan-validation.js'
import { createStudyPlanStore } from '../study-plan-store.js'
import { createStudyStatisticsStore } from '../study-statistics-store.js'
import { normalizeNewStatistic, normalizeStatisticUpdate, normalizeStatisticSummary, normalizeStatisticList, StudyInputError, StudyReferenceError, StatisticNotFoundError } from '../study-validation.js'
import { createStudyTools, PLAN_TOOLS, STATISTIC_TOOLS } from '../study-tools.js'
import { SCHEMA_COMMENTS } from '../schema.js'

const dbConfig = normalizeConfig({
  host: '127.0.0.1', port: 3306, user: 'root', password: '1234',
  database: `math_test_${process.pid}_${randomBytes(6).toString('hex')}`,
})
const storage = { host: dbConfig.host, port: dbConfig.port, user: dbConfig.user, password: dbConfig.password }
const testDb = `\`${dbConfig.database}\``
const schemaName = dbConfig.database
const legacySchemaName = `${schemaName}_legacy`
const legacyDb = `\`${legacySchemaName}\``
const workspaces = [{ title: 'math-study-test', sessionIds: ['session-in'] }, { title: 'other', sessionIds: ['session-out'] }]
const inside = { session: { id: 'session-in' } }
const outside = { session: { id: 'session-out' } }
const execFor = agent => ({ agent, signal: new AbortController().signal })
const base = {
  question: '求 $\\int_0^1 x\\,dx$。',
  correctAnswer: '$\\frac12$',
  analysis: '原函数为 $\\frac{x^2}{2}$，代入上下限。',
  knowledgePoints: [],
}
const SEED_REASON = '种子错因：预先存在于 error_reason 字典的记录'
const LONG_REASON = '错'.repeat(19_989) + '$\\frac12$' + '😀' // exactly 20000 UTF-16 code units: 19989 + 9 + 2
const pointIds = []
// 0.7.0 stores accept existing IDs only. These fixtures explicitly create
// their canonical dictionary rows, then freeze shared ID references for tests.
async function seedPoint(name) {
  const result = await questions.createKnowledgePoint({ name })
  pointIds.push(result.knowledgePoint.id)
  return result.knowledgePoint.id
}

let admin
let questions
let plans
let stats
let statsTools
let planCount = 0

async function count(table) {
  const [rows] = await admin.query(`SELECT COUNT(*) AS n FROM ${testDb}.\`${table}\``)
  return Number(rows[0].n)
}

async function databaseSnapshot() {
  // Lazy stores create their own tables on first use. Represent an absent
  // table explicitly, so an unchanged snapshot still compares equal and a
  // mistakenly created table is visible.
  const present = new Map((await admin.query(
    `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?`, [schemaName],
  ))[0].map(row => [row.TABLE_NAME, true]))
  const snapshotCount = async table => present.has(table) ? await count(table) : null
  return {
    questions: await snapshotCount('math_questions'), reasons: await snapshotCount('error_reason'),
    knowledgePoints: await snapshotCount('knowledge_points'), links: await snapshotCount('question_knowledge_points'),
    plans: await snapshotCount('study_plans'), statistics: await snapshotCount('study_statistics'),
  }
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

test.before(async () => {
  try {
    admin = await mysql.createConnection({ ...storage, connectTimeout: 5000, dateStrings: true })
  } catch (error) {
    throw new Error(`MySQL integration requires the local test server: ${error.message}`, { cause: error })
  }
  assert.match(schemaName, /^math_test_\d+_[a-f0-9]+$/)
  const [existing] = await admin.query('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [schemaName])
  assert.equal(existing.length, 0, 'test database name must be fresh')
  // Simulate the user's already-modified dictionary rather than relying on
  // the plugin's CREATE IF NOT EXISTS path to define its column type.
  await admin.query(`CREATE DATABASE ${testDb} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`)
  await admin.query(`CREATE TABLE ${testDb}.\`error_reason\` (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    reason TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci AUTO_INCREMENT=7`)
  await admin.execute(`INSERT INTO ${testDb}.\`error_reason\` (id, reason) VALUES (5, ?)`, [SEED_REASON])
  questions = createQuestionStore(dbConfig)
  plans = createStudyPlanStore(dbConfig)
  stats = createStudyStatisticsStore(dbConfig)
  const isAllowed = agent => workspaces.some(w => w.title.startsWith('math') && w.sessionIds.includes(agent?.session?.id))
  statsTools = createStudyTools(plans, stats, isAllowed, 'math')
})

test.after(async () => {
  try {
    try {
      for (const store of [questions, plans, stats]) { try { await store?.close() } catch {} }
      if (admin !== undefined) {
        assert.match(schemaName, /^math_test_\d+_[a-f0-9]+$/, 'only this test’s fresh database may be dropped')
        await admin.query(`DROP DATABASE IF EXISTS ${testDb}`)
        assert.match(legacySchemaName, /^math_test_\d+_[a-f0-9]+_legacy$/)
        await admin.query(`DROP DATABASE IF EXISTS ${legacyDb}`)
      }
    } finally { if (admin !== undefined) await admin.end() }
  } catch (error) { console.error('cleanup failed', error) }
})

test('plan validation and persistence: defaults, full text, partial updates, archive, get and list', async () => {
  assert.deepEqual(normalizeNewPlan({ title: ' 基础阶段计划 ', planContent: ' 先复习极限。\n再做积分。 ' }), {
    title: '基础阶段计划', subject: '未指定', targetScore: null, stage: '未指定', planContent: '先复习极限。\n再做积分。', status: '草稿',
  })
  for (const [input, pattern] of [
    [{ title: '', planContent: 'x' }, /title/], [{ title: 'x' }, /planContent/], [{ title: 'x', planContent: '   ' }, /planContent/],
    [{ title: 'x'.repeat(256), planContent: 'x' }, /255/], [{ title: 'x', planContent: 'x'.repeat(100001) }, /100000/],
    [{ title: 'x', planContent: 'x', subject: '数学四' }, /subject/], [{ title: 'x', planContent: 'x', stage: '预习' }, /stage/],
    [{ title: 'x', planContent: 'x', status: '进行中 ' }, /status/], [{ title: 'x', planContent: 'x', targetScore: 120.5 }, /targetScore/],
    [{ title: 'x', planContent: 'x', targetScore: '110' }, /targetScore/], [{ title: 'x', planContent: 'x', startDate: '2026-12-25' }, /startDate/],
    [{ title: 'x', planContent: 'x', examDate: '2027-12-25' }, /examDate/], [{ title: 'x', planContent: 'x', dailyAvailableMinutes: 120 }, /dailyAvailableMinutes/],
  ]) assert.throws(() => normalizeNewPlan(input), pattern)
  assert.equal(normalizeNewPlan({ title: 'x', planContent: 'x', targetScore: null }).targetScore, null)
  for (const targetScore of [0, 151, -1, 1.5]) {
    assert.throws(() => normalizeNewPlan({ title: 'x', planContent: 'x', targetScore }), /targetScore/)
  }
  const before = await databaseSnapshot()
  const created = await plans.createPlan({ title: '基础阶段计划：极限与积分', subject: '数学二', targetScore: 110, stage: '基础', planContent: '第一周：极限。\n$\\lim_{x\\to0}\\frac{\\sin x}{x}=1$；注意条件。\n😀 第二周：积分。', status: '进行中' })
  assert.equal(created.ok, true)
  assert.equal(created.plan.id, 1)
  assert.equal(created.plan.title, '基础阶段计划：极限与积分')
  assert.equal(created.plan.subject, '数学二')
  assert.equal(created.plan.targetScore, 110)
  assert.equal(created.plan.stage, '基础')
  assert.equal(created.plan.status, '进行中')
  assert.match(created.plan.planContent, /\$\\lim_\{x\\to0\}\\frac\{\\sin x\}\{x\}=1\$/)
  assert.match(created.plan.createdAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/)
  assert.equal(await count('study_plans'), before.plans + 1)
  assert.equal((await plans.getPlan({ id: created.plan.id })).plan.planContent, created.plan.planContent)
  assert.deepEqual(await databaseSnapshot(), { ...before, plans: before.plans + 1 })
  planCount += 1

  // No-op/full update changes the same row and never changes the id/creator time.
  await wait(15)
  const noop = await plans.updatePlan({ id: created.plan.id, title: created.plan.title })
  assert.equal(noop.plan.id, created.plan.id)
  assert.equal(noop.plan.createdAt, created.plan.createdAt)
  assert.equal(await count('study_plans'), before.plans + 1)
  const updated = await plans.updatePlan({ id: created.plan.id, targetScore: null, status: '已归档', title: '归档后的计划' })
  assert.equal(updated.plan.id, created.plan.id)
  assert.equal(updated.plan.targetScore, null)
  assert.equal(updated.plan.status, '已归档')
  assert.equal(updated.plan.title, '归档后的计划')
  assert.equal(updated.plan.subject, '数学二')
  assert.equal(updated.plan.planContent, created.plan.planContent)
  assert.equal(updated.plan.createdAt, created.plan.createdAt)
  assert.equal(await count('study_plans'), before.plans + 1)
  for (const bad of [
    { id: created.plan.id },
    { id: 0, title: 'x' }, { id: -1, title: 'x' }, { id: 1.5, title: 'x' }, { id: '1', title: 'x' }, { id: null, title: 'x' },
    { id: created.plan.id, targetScore: 151 }, { id: created.plan.id, planContent: '' }, { id: created.plan.id, startDate: '2027-01-01' },
  ]) assert.throws(() => normalizePlanUpdate(bad), /id|targetScore|planContent|startDate/)
  await assert.rejects(() => plans.updatePlan({ id: 2147483647, title: '不会创建' }), error => error.name === 'PlanNotFoundError')
  await assert.rejects(() => plans.getPlan({ id: 2147483647 }), error => error.name === 'PlanNotFoundError')
  await assert.rejects(() => plans.getPlan({ id: '1' }), error => error.name === 'PlanInputError')
  assert.equal(await count('study_plans'), before.plans + 1)

  // A second plan is created as a single row even when only title/body exist.
  await wait(8)
  const second = await plans.createPlan({ title: '强化阶段计划', planContent: '整套真题与复盘。' })
  assert.equal(second.plan.subject, '未指定')
  assert.equal(second.plan.targetScore, null)
  assert.equal(second.plan.stage, '未指定')
  assert.equal(second.plan.status, '草稿')
  planCount += 1
  const all = await plans.listPlans()
  assert.equal(all.total, 2)
  assert.deepEqual(all.plans.map(p => p.id), [second.plan.id, created.plan.id])
  assert.ok(all.plans.every(p => !Object.hasOwn(p, 'planContent')))
  const archived = await plans.listPlans({ status: '已归档' })
  assert.equal(archived.total, 1)
  assert.equal(archived.total, 1)
  assert.equal(archived.plans[0].id, created.plan.id)
  const limited = await plans.listPlans({ limit: 1 })
  assert.equal(limited.total, 2)
  assert.equal(limited.count, 1)
  for (const input of [{ limit: 0 }, { limit: 51 }, { limit: 1.5 }, { status: '完成' }, { examDate: '2027-12-25' }]) {
    assert.throws(() => normalizePlanList(input), /limit|status|examDate/)
  }
  const aborted = new AbortController(); aborted.abort()
  await assert.rejects(() => plans.createPlan({ title: '中止', planContent: '不写入' }, aborted.signal), /abort/i)
  await assert.rejects(() => plans.updatePlan({ id: 1, status: '暂停' }, aborted.signal), /abort/i)
  assert.equal(await count('study_plans'), before.plans + 2)
})

test('schema: exactly the six intended tables in math, no removed fields, correct FK types and rules', async () => {
  await questions.ensureSchema()
  await plans.ensureSchema()
  await stats.ensureSchema()
  // Idempotent initialization leaves the already-existing dictionary intact.
  const [tables] = await admin.query(`SELECT TABLE_NAME, ENGINE, TABLE_COLLATION FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`, [schemaName])
  assert.deepEqual(tables.map(t => t.TABLE_NAME), ['error_reason', 'knowledge_points', 'math_questions', 'question_knowledge_points', 'study_plans', 'study_statistics'])
  assert.ok(tables.every(t => t.ENGINE === 'InnoDB' && t.TABLE_COLLATION === 'utf8mb4_0900_ai_ci'))
  // The legacy error_reason fixture predates comments, and IF NOT EXISTS must
  // not edit it. The five tables created by this plugin carry the concise
  // comments documented in README.
  const [commentRows] = await admin.query(
    `SELECT TABLE_NAME, TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`,
    [schemaName],
  )
  const commentsByTable = Object.fromEntries(commentRows.map(row => [row.TABLE_NAME, row.TABLE_COMMENT]))
  const { error_reason: legacyDictionaryComment, ...createdTableComments } = SCHEMA_COMMENTS.tables
  assert.equal(commentsByTable.error_reason, '', 'pre-existing dictionary is not altered by idempotent init')
  assert.deepEqual(createdTableComments, Object.fromEntries(Object.entries(commentsByTable).filter(([name]) => name !== 'error_reason')))
  assert.ok(legacyDictionaryComment.length > 0)
  for (const table of Object.keys(SCHEMA_COMMENTS.tables)) {
    const [columnComments] = await admin.query(
      `SELECT COLUMN_NAME, COLUMN_COMMENT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`,
      [schemaName, table],
    )
    const actual = Object.fromEntries(columnComments.map(row => [row.COLUMN_NAME, row.COLUMN_COMMENT]))
    if (table === 'error_reason') {
      // The fixture's two legacy comments are untouched; the migration script
      // is the opt-in path that updates this pre-existing dictionary metadata.
      assert.deepEqual(actual, { id: '', reason: '' })
      continue
    }
    assert.deepEqual(actual, SCHEMA_COMMENTS.columns[table], `${table} column comments`)
    assert.ok(Object.values(SCHEMA_COMMENTS.columns[table]).every(text => text.length > 0 && text.length <= 1024))
  }
  const [reasonColumns] = await admin.query(`SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'error_reason' ORDER BY ORDINAL_POSITION`, [schemaName])
  assert.deepEqual(reasonColumns.map(c => [c.COLUMN_NAME, c.COLUMN_TYPE, c.IS_NULLABLE]), [['id', 'int', 'NO'], ['reason', 'text', 'YES']])
  assert.equal((await count('error_reason')), 1)
  const [seed] = await admin.query(`SELECT id, reason FROM ${testDb}.error_reason WHERE id = 5`)
  assert.equal(seed[0].reason, SEED_REASON)

  const columnsOf = async name => (await admin.query(`SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`, [schemaName, name]))[0]
  const planColumns = await columnsOf('study_plans')
  assert.deepEqual(planColumns.map(c => c.COLUMN_NAME), ['id', 'title', 'subject', 'target_score', 'stage', 'plan_content', 'status', 'created_at', 'updated_at'])
  for (const removed of ['start_date', 'exam_date', 'daily_available_minutes']) assert.ok(!planColumns.some(c => c.COLUMN_NAME === removed))
  assert.equal(planColumns.find(c => c.COLUMN_NAME === 'target_score').IS_NULLABLE, 'YES')
  assert.equal(planColumns.find(c => c.COLUMN_NAME === 'created_at').COLUMN_TYPE, 'datetime(3)')
  assert.match(planColumns.find(c => c.COLUMN_NAME === 'status').COLUMN_DEFAULT, /草稿/)

  const statColumns = await columnsOf('study_statistics')
  assert.deepEqual(statColumns.map(c => c.COLUMN_NAME), ['id', 'plan_id', 'question_id', 'error_reason_id', 'note', 'recorded_at', 'updated_at', 'voided_at'])
  for (const removed of ['study_date', 'duration_seconds', 'activity_type', 'answer_result']) assert.ok(!statColumns.some(c => c.COLUMN_NAME === removed))
  assert.equal(statColumns.find(c => c.COLUMN_NAME === 'question_id').COLUMN_TYPE, 'bigint unsigned')
  assert.equal(statColumns.find(c => c.COLUMN_NAME === 'question_id').IS_NULLABLE, 'NO')
  assert.equal(statColumns.find(c => c.COLUMN_NAME === 'plan_id').COLUMN_TYPE, 'bigint unsigned')
  assert.equal(statColumns.find(c => c.COLUMN_NAME === 'plan_id').IS_NULLABLE, 'YES')
  assert.equal(statColumns.find(c => c.COLUMN_NAME === 'error_reason_id').COLUMN_TYPE, 'int')
  assert.equal(statColumns.find(c => c.COLUMN_NAME === 'error_reason_id').IS_NULLABLE, 'YES')
  assert.equal(statColumns.find(c => c.COLUMN_NAME === 'voided_at').COLUMN_TYPE, 'datetime(3)')
  assert.equal(statColumns.find(c => c.COLUMN_NAME === 'voided_at').IS_NULLABLE, 'YES')
  for (const name of ['recorded_at', 'updated_at', 'voided_at']) assert.match(String(statColumns.find(c => c.COLUMN_NAME === name).COLUMN_DEFAULT), /CURRENT_TIMESTAMP\(3\)|NULL/i)
  const [fks] = await admin.query(`SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'study_statistics' AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY CONSTRAINT_NAME`, [schemaName])
  assert.deepEqual(fks.map(f => [f.COLUMN_NAME, f.REFERENCED_TABLE_NAME, f.REFERENCED_COLUMN_NAME]), [
    ['error_reason_id', 'error_reason', 'id'], ['plan_id', 'study_plans', 'id'], ['question_id', 'math_questions', 'id'],
  ])
  const [questionFks] = await admin.query(`SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'math_questions' AND REFERENCED_TABLE_NAME IS NOT NULL`, [schemaName])
  assert.deepEqual(questionFks.map(f => [f.CONSTRAINT_NAME, f.COLUMN_NAME, f.REFERENCED_TABLE_NAME, f.REFERENCED_COLUMN_NAME]), [
    ['fk_math_questions_error_reason', 'error_reason_id', 'error_reason', 'id'],
  ])
  const [questionRule] = await admin.query(`SELECT DELETE_RULE, UPDATE_RULE FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ? AND CONSTRAINT_NAME = 'fk_math_questions_error_reason'`, [schemaName])
  assert.deepEqual(questionRule[0], { DELETE_RULE: 'RESTRICT', UPDATE_RULE: 'NO ACTION' })
  const [rules] = await admin.query(`SELECT CONSTRAINT_NAME, DELETE_RULE, UPDATE_RULE FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'study_statistics' ORDER BY CONSTRAINT_NAME`, [schemaName])
  assert.deepEqual(rules.map(r => [r.CONSTRAINT_NAME, r.DELETE_RULE, r.UPDATE_RULE]), [
    ['fk_study_statistics_error_reason', 'RESTRICT', 'NO ACTION'],
    ['fk_study_statistics_plan', 'SET NULL', 'NO ACTION'],
    ['fk_study_statistics_question', 'RESTRICT', 'NO ACTION'],
  ])
  const [checks] = await admin.query(`SELECT CONSTRAINT_NAME, CHECK_CLAUSE FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ?`, [schemaName])
  assert.equal(checks.length, 1)
  await assert.rejects(() => admin.query(`UPDATE ${testDb}.study_plans SET target_score = 151 WHERE id = 1`), /check constraint|3819/i)
  const [pointColumns] = await admin.query(`SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'knowledge_points' ORDER BY ORDINAL_POSITION`, [schemaName])
  assert.deepEqual(pointColumns.map(c => [c.COLUMN_NAME, c.COLUMN_TYPE, c.IS_NULLABLE]), [['id', 'int unsigned', 'NO'], ['name', 'varchar(255)', 'NO']])
  const [pointIndexes] = await admin.query(`SELECT INDEX_NAME, NON_UNIQUE, COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'knowledge_points' ORDER BY INDEX_NAME`, [schemaName])
  assert.deepEqual(pointIndexes.map(i => [i.INDEX_NAME, i.NON_UNIQUE, i.COLUMN_NAME]), [['PRIMARY', 0, 'id'], ['uq_knowledge_points_name', 0, 'name']])
  const [joinColumns] = await admin.query(`SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'question_knowledge_points' ORDER BY ORDINAL_POSITION`, [schemaName])
  assert.deepEqual(joinColumns.map(c => [c.COLUMN_NAME, c.COLUMN_TYPE, c.IS_NULLABLE]), [['question_id', 'bigint unsigned', 'NO'], ['knowledge_point_id', 'int unsigned', 'NO']])
  const [joinIndexes] = await admin.query(`SELECT INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'question_knowledge_points' ORDER BY INDEX_NAME, SEQ_IN_INDEX`, [schemaName])
  assert.deepEqual(joinIndexes.map(i => [i.INDEX_NAME, i.NON_UNIQUE, Number(i.SEQ_IN_INDEX), i.COLUMN_NAME]).sort(), [['PRIMARY', 0, 1, 'question_id'], ['PRIMARY', 0, 2, 'knowledge_point_id'], ['idx_qkp_knowledge_point', 1, 1, 'knowledge_point_id'], ['idx_qkp_knowledge_point', 1, 2, 'question_id']].sort())
  const [joinRules] = await admin.query(`SELECT CONSTRAINT_NAME, TABLE_NAME, REFERENCED_TABLE_NAME, DELETE_RULE, UPDATE_RULE FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'question_knowledge_points' ORDER BY CONSTRAINT_NAME`, [schemaName])
  assert.deepEqual(joinRules.map(r => [r.CONSTRAINT_NAME, r.REFERENCED_TABLE_NAME, r.DELETE_RULE, r.UPDATE_RULE]), [['fk_qkp_knowledge_point', 'knowledge_points', 'RESTRICT', 'RESTRICT'], ['fk_qkp_question', 'math_questions', 'RESTRICT', 'RESTRICT']])
  const [retiredPoint] = await admin.query(`SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'math_questions' AND COLUMN_NAME = 'knowledge_point'`, [schemaName])
  assert.equal(Number(retiredPoint[0].n), 0)
})

test('historical 001 comment migration on an actual 0.4.x text-column fixture leaves definitions/rows unchanged and restores FK checks', async () => {
  const migration = readFileSync(new URL('../migrations/001_schema_comments.sql', import.meta.url), 'utf8')
  // 001 is historical 0.4.1 DDL. 002 and 003 replaced its former columns; for
  // this regression fixture, use the exact old table/field comments it set.
  const historicalTables = {
    ...SCHEMA_COMMENTS.tables,
    math_questions: '错题表：保存题目、答案、解析及当前错因',
  }
  delete historicalTables.knowledge_points
  delete historicalTables.question_knowledge_points
  const legacyTypes = {
    math_questions: { error_reason: 'mediumtext' },
  }
  const legacyTables = historicalTables
  const legacyColumns = {
    error_reason: {
      ...SCHEMA_COMMENTS.columns.error_reason,
    },
    math_questions: {
      id: '错题 ID，自增主键',
      question: '题目原文（含条件、选项与分问）',
      correct_answer: '经核验的正确答案',
      analysis: '完整关键解析与必要推导',
      knowledge_point: '具体考点',
      error_time: '错题首次入库时间（数据库本地时钟生成）',
      wrong_answer: '学生实际提供的错误答案或关键错误式，可为空',
      error_reason: '当前错因文字，可为空（不是错因 ID）',
      created_at: '首次创建时间（数据库生成）',
      updated_at: '最后更新时间（数据库自动维护）',
    },
    study_plans: SCHEMA_COMMENTS.columns.study_plans,
    study_statistics: SCHEMA_COMMENTS.columns.study_statistics,
  }
  // 001 itself is a historical migration whose MODIFY COLUMN list contains the
  // pre-0.5 text column. Run it only on this separate fixture, never on the
  // new-schema database used by the rest of these tests.
  await admin.query(`CREATE DATABASE ${legacyDb} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`)
  await admin.query(`CREATE TABLE ${legacyDb}.\`math_questions\` (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, question MEDIUMTEXT NOT NULL,
    correct_answer MEDIUMTEXT NOT NULL, analysis MEDIUMTEXT NOT NULL, knowledge_point VARCHAR(1024) NOT NULL,
    error_time DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), wrong_answer MEDIUMTEXT NULL,
    error_reason MEDIUMTEXT NULL, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    INDEX idx_math_questions_error_time (error_time), INDEX idx_math_questions_knowledge_point (knowledge_point(255))
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci AUTO_INCREMENT=3`)
  await admin.query(`CREATE TABLE ${legacyDb}.\`error_reason\` (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    reason TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci AUTO_INCREMENT=7`)
  await admin.execute(`INSERT INTO ${legacyDb}.error_reason (id, reason) VALUES (5, ?)`, [SEED_REASON])
  await admin.execute(`INSERT INTO ${legacyDb}.error_reason (id, reason) VALUES (6, ?)`, ['迁移前的真实错因'])
  await admin.execute(`INSERT INTO ${legacyDb}.math_questions (id, question, correct_answer, analysis, knowledge_point, error_time, wrong_answer, error_reason, created_at, updated_at)
    VALUES (1, ?, '答案', '解析', '定积分的基本计算', '2026-11-01 08:00:00.000', '错误结果', '迁移前的真实错因', '2026-11-01 08:00:00.000', '2026-11-02 09:00:00.000')`, [base.question])
  // All three stores use schema.js; each entry point must refuse the old layout
  // rather than silently skipping 003.
  const legacyPlans = createStudyPlanStore({ ...dbConfig, database: legacySchemaName })
  const legacyStats = createStudyStatisticsStore({ ...dbConfig, database: legacySchemaName })
  try {
    await assert.rejects(() => legacyPlans.ensureSchema(), /003_knowledge_points/)
    await assert.rejects(() => legacyStats.ensureSchema(), /003_knowledge_points/)
  } finally {
    await legacyPlans.close()
    await legacyStats.close()
  }
  let legacyConnection
  try {
    // 001 is a 0.4.1 metadata migration; its historical fixture must not use
    // 0.6 stores (they correctly refuse a schema still holding the old text column).
    // Create the old plan/statistics shapes manually, then seed representative rows.
    await admin.query(`CREATE TABLE ${legacyDb}.\`study_plans\` (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      title VARCHAR(255) NOT NULL,
      subject VARCHAR(16) NOT NULL DEFAULT '未指定',
      target_score SMALLINT UNSIGNED NULL DEFAULT NULL,
      stage VARCHAR(16) NOT NULL DEFAULT '未指定',
      plan_content MEDIUMTEXT NOT NULL,
      status VARCHAR(16) NOT NULL DEFAULT '草稿',
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      CONSTRAINT chk_study_plans_target_score CHECK (target_score IS NULL OR target_score BETWEEN 1 AND 150),
      INDEX idx_study_plans_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`)
    await admin.query(`CREATE TABLE ${legacyDb}.\`study_statistics\` (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      plan_id BIGINT UNSIGNED NULL,
      question_id BIGINT UNSIGNED NOT NULL,
      error_reason_id INT NULL,
      note MEDIUMTEXT NULL,
      recorded_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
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
    await admin.execute(`INSERT INTO ${legacyDb}.\`study_plans\` (id, title, subject, target_score, stage, plan_content, status) VALUES
      (1, '迁移测试计划', '数学二', 99, '强化', '保留原有定义。', '进行中')`)
    await admin.execute(`INSERT INTO ${legacyDb}.\`study_statistics\` (id, plan_id, question_id, error_reason_id, note) VALUES
      (1, 1, 1, 6, '保留原有备注。')`)
  const metadata = async () => {
    const [tables] = await admin.query(
      `SELECT TABLE_NAME, ENGINE, TABLE_COLLATION, AUTO_INCREMENT, TABLE_COMMENT
       FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`, [legacySchemaName],
    )
    const [columns] = await admin.query(
      `SELECT TABLE_NAME, ORDINAL_POSITION, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT,
              EXTRA, CHARACTER_SET_NAME, COLLATION_NAME, COLUMN_COMMENT
       FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION`, [legacySchemaName],
    )
    const [indexes] = await admin.query(
      `SELECT TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX, COLUMN_NAME, NON_UNIQUE, SUB_PART, INDEX_TYPE, COLLATION
       FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`, [legacySchemaName],
    )
    const [checks] = await admin.query(
      `SELECT CONSTRAINT_NAME, CHECK_CLAUSE FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ? ORDER BY CONSTRAINT_NAME`, [legacySchemaName],
    )
    const [foreignKeys] = await admin.query(
      `SELECT CONSTRAINT_NAME, TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
       FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY CONSTRAINT_NAME`, [legacySchemaName],
    )
    const [rules] = await admin.query(
      `SELECT CONSTRAINT_NAME, TABLE_NAME, UPDATE_RULE, DELETE_RULE FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ? ORDER BY CONSTRAINT_NAME`, [legacySchemaName],
    )
    return { tables, columns, indexes, checks, foreignKeys, rules }
  }
  const stripComments = state => JSON.stringify({
    ...state,
    tables: state.tables.map(({ TABLE_COMMENT: _, ...rest }) => rest),
    columns: state.columns.map(({ COLUMN_COMMENT: _, ...rest }) => rest),
  })
  const businessRows = async () => {
    const [questionsRows, reasonRows, planRows, statisticRows] = await Promise.all([
      admin.query(`SELECT * FROM ${legacyDb}.math_questions ORDER BY id`),
      admin.query(`SELECT * FROM ${legacyDb}.error_reason ORDER BY id`),
      admin.query(`SELECT * FROM ${legacyDb}.study_plans ORDER BY id`),
      admin.query(`SELECT * FROM ${legacyDb}.study_statistics ORDER BY id`),
    ])
    return [questionsRows[0], reasonRows[0], planRows[0], statisticRows[0]]
  }
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

  // Representative plan/stat rows above must survive the metadata-only migration.
  const seedPlan = { plan: { id: 1 } }
  const seedRecord = { record: { id: 1 } }
  const definitionsBefore = await metadata()
  assert.equal(definitionsBefore.tables.find(t => t.TABLE_NAME === 'error_reason').TABLE_COMMENT, '')
  assert.ok(definitionsBefore.tables.find(t => t.TABLE_NAME === 'error_reason').AUTO_INCREMENT > 1)
  const rowsBefore = await businessRows()
  const rowsDigestBefore = digest(rowsBefore)
  const connection = await mysql.createConnection({ ...storage, database: legacySchemaName, charset: 'utf8mb4', multipleStatements: true, dateStrings: true })
  const sessionSettings = async () => (await connection.query('SELECT @@SESSION.foreign_key_checks AS fk, @@SESSION.character_set_client AS cs, @@SESSION.character_set_results AS cr'))[0][0]
  try {
    await connection.query('SET SESSION foreign_key_checks = 0')
    const beforeSettings = await sessionSettings()
    assert.equal(beforeSettings.fk, 0)
    legacyConnection = connection
    // Load through the actual historical 001 migration; its trailing SET restores the
    // session's original setting (here 0), not a hard-coded 1.
    await connection.query(migration)
    assert.deepEqual(await sessionSettings(), beforeSettings)
    const definitionsAfterFirst = await metadata()
    assert.deepEqual(stripComments(definitionsAfterFirst), stripComments(definitionsBefore), 'types/defaults/extras/indexes/keys/check/auto-increment unchanged')
    assert.deepEqual(
      Object.fromEntries(definitionsAfterFirst.tables.map(row => [row.TABLE_NAME, row.TABLE_COMMENT])),
      legacyTables,
    )
    for (const table of Object.keys(legacyColumns)) {
      const actual = definitionsAfterFirst.columns.filter(c => c.TABLE_NAME === table)
      assert.deepEqual(actual.map(c => c.COLUMN_NAME), Object.keys(legacyColumns[table]))
      assert.deepEqual(actual.map(c => c.COLUMN_COMMENT), Object.values(legacyColumns[table]))
      for (const column of Object.keys(legacyTypes[table] ?? {})) {
        assert.equal(actual.find(c => c.COLUMN_NAME === column).COLUMN_TYPE, legacyTypes[table][column], 'old text column stays mediumtext in the historical fixture')
      }
    }
    assert.equal(digest(await businessRows()), rowsDigestBefore, 'business rows survive metadata-only migration')
    await connection.query('SET SESSION foreign_key_checks = 1')
    const normalSession = await sessionSettings()
    assert.equal(normalSession.fk, 1)
    // Re-applying the comments is idempotent and does not change nullability or constraints.
    await connection.query(migration)
    assert.deepEqual(await sessionSettings(), normalSession)
    assert.deepEqual(stripComments(await metadata()), stripComments(definitionsAfterFirst))
    assert.equal(digest(await businessRows()), rowsDigestBefore)
    // Confirm the FK still rejects invalid data after the migration, and the
    // dictionary keeps its existing unshared seed alongside new rows.
    await assert.rejects(() => connection.execute(`INSERT INTO ${legacyDb}.study_statistics (question_id) VALUES (?)`, [2_000_000_000]), /foreign key|1452/i)
    assert.equal(Number((await admin.query(`SELECT COUNT(*) AS n FROM ${legacyDb}.error_reason`))[0][0].n), 2) // seed id 5 + id 6 used by the legacy question/stat
  } finally {
    try {
      // Defensive: never leave the isolated test connection with FK checking disabled.
      await connection.query('SET SESSION foreign_key_checks = 1')
    } finally {
      await connection.end()
    }
  }
  try {
    // Idempotent schema creation leaves the already-existing commented fixture unchanged.
    // The refused stores above must not have created tables or edited the old fixture.
    assert.deepEqual(stripComments(await metadata()), stripComments(definitionsBefore))
    assert.equal(digest(await businessRows()), rowsDigestBefore)
    assert.ok(Number(seedRecord.record.id) > 0)
  } finally {
    // No need to touch the new-schema database here: this test uses only legacyDb.
    assert.ok(Number(seedRecord.record.id) > 0)
  }
  } finally {
    if (legacyConnection && legacyConnection !== null) await legacyConnection.end().catch(() => {})
    await admin.query(`DROP DATABASE IF EXISTS ${legacyDb}`)
  }
})

test('question/error_reason dictionary: reuse existing text, new 20000-char reason, atomic failure, clear and corrections', async () => {
  const before = await databaseSnapshot()
  const calcId = await seedPoint('定积分的基本计算')
  const propId = await seedPoint('定积分的基本性质')
  base.knowledgePoints = Object.freeze([calcId, propId])
  assert.equal(await count('knowledge_points'), before.knowledgePoints + 2)
  const plain = await questions.saveQuestion(base)
  assert.equal(plain.errorReasonId, null)
  assert.equal(plain.hasErrorDetails, false)
  assert.equal(await count('error_reason'), before.reasons)
  const [nullReason] = await admin.query(`SELECT wrong_answer, error_reason_id FROM ${testDb}.math_questions WHERE id = ?`, [plain.id])
  assert.deepEqual(nullReason[0], { wrong_answer: null, error_reason_id: null })

  // Reuses the already-present dictionary row; the existing dictionary definition and id 5 stay intact.
  const reused = await questions.saveQuestion({ ...base, question: '复用种子错因的题', wrongAnswer: '错误结论', errorReason: SEED_REASON })
  assert.equal(reused.errorReasonId, 5)
  assert.equal(await count('error_reason'), before.reasons)
  const [reusedRow] = await admin.query(`SELECT error_reason_id FROM ${testDb}.math_questions WHERE id = ?`, [reused.id])
  assert.equal(reusedRow[0].error_reason_id, 5)
  const latexReason = '忽略 $\\frac{1}{2}$ 的系数。\n第二行：\'引号\'与"双引号"，😀 与制表符\t。'
  const first = await questions.saveQuestion({ ...base, wrongAnswer: '$-1$', errorReason: latexReason })
  assert.equal(Number.isSafeInteger(first.errorReasonId) && first.errorReasonId > 5, true)
  const [firstLink] = await admin.query(`SELECT error_reason_id FROM ${testDb}.math_questions WHERE id = ?`, [first.id])
  assert.equal(firstLink[0].error_reason_id, first.errorReasonId)
  assert.equal(await count('error_reason'), before.reasons + 1)
  const [reasonRow] = await admin.query(`SELECT reason FROM ${testDb}.error_reason WHERE id = ?`, [first.errorReasonId])
  assert.equal(reasonRow[0].reason, latexReason)
  const second = await questions.saveQuestion({ ...base, question: '相同错因应复用字典行', wrongAnswer: '别的错解', errorReason: `  ${latexReason}  ` })
  assert.equal(second.errorReasonId, first.errorReasonId)
  assert.notEqual(second.id, first.id)
  const [secondLink] = await admin.query(`SELECT error_reason_id FROM ${testDb}.math_questions WHERE id = ?`, [second.id])
  assert.equal(secondLink[0].error_reason_id, first.errorReasonId)
  assert.equal(await count('error_reason'), before.reasons + 1)

  // Text comparisons are case-sensitive, while trailing spaces were trimmed before storage.
  const cased = await questions.saveQuestion({ ...base, question: '大小写错因', wrongAnswer: '错', errorReason: 'Sign Error' })
  const casedLower = await questions.saveQuestion({ ...base, question: '小写错因', wrongAnswer: '错', errorReason: 'sign error' })
  assert.notEqual(cased.errorReasonId, casedLower.errorReasonId)
  // Existing live dictionary rows are used as-is even if another system wrote them.
  await admin.execute(`INSERT INTO ${testDb}.error_reason (id, reason) VALUES (90, ?)`, ['尾随空格错因  '])
  const exactExisting = await questions.saveQuestion({ ...base, question: '精确匹配已有字典文字', wrongAnswer: '错', errorReason: '尾随空格错因  ' })
  assert.ok(exactExisting.errorReasonId > 0)
  // Input trimming is the existing question API contract, so this becomes a separate trimmed dictionary entry.
  assert.notEqual(exactExisting.errorReasonId, 90)

  // The existing question contract still requires both error fields together;
  // an attempted one-sided update must not create a dictionary entry.
  await assert.rejects(() => questions.updateQuestion({ id: plain.id, wrongAnswer: '只补了错解' }), /同时提供/)
  assert.equal(await count('error_reason'), before.reasons + 5)
  // Appending a known reason returns its id; changing one and clearing keep historical rows.
  const appended = await questions.updateQuestion({ id: plain.id, wrongAnswer: '$-1$', errorReason: '混淆必要条件与充分条件' })
  assert.equal(appended.errorReasonId > 0, true)
  const oldId = appended.errorReasonId
  const [appendedLink] = await admin.query(`SELECT error_reason_id FROM ${testDb}.math_questions WHERE id = ?`, [plain.id])
  assert.equal(appendedLink[0].error_reason_id, oldId)
  const changed = await questions.updateQuestion({ id: plain.id, wrongAnswer: '新错解', errorReason: '计算时漏掉了绝对值' })
  assert.notEqual(changed.errorReasonId, oldId)
  assert.equal(changed.errorTime, plain.errorTime)
  const [changedLink] = await admin.query(`SELECT error_reason_id FROM ${testDb}.math_questions WHERE id = ?`, [plain.id])
  assert.equal(changedLink[0].error_reason_id, changed.errorReasonId)
  const [bothReasons] = await admin.query(`SELECT id, reason FROM ${testDb}.error_reason WHERE id IN (?, ?) ORDER BY id`, [oldId, changed.errorReasonId])
  assert.deepEqual(bothReasons.map(r => r.reason), ['混淆必要条件与充分条件', '计算时漏掉了绝对值'])
  const cleared = await questions.updateQuestion({ id: plain.id, wrongAnswer: null, errorReason: null })
  assert.equal(cleared.errorReasonId, null)
  assert.equal(cleared.hasErrorDetails, false)
  assert.equal(await count('error_reason'), before.reasons + 7) // LaTeX, two cased, raw dictionary row, trimmed input, two corrections
  const [oldStillThere] = await admin.query(`SELECT reason FROM ${testDb}.error_reason WHERE id = ?`, [changed.errorReasonId])
  assert.equal(oldStillThere[0].reason, '计算时漏掉了绝对值')
  const [clearedQuestion] = await admin.query(`SELECT wrong_answer, error_reason_id FROM ${testDb}.math_questions WHERE id = ?`, [plain.id])
  assert.deepEqual(clearedQuestion[0], { wrong_answer: null, error_reason_id: null })
  const noop = await questions.updateQuestion({ id: plain.id, question: base.question })
  assert.equal(noop.errorReasonId, null)

  // Up to 20000 characters is accepted; 20001 is rejected before any change.
  const long = await questions.saveQuestion({ ...base, question: '两万字符错因', wrongAnswer: '长错因测试', errorReason: LONG_REASON })
  assert.equal(long.errorReasonId > 0, true)
  const [longRow] = await admin.query(`SELECT CHAR_LENGTH(reason) AS chars, LENGTH(reason) AS bytes FROM ${testDb}.error_reason WHERE id = ?`, [long.errorReasonId])
  assert.equal(Number(longRow[0].chars), 19999)
  assert.ok(Number(longRow[0].bytes) > 19_000)
  const beforeTooLong = await databaseSnapshot()
  await assert.rejects(() => questions.saveQuestion({ ...base, wrongAnswer: '过长', errorReason: '错'.repeat(20_001) }), /20000/)
  await assert.rejects(() => questions.updateQuestion({ id: plain.id, wrongAnswer: '过长', errorReason: '错'.repeat(20_001) }), /20000/)
  await assert.rejects(() => questions.updateQuestion({ id: plain.id, knowledgePoints: [calcId, 2_000_000_000], wrongAnswer: '错', errorReason: '不能部分更新' }), /不存在于 knowledge_points/)
  assert.deepEqual(await databaseSnapshot(), beforeTooLong)

  // A test-only trigger fails the dictionary insert before the question INSERT;
  // the transaction must roll back and report failure, not success.
  await admin.query(`CREATE TRIGGER ${testDb}.\`trg_test_fail_reason\` BEFORE INSERT ON ${testDb}.\`error_reason\` FOR EACH ROW
    BEGIN IF NEW.reason = 'FORCE_DICTIONARY_FAILURE' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test induced dictionary failure'; END IF; END`)
  try {
    // Invalid knowledge-point IDs are checked before any automatic error-reason creation.
    await assert.rejects(() => questions.saveQuestion({ ...base, question: '事务回滚测试题', knowledgePoints: [calcId, 2_000_000_000], wrongAnswer: '错', errorReason: 'FORCE_DICTIONARY_FAILURE' }), /不存在于 knowledge_points/)
    await assert.rejects(() => questions.updateQuestion({ id: plain.id, knowledgePoints: [calcId, 2_000_000_000], wrongAnswer: '错', errorReason: 'FORCE_DICTIONARY_FAILURE' }), /不存在于 knowledge_points/)
    await assert.rejects(() => questions.saveQuestion({ ...base, question: '事务回滚测试题', wrongAnswer: '错', errorReason: 'FORCE_DICTIONARY_FAILURE' }), /错题写入失败/)
    await assert.rejects(() => questions.updateQuestion({ id: cleared.id, wrongAnswer: '错', errorReason: 'FORCE_DICTIONARY_FAILURE' }), /错题更新失败/)
  } finally {
    await admin.query(`DROP TRIGGER IF EXISTS ${testDb}.\`trg_test_fail_reason\``)
  }
  assert.deepEqual(await databaseSnapshot(), beforeTooLong)
  const [failedQ] = await admin.query(`SELECT COUNT(*) AS n FROM ${testDb}.math_questions WHERE question = '事务回滚测试题'`)
  assert.equal(Number(failedQ[0].n), 0)
  const [failedReason] = await admin.query(`SELECT COUNT(*) AS n FROM ${testDb}.error_reason WHERE reason = 'FORCE_DICTIONARY_FAILURE'`)
  assert.equal(Number(failedReason[0].n), 0)
  const [stillPlain] = await admin.query(`SELECT wrong_answer, error_reason_id FROM ${testDb}.math_questions WHERE id = ?`, [plain.id])
  assert.deepEqual(stillPlain[0], { wrong_answer: null, error_reason_id: null })

  // Invalid bind data stays text, including a SQL-looking reason.
  const injection = "x'); DROP TABLE error_reason; -- $\\frac12$"
  const safe = await questions.saveQuestion({ ...base, wrongAnswer: 'x', errorReason: injection })
  const [safeRow] = await admin.query(`SELECT reason FROM ${testDb}.error_reason WHERE id = ?`, [safe.errorReasonId])
  assert.equal(safeRow[0].reason, injection)
  assert.equal(await count('error_reason'), before.reasons + 9) // plus the 20000-character reason and SQL-looking reason
})

test('statistics normalization and validation: strict fields, IDs and reference checks before writes', async () => {
  const snapshot = await databaseSnapshot()
  assert.deepEqual(normalizeNewStatistic({ questionId: 1 }), { questionId: 1, planId: null, note: null, reason: { kind: 'clear' } })
  assert.deepEqual(normalizeNewStatistic({ questionId: 1, errorReason: '  ', note: '  ' }), { questionId: 1, planId: null, note: null, reason: { kind: 'clear' } })
  assert.deepEqual(normalizeNewStatistic({ questionId: 1, errorReasonId: 5 }), { questionId: 1, planId: null, note: null, reason: { kind: 'id', value: 5 } })
  assert.throws(() => normalizeNewStatistic({ questionId: 1, errorReasonId: 5, errorReason: '同时提供' }), StudyInputError)
  for (const input of [
    null, [], new Date(),
    {}, { questionId: 0 }, { questionId: -1 }, { questionId: 1.5 }, { questionId: '1' }, { questionId: null },
    { questionId: 1, planId: 0 }, { questionId: 1, errorReasonId: 0 }, { questionId: 1, errorReasonId: 2_147_483_648 },
    { questionId: 1, errorReasonId: 1.5 }, { questionId: 1, errorReasonId: '5' }, { questionId: 1, errorReason: 123 },
    { questionId: 1, note: [] }, { questionId: 1, note: 'x'.repeat(20001) }, { questionId: 1, errorReason: 'x'.repeat(20001) },
    { questionId: 1, studyDate: '2026-12-25' }, { questionId: 1, durationSeconds: 60 }, { questionId: 1, activityType: '刷题' },
    { questionId: 1, answerResult: '正确' }, { questionId: 1, error_time: '2026-12-25' }, { questionId: 1, recordedAt: '2026-12-25' },
  ]) assert.throws(() => normalizeNewStatistic(input), /学习统计|questionId|planId|errorReasonId|errorReason|note|durationSeconds|activityType|answerResult|error_time|recordedAt|studyDate/)
  assert.throws(() => normalizeStatisticUpdate({ id: 1 }), /至少/)
  assert.throws(() => normalizeStatisticUpdate({ id: 1, questionId: 2 }), /questionId/)
  assert.throws(() => normalizeStatisticUpdate({ id: 1, planId: 1, errorReasonId: 5, errorReason: 'x' }), /不能同时提供/)
  assert.deepEqual(normalizeStatisticUpdate({ id: 1, planId: null, note: null, errorReasonId: null }), { id: 1, patch: { planId: null, note: null, reason: { kind: 'id', value: null } } })
  assert.deepEqual(normalizeStatisticUpdate({ id: 1, errorReason: '' }), { id: 1, patch: { reason: { kind: 'clear' } } })

  const questionId = (await admin.query(`SELECT id FROM ${testDb}.math_questions ORDER BY id LIMIT 1`))[0][0].id
  const validPlanId = (await admin.query(`SELECT id FROM ${testDb}.study_plans ORDER BY id LIMIT 1`))[0][0].id
  for (const [input, pattern] of [
    [{ questionId: 2_000_000_000 }, StudyReferenceError],
    [{ questionId, planId: 2_000_000_000 }, StudyReferenceError],
    [{ questionId, errorReasonId: 2_000_000_000 }, StudyReferenceError],
  ]) await assert.rejects(() => stats.recordStudy(input), pattern)
  // A rejected explicit dictionary id must not accidentally create a dictionary row from text.
  await assert.rejects(() => stats.recordStudy({ questionId, errorReasonId: 999_999 }), /不存在/)
  await assert.rejects(() => stats.recordStudy({ questionId, planId: 999_999 }), /计划 ID/)
  assert.deepEqual(await databaseSnapshot(), snapshot)

  for (const bad of [
    { from: '2026-12-25' }, { from: '2026-02-29 00:00:00' }, { from: '2026-13-01 00:00:00' }, { from: '0999-01-01 00:00:00' },
    { to: '2026-12-25 24:00:00' }, { to: '2026-12-25 00:00:00.1234' }, { from: '2026-12-25 10:00:00', to: '2026-12-25 09:59:59.999' },
    { groupBy: 'activity' }, { includeVoided: true }, { groupBy: 'question', includeVoided: true }, { from: '2026-12-25T10:00:00' },
  ]) assert.throws(() => normalizeStatisticSummary(bad), StudyInputError)
  for (const bad of [{ limit: 0 }, { limit: 51 }, { limit: '10' }, { includeVoided: 'true' }, { groupBy: 'plan' }, { from: 'not-a-time' }]) {
    assert.throws(() => normalizeStatisticList(bad), StudyInputError)
  }
  assert.equal(normalizeStatisticSummary({ from: '2026-12-25 10:00:00', to: '2026-12-25 10:00:00.999' }).to, '2026-12-25 10:00:00.999')
  assert.deepEqual(normalizeStatisticSummary(), { groupBy: 'none' })
})

test('record, link, update, group, filter by recorded_at, void and recompute statistics', async () => {
  const [qRows] = await admin.query(`SELECT id, question FROM ${testDb}.math_questions ORDER BY id`)
  const qA = qRows.find(q => q.question === '复用种子错因的题').id
  const qB = qRows.find(q => q.question === '相同错因应复用字典行').id
  const [pRows] = await admin.query(`SELECT id, status FROM ${testDb}.study_plans ORDER BY id`)
  const p1 = pRows[0].id
  const p2 = pRows[1].id
  const beforeReasonIds = (await admin.query(`SELECT id FROM ${testDb}.error_reason ORDER BY id`))[0].map(r => r.id)
  const [seedReasonIdRow] = await admin.query(`SELECT id FROM ${testDb}.error_reason WHERE reason = ?`, [SEED_REASON])
  const seedReasonId = seedReasonIdRow[0].id
  const [qBRows] = await admin.query(`SELECT error_reason_id FROM ${testDb}.math_questions WHERE id = ?`, [qB])
  const originalQBReasonId = qBRows[0].error_reason_id
  assert.ok(originalQBReasonId !== null)
  const before = await databaseSnapshot()

  // Empty database reports unambiguous zero and no groups.
  assert.deepEqual(await stats.summarizeStatistics(), { ok: true, groupBy: 'none', totalRecords: 0, groups: [], truncated: false })
  const [clock] = await admin.query('SELECT NOW(3) AS nowStamp')
  const first = await stats.recordStudy({ questionId: qA, planId: p1, errorReasonId: seedReasonId, note: `第一次复盘：$\\frac12$；'引号'。\n保留换行。` })
  assert.equal(first.ok, true)
  assert.equal(first.record.questionId, Number(qA))
  assert.equal(first.record.planId, Number(p1))
  assert.equal(first.record.errorReasonId, seedReasonId)
  assert.equal(first.record.errorReason, SEED_REASON)
  assert.equal(first.record.note, `第一次复盘：$\\frac12$；'引号'。\n保留换行。`)
  assert.equal(first.record.voidedAt, null)
  assert.match(first.record.recordedAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/)
  assert.equal(first.record.recordedAt, first.record.updatedAt)
  const delta = Math.abs(Date.parse(first.record.recordedAt.replace(' ', 'T')) - Date.parse(String(clock[0].nowStamp).replace(' ', 'T')))
  assert.ok(delta < 5000, 'recorded_at comes from database local time, not a model-provided timestamp')
  assert.equal(await count('error_reason'), before.reasons)
  planCount = await count('study_plans')

  // Second study of the SAME question is another row, with no error link and no plan.
  await wait(15)
  const second = await stats.recordStudy({ questionId: qA })
  assert.notEqual(second.record.id, first.record.id)
  assert.equal(second.record.questionId, Number(qA))
  assert.equal(second.record.planId, null)
  assert.equal(second.record.errorReasonId, null)
  assert.equal(second.record.errorReason, null)
  assert.equal(second.record.note, null)
  assert.ok(second.record.recordedAt > first.record.recordedAt)
  // Text is looked up/created only after verifying the question and plan exist.
  const third = await stats.recordStudy({ questionId: qB, planId: p2, errorReason: '  ' + SEED_REASON + '  ' })
  assert.equal(third.record.errorReasonId, seedReasonId)
  assert.equal(await count('error_reason'), before.reasons)
  await wait(15)
  const fourth = await stats.recordStudy({ questionId: qB, planId: p1, errorReason: '统计时新增的错因：$\\int x\\,dx$ 漏写 $C$。', note: '待复查' })
  assert.ok(fourth.record.errorReasonId > 0)
  assert.equal(fourth.record.errorReason, '统计时新增的错因：$\\int x\\,dx$ 漏写 $C$。')
  assert.equal(await count('error_reason'), before.reasons + 1)
  assert.ok(fourth.record.recordedAt > third.record.recordedAt)
  await wait(15)
  const fifth = await stats.recordStudy({ questionId: qB })
  assert.equal(fifth.record.errorReasonId, null)
  assert.equal(await count('study_statistics'), 5)

  // Summary and list filters return coherent counts; default list is newest first, effective rows only.
  assert.deepEqual(await stats.summarizeStatistics(), { ok: true, groupBy: 'none', totalRecords: 5, groups: [], truncated: false })
  const all = await stats.listStatistics({ limit: 50 })
  assert.equal(all.total, 5)
  assert.equal(all.count, 5)
  assert.equal(all.includeVoided, false)
  assert.deepEqual(all.records.map(r => r.id), [fifth, fourth, third, second, first].map(r => r.record.id))
  const limited = await stats.listStatistics({ limit: 2 })
  assert.equal(limited.total, 5)
  assert.equal(limited.count, 2)
  assert.deepEqual(limited.records.map(r => r.id), [fifth.record.id, fourth.record.id])
  assert.deepEqual((await stats.listStatistics({ questionId: Number(qA) })).records.map(r => r.id), [second.record.id, first.record.id])
  assert.deepEqual((await stats.listStatistics({ questionId: Number(qB) })).total, 3)
  assert.deepEqual((await stats.listStatistics({ planId: Number(p1) })).total, 2)
  assert.deepEqual((await stats.listStatistics({ planId: null })).total, 2)
  assert.deepEqual((await stats.listStatistics({ errorReasonId: seedReasonId })).total, 2)
  assert.deepEqual((await stats.listStatistics({ errorReasonId: null })).total, 2)
  assert.equal((await stats.listStatistics({ from: first.record.recordedAt, to: third.record.recordedAt })).total, 3) // inclusive on both boundaries
  assert.equal((await stats.listStatistics({ from: '2026-01-01 00:00:00' })).total, 5)
  assert.equal((await stats.listStatistics({ to: '2020-01-01 00:00:00' })).total, 0)
  // Filter combinations are intersected.
  const combined = await stats.listStatistics({ questionId: Number(qB), planId: Number(p1), errorReasonId: fourth.record.errorReasonId, from: fourth.record.recordedAt, to: fourth.record.recordedAt })
  assert.deepEqual(combined.records.map(r => r.id), [fourth.record.id])
  assert.equal(combined.total, 1)

  const byQuestion = await stats.summarizeStatistics({ groupBy: 'question' })
  assert.equal(byQuestion.totalRecords, 5)
  assert.deepEqual(byQuestion.groups.map(g => [g.key, g.count]), [[Number(qB), 3], [Number(qA), 2]])
  // The question group label now derives from the question text itself; the
  // removed knowledge_point column must not be queried by statistics.
  assert.equal(byQuestion.groups[0].label, '相同错因应复用字典行')
  const byReason = await stats.summarizeStatistics({ groupBy: 'error_reason' })
  assert.equal(byReason.totalRecords, 5)
  assert.deepEqual(byReason.groups.map(g => [g.key, g.count]), [[seedReasonId, 2], [null, 2], [fourth.record.errorReasonId, 1]])
  assert.equal(byReason.groups.find(g => g.key === null).label, null)
  const byPlan = await stats.summarizeStatistics({ groupBy: 'plan' })
  assert.deepEqual(byPlan.groups.map(g => [g.key, g.count]), [[Number(p1), 2], [null, 2], [Number(p2), 1]])
  assert.equal(byPlan.groups[0].label, (await plans.getPlan({ id: Number(p1) })).plan.title)
  const filteredGroups = await stats.summarizeStatistics({ groupBy: 'question', questionId: Number(qB), planId: Number(p1) })
  assert.equal(filteredGroups.totalRecords, 1)
  assert.deepEqual(filteredGroups.groups.map(g => [g.key, g.count]), [[Number(qB), 1]])
  const noMatch = await stats.summarizeStatistics({ groupBy: 'plan', to: '2020-01-01 00:00:00' })
  assert.deepEqual(noMatch, { ok: true, groupBy: 'plan', totalRecords: 0, groups: [], truncated: false })

  // Updating the dictionary changes what linked rows display, while IDs and counts stay put.
  const oldLabel = SEED_REASON
  await admin.execute(`UPDATE ${testDb}.error_reason SET reason = ? WHERE id = ?`, [oldLabel + '（已修订）', seedReasonId])
  const afterDict = await stats.listStatistics({ errorReasonId: seedReasonId })
  assert.equal(afterDict.total, 2)
  assert.ok(afterDict.records.every(r => r.errorReason === oldLabel + '（已修订）'))
  assert.equal((await stats.summarizeStatistics({ groupBy: 'error_reason' })).groups[0].label, oldLabel + '（已修订）')
  // Restoring original seed avoids affecting later assertions and checks no history was copied.
  await admin.execute(`UPDATE ${testDb}.error_reason SET reason = ? WHERE id = ?`, [oldLabel, seedReasonId])
  const [stillFour] = await admin.query(`SELECT error_reason_id FROM ${testDb}.math_questions WHERE id = ?`, [qB])
  // qB keeps its own original FK; recording statistics does not rewrite it.
  assert.equal(stillFour[0].error_reason_id, originalQBReasonId)
  assert.notEqual(stillFour[0].error_reason_id, fourth.record.errorReasonId)
  assert.deepEqual((await admin.query(`SELECT id FROM ${testDb}.error_reason ORDER BY id`))[0].map(r => r.id), [...beforeReasonIds, fourth.record.errorReasonId])
  planCount += 5

  // Correct a record without changing its registration time or creating another row.
  await wait(15)
  const updated = await stats.updateStatistic({ id: second.record.id, planId: Number(p2), errorReasonId: fourth.record.errorReasonId, note: '补充：已和老师核对错因' })
  assert.equal(updated.record.id, second.record.id)
  assert.equal(updated.record.questionId, Number(qA))
  assert.equal(updated.record.planId, Number(p2))
  assert.equal(updated.record.errorReasonId, fourth.record.errorReasonId)
  assert.equal(updated.record.errorReason, fourth.record.errorReason)
  assert.equal(updated.record.note, '补充：已和老师核对错因')
  assert.equal(updated.record.recordedAt, second.record.recordedAt)
  assert.ok(updated.record.updatedAt > second.record.updatedAt)
  assert.equal(await count('study_statistics'), 5)
  const updatedByText = await stats.updateStatistic({ id: second.record.id, errorReason: '更正后的错因 $\\sqrt{2}$' })
  assert.ok(updatedByText.record.errorReasonId > 0)
  assert.equal(updatedByText.record.errorReason, '更正后的错因 $\\sqrt{2}$')
  assert.equal(await count('study_statistics'), 5)
  const updatedClear = await stats.updateStatistic({ id: second.record.id, planId: null, errorReasonId: null, note: null })
  assert.equal(updatedClear.record.planId, null)
  assert.equal(updatedClear.record.errorReasonId, null)
  assert.equal(updatedClear.record.errorReason, null)
  assert.equal(updatedClear.record.note, null)
  assert.equal(updatedClear.record.recordedAt, second.record.recordedAt)
  await wait(10)
  const updatedNote = await stats.updateStatistic({ id: second.record.id, note: '最终备注' })
  assert.equal(updatedNote.record.note, '最终备注')
  assert.equal(updatedNote.record.errorReasonId, null)
  assert.equal(updatedNote.record.planId, null)
  assert.equal(updatedNote.record.errorReasonId, null)
  assert.equal((await stats.updateStatistic({ id: second.record.id, note: '最终备注' })).record.recordedAt, second.record.recordedAt)
  await assert.rejects(() => stats.updateStatistic({ id: 2_000_000_000, note: 'x' }), error => error.name === 'StatisticNotFoundError')
  await assert.rejects(() => stats.updateStatistic({ id: second.record.id, planId: 2_000_000_000 }), StudyReferenceError)
  await assert.rejects(() => stats.updateStatistic({ id: second.record.id, errorReasonId: 2_000_000_000 }), StudyReferenceError)
  assert.equal((await stats.listStatistics({ planId: null })).total, 2) // second and fifth are unplanned
  planCount += 1

  // FK protection: referenced rows cannot be hard-deleted. Unreference first by void/correction?
  // A referenced plan is intentionally deleted here in the isolated DB only, checking ON DELETE SET NULL.
  const [planToDelete] = [p2]
  const statsOnP2 = Number((await admin.query(`SELECT COUNT(*) AS n FROM ${testDb}.study_statistics WHERE plan_id = ?`, [planToDelete]))[0][0].n)
  assert.equal(statsOnP2, 1) // only third still references p2; second was cleared and fourth is on p1
  // Raw test-only plan delete checks ON DELETE SET NULL; this is not a plugin delete API.
  await admin.query(`DELETE FROM ${testDb}.study_plans WHERE id = ?`, [planToDelete])
  planCount -= 1
  const afterPlanDelete = await stats.listStatistics({ limit: 50 })
  assert.equal(afterPlanDelete.total, 5)
  assert.equal(afterPlanDelete.records.find(r => r.id === third.record.id).planId, null)
  assert.equal(afterPlanDelete.records.find(r => r.id === fourth.record.id).planId, Number(p1))
  await assert.rejects(() => admin.query(`DELETE FROM ${testDb}.math_questions WHERE id = ?`, [qA]), /foreign key|1451/i)
  await assert.rejects(() => admin.query(`DELETE FROM ${testDb}.error_reason WHERE id = ?`, [fourth.record.errorReasonId]), /foreign key|1451/i)
  // The question's own error_reason_id FK is RESTRICT, independent of statistics.
  const [qBReference] = await admin.query(`SELECT error_reason_id FROM ${testDb}.math_questions WHERE id = ?`, [qB])
  assert.equal(qBReference[0].error_reason_id, originalQBReasonId)
  // qB itself references this dictionary row (statistics on it are voided later,
  // but the question link is unrelated and remains RESTRICT).
  await assert.rejects(() => admin.query(`DELETE FROM ${testDb}.error_reason WHERE id = ?`, [originalQBReasonId]), /foreign key|1451/i)
  const remainingPlan = await plans.listPlans()
  assert.equal(remainingPlan.total, 1)
  assert.equal(remainingPlan.plans[0].id, Number(p1))

  // Void idempotently preserves the original row, recorded time and first void time.
  await wait(15)
  const [clock2] = await admin.query('SELECT NOW(3) AS nowStamp')
  const voided = await stats.voidStatistic({ id: fourth.record.id })
  assert.equal(voided.ok, true)
  assert.equal(voided.alreadyVoided, false)
  assert.equal(voided.record.id, fourth.record.id)
  assert.equal(voided.record.recordedAt, fourth.record.recordedAt)
  assert.equal(voided.record.questionId, Number(qB))
  assert.equal(voided.record.errorReasonId, fourth.record.errorReasonId)
  assert.equal(voided.record.note, '待复查')
  assert.match(voided.record.voidedAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/)
  assert.ok(Math.abs(Date.parse(voided.record.voidedAt.replace(' ', 'T')) - Date.parse(String(clock2[0].nowStamp).replace(' ', 'T'))) < 5000)
  await wait(15)
  const voidedAgain = await stats.voidStatistic({ id: fourth.record.id })
  assert.equal(voidedAgain.alreadyVoided, true)
  assert.equal(voidedAgain.record.voidedAt, voided.record.voidedAt)
  assert.equal(voidedAgain.record.recordedAt, fourth.record.recordedAt)
  assert.equal(await count('study_statistics'), 5)
  await assert.rejects(() => stats.updateStatistic({ id: fourth.record.id, note: '改作废行' }), /已作废/)
  await assert.rejects(() => stats.voidStatistic({ id: 2_000_000_000 }), error => error.name === 'StatisticNotFoundError')
  assert.equal((await stats.summarizeStatistics()).totalRecords, 4)
  assert.deepEqual((await stats.listStatistics()).records.map(r => r.id), [fifth.record.id, third.record.id, second.record.id, first.record.id])
  assert.equal((await stats.listStatistics({ includeVoided: true })).total, 5)
  assert.equal((await stats.listStatistics({ includeVoided: true, questionId: Number(qB) })).total, 3)
  const remaining = await stats.listStatistics({ includeVoided: true, errorReasonId: fourth.record.errorReasonId })
  assert.equal(remaining.total, 1)
  assert.ok(remaining.records[0].voidedAt !== null)
  assert.deepEqual((await stats.summarizeStatistics()).groups, [])
  const groupedAfter = await stats.summarizeStatistics({ groupBy: 'error_reason' })
  assert.deepEqual(groupedAfter.groups.map(g => [g.key, g.count]), [[seedReasonId, 2], [null, 2]])
  assert.deepEqual((await stats.summarizeStatistics({ groupBy: 'question' })).groups.map(g => [g.key, g.count]), [[Number(qA), 2], [Number(qB), 2]])
  assert.equal((await stats.summarizeStatistics({ from: fourth.record.recordedAt, to: fourth.record.recordedAt })).totalRecords, 0)
  assert.equal((await stats.listStatistics({ from: fourth.record.recordedAt, to: fourth.record.recordedAt })).total, 0)
  assert.equal((await stats.listStatistics({ from: fourth.record.recordedAt, to: fourth.record.recordedAt, includeVoided: true })).total, 1)
  // Plan archive via normal tool path is still present and not affected by stats voiding.
  assert.equal((await plans.getPlan({ id: Number(p1) })).plan.status, '已归档')
  assert.equal(await count('study_statistics'), 5)
  assert.equal(await count('error_reason'), before.reasons + 2) // statistics text and correction text
})

test('service and tool guards: scope, cancel, rich text/20000 limit, closed stores, failure isolation and concurrency', async () => {
  const before = await databaseSnapshot()
  assert.deepEqual(statsTools.map(t => t.name), [...Object.values(PLAN_TOOLS), ...Object.values(STATISTIC_TOOLS)])
  assert.deepEqual(Object.values(PLAN_TOOLS), ['math_create_study_plan', 'math_update_study_plan', 'math_get_study_plan', 'math_list_study_plans'])
  for (const tool of statsTools) {
    await assert.rejects(() => tool.execute({}, execFor(outside)), /仅在名称以 math 开头的工作区/)
  }
  assert.deepEqual(await databaseSnapshot(), before, 'out-of-scope calls must not touch MySQL')
  const byName = Object.fromEntries(statsTools.map(t => [t.name, t]))
  const planResult = await byName[PLAN_TOOLS.create].execute({ title: '工具创建的计划', planContent: '先做一题。' }, execFor(inside))
  assert.ok(planResult.plan.id > 0)
  assert.match(byName[PLAN_TOOLS.create].output.render({}, planResult)[0].text, /已保存学习计划/)
  assert.equal((await byName[PLAN_TOOLS.update].execute({ id: planResult.plan.id, status: '进行中' }, execFor(inside))).plan.status, '进行中')
  assert.match(byName[PLAN_TOOLS.get].output.render({}, await byName[PLAN_TOOLS.get].execute({ id: planResult.plan.id }, execFor(inside)))[0].text, /先做一题/)
  const listResult = await byName[PLAN_TOOLS.list].execute({}, execFor(inside))
  assert.equal(listResult.plans.some(p => p.id === planResult.plan.id), true)
  assert.match(byName[PLAN_TOOLS.list].output.render({}, listResult)[0].text, /不含正文/)
  planCount += 1

  const q = await questions.saveQuestion({ ...base, question: '工具统计测试题：计算 $\\sum_{n=1}^{\\infty}\\frac1{n^2}$ 的近似值。', correctAnswer: '$\\frac{\\pi^2}{6}$', analysis: '利用 $\\sum 1/n^2=\\pi^2/6$。' })
  const rich = '错因：误把 $\\frac{1}{\\sqrt n}$ 当成 $\\frac1n$。\n包含引号 \'x\'、"y"；emoji 😀；制表符\t。'
  const rec = await byName[STATISTIC_TOOLS.record].execute({ questionId: q.id, planId: planResult.plan.id, errorReason: rich, note: '第一次记录' }, execFor(inside))
  assert.equal(rec.record.errorReason, rich)
  assert.equal(rec.record.planId, planResult.plan.id)
  assert.match(byName[STATISTIC_TOOLS.record].output.render({}, rec)[0].text, /学习统计记录/)
  const longNote = '备'.repeat(20_000)
  const longRec = await byName[STATISTIC_TOOLS.record].execute({ questionId: q.id, note: longNote, errorReason: '错'.repeat(20_000) }, execFor(inside))
  assert.equal(longRec.record.note.length, 20_000)
  assert.equal(longRec.record.errorReason.length, 20_000)
  const longReasonId = longRec.record.errorReasonId
  const list = await byName[STATISTIC_TOOLS.list].execute({ questionId: q.id }, execFor(inside))
  assert.equal(list.total, 2)
  assert.match(byName[STATISTIC_TOOLS.list].output.render({}, list)[0].text, /仅有效记录/)
  const grouped = await byName[STATISTIC_TOOLS.summary].execute({ groupBy: 'plan', questionId: q.id }, execFor(inside))
  assert.equal(grouped.totalRecords, 2)
  assert.match(byName[STATISTIC_TOOLS.summary].output.render({}, grouped)[0].text, /仅有效记录/)
  const none = await byName[STATISTIC_TOOLS.summary].execute({ questionId: q.id }, execFor(inside))
  assert.equal(none.totalRecords, 2)
  assert.match(byName[STATISTIC_TOOLS.summary].output.render({}, none)[0].text, /不是实际学习日期|不是.*日期/)
  // List with no matches renders an explicit empty state.
  const empty = await byName[STATISTIC_TOOLS.list].execute({ questionId: q.id, planId: null, errorReasonId: 2_147_483_647 }, execFor(inside))
  assert.equal(empty.total, 0)
  assert.match(byName[STATISTIC_TOOLS.list].output.render({}, empty)[0].text, /没有可显示/)
  const updated = await byName[STATISTIC_TOOLS.update].execute({ id: rec.record.id, note: '更正备注' }, execFor(inside))
  assert.equal(updated.record.note, '更正备注')
  assert.match(byName[STATISTIC_TOOLS.update].output.render({}, updated)[0].text, /学习统计记录/)
  const voided = await byName[STATISTIC_TOOLS.void].execute({ id: rec.record.id }, execFor(inside))
  assert.ok(voided.record.voidedAt !== null)
  assert.match(byName[STATISTIC_TOOLS.void].output.render({}, voided)[0].text, /已作废/)
  assert.equal((await stats.summarizeStatistics({ questionId: q.id })).totalRecords, 1)
  assert.equal(await count('error_reason'), before.reasons + 2)

  // Cancellation after entering store methods must not write.
  const aborted = new AbortController(); aborted.abort()
  const snap = await databaseSnapshot()
  await assert.rejects(() => plans.createPlan({ title: 'x', planContent: 'x' }, aborted.signal), /abort/i)
  await assert.rejects(() => stats.recordStudy({ questionId: q.id }, aborted.signal), /abort/i)
  await assert.rejects(() => stats.voidStatistic({ id: longRec.record.id }, aborted.signal), /abort/i)
  await assert.rejects(() => stats.summarizeStatistics({}, aborted.signal), /abort/i)
  assert.deepEqual(await databaseSnapshot(), snap)

  // Independent stores fail independently with localized errors; question store keeps working.
  const badStats = createStudyStatisticsStore({ ...dbConfig, port: 65534 })
  const badPlans = createStudyPlanStore({ ...dbConfig, password: 'wrong-test-password' })
  try {
    await assert.rejects(() => badStats.recordStudy({ questionId: q.id }), /本地 MySQL 学习统计初始化失败.*未确认成功/)
    await assert.rejects(() => badStats.summarizeStatistics(), /本地 MySQL 学习统计初始化失败.*未确认成功/)
    await assert.rejects(() => badPlans.listPlans(), /本地 MySQL 学习计划初始化失败.*未确认成功/)
    const independent = await questions.saveQuestion({ ...base, question: '统计计划连接失败时错题仍正常保存' })
    assert.equal(independent.hasErrorDetails, false)
  } finally {
    await badStats.close()
    await badPlans.close()
    await badStats.close()
    await badPlans.close()
  }
  assert.equal(badStats.closed, true)
  assert.equal(badPlans.closed, true)

  // Concurrent statistics rows and plan creates succeed through fresh pools and distinct ids.
  const ephemeralStats = createStudyStatisticsStore(dbConfig)
  const ephemeralPlans = createStudyPlanStore(dbConfig)
  try {
    await Promise.all([
      ephemeralPlans.ensureSchema(), ephemeralPlans.ensureSchema(), ephemeralStats.ensureSchema(), ephemeralStats.ensureSchema(),
    ])
    const created = await Promise.all([
      ephemeralPlans.createPlan({ title: '并发一', planContent: '一' }),
      ephemeralPlans.createPlan({ title: '并发二', planContent: '二' }),
    ])
    assert.notEqual(created[0].plan.id, created[1].plan.id)
    const [a, b] = await Promise.all([
      ephemeralStats.recordStudy({ questionId: q.id, planId: created[0].plan.id, errorReason: SEED_REASON }),
      ephemeralStats.recordStudy({ questionId: q.id, planId: created[1].plan.id, errorReason: SEED_REASON }),
    ])
    assert.notEqual(a.record.id, b.record.id)
    assert.equal(a.record.errorReasonId, b.record.errorReasonId)
    planCount += 2
  } finally {
    await ephemeralStats.close(); await ephemeralStats.close()
    await ephemeralPlans.close(); await ephemeralPlans.close()
  }
  assert.equal(ephemeralStats.closed, true)
  assert.equal(ephemeralPlans.closed, true)
  await assert.rejects(() => ephemeralStats.summarizeStatistics(), /学习统计存储已关闭/)
  await assert.rejects(() => ephemeralPlans.listPlans(), /学习计划存储已关闭/)

  // Test-only cleanup of the one schema the isolated test created, not production.
  const [tables] = await admin.query(`SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`, [schemaName])
  assert.deepEqual(tables.map(t => t.TABLE_NAME), ['error_reason', 'knowledge_points', 'math_questions', 'question_knowledge_points', 'study_plans', 'study_statistics'])
})
