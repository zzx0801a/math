import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import mysql from 'mysql2/promise'
import { normalizeConfig } from '../prompt.js'
import { normalizeNewQuestion, normalizeQuestionUpdate } from '../question-validation.js'
import { createQuestionStore } from '../question-store.js'
import { createQuestionTools, SAVE_QUESTION_TOOL, UPDATE_QUESTION_TOOL, LIST_KNOWLEDGE_POINTS_TOOL, CREATE_KNOWLEDGE_POINT_TOOL } from '../question-tools.js'
import { normalizeKnowledgePoints, normalizeKnowledgePointName, normalizeKnowledgePointList, KNOWLEDGE_POINT_LIMITS } from '../knowledge-points.js'

const dbConfig = normalizeConfig({
  host: '127.0.0.1', port: 3306, user: 'root', password: '1234',
  database: `math_test_${process.pid}_${randomBytes(6).toString('hex')}`,
})
const storage = { host: dbConfig.host, port: dbConfig.port, user: dbConfig.user, password: dbConfig.password }
const testDb = `\`${dbConfig.database}\``
const migrationDbName = `${dbConfig.database}_legacy`
const migrationDb = `\`${migrationDbName}\``
const migrationSql = new URL('../migrations/002_math_questions_error_reason_fk.sql', import.meta.url)

function runMigrationSql(database, sql) {
  const client = process.env.MYSQL_EXE ?? 'C:\\development\\MySQL Server 9.7\\bin\\mysql.exe'
  const result = spawnSync(client, [
    '--protocol=TCP', `--host=${dbConfig.host}`, `--port=${dbConfig.port}`, `--user=${dbConfig.user}`,
    '--default-character-set=utf8mb4', '--batch', '--raw', database,
  ], {
    input: sql,
    encoding: 'utf8',
    env: { ...process.env, MYSQL_PWD: dbConfig.password },
    timeout: 20_000,
  })
  if (result.error) throw result.error
  return result
}

const base = {
  question: '求曲线 $y=x^2$ 与直线 $y=x$ 围成区域的面积。',
  correctAnswer: '1/6',
  analysis: '两交点横坐标为 0、1；在 (0,1) 上 x ≥ x²，故面积 = ∫₀¹(x−x²)dx = 1/6。',
  // Filled with real existing IDs from the explicit create calls in test.before.
  knowledgePoints: [],
}
let basePoints

const linkRows = async id => (await admin.query(
  `SELECT q.id, q.name FROM ${testDb}.question_knowledge_points qkp JOIN ${testDb}.knowledge_points q ON q.id = qkp.knowledge_point_id WHERE qkp.question_id = ? ORDER BY q.id`, [id],
))[0]
const count = async table => Number((await admin.query(`SELECT COUNT(*) AS n FROM ${testDb}.\`${table}\``))[0][0].n)
const databaseSnapshot = async () => ({
  questions: await count('math_questions'), reasons: await count('error_reason'),
  knowledgePoints: await count('knowledge_points'), links: await count('question_knowledge_points'),
})

let admin
let store
const workspaces = [{ title: 'math-test-fixture', sessionIds: ['session-in'] }, { title: 'other', sessionIds: ['session-out'] }]
const allowedAgent = { session: { id: 'session-in' } }
const deniedAgent = { session: { id: 'session-out' } }
const execFor = agent => ({ agent, signal: new AbortController().signal, prefix: dbConfig.workspacePrefix })

test.before(async () => {
  try {
    admin = await mysql.createConnection({ ...storage, connectTimeout: 5000, dateStrings: true })
  } catch (error) {
    throw new Error(`MySQL integration requires the local test server: ${error.message}`, { cause: error })
  }
  const [existing] = await admin.query('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [dbConfig.database])
  assert.equal(existing.length, 0, 'test database name must be fresh')
  store = createQuestionStore(dbConfig)
  const area = await store.createKnowledgePoint({ name: '定积分求平面图形面积' })
  const calc = await store.createKnowledgePoint({ name: '定积分计算' })
  assert.equal(area.created, true)
  assert.equal(calc.created, true)
  assert.deepEqual([area.knowledgePoint.id, calc.knowledgePoint.id], [1, 2])
  basePoints = Object.freeze([area.knowledgePoint, calc.knowledgePoint])
  base.knowledgePoints = Object.freeze(basePoints.map(point => point.id))
})

test.after(async () => {
  try {
    try { await store?.close() } finally {
      if (admin !== undefined) {
        assert.match(dbConfig.database, /^math_test_\d+_[a-f0-9]+$/, 'only the freshly generated test DB can be dropped')
        await admin.query(`DROP DATABASE IF EXISTS ${testDb}`)
      }
    }
  } finally {
    if (admin !== undefined) await admin.end()
  }
})

test.after(async () => {
  // Only remove the extra database created by this test file, never a user's schema.
  if (admin === undefined) return
  assert.match(migrationDbName, /^math_test_\d+_[a-f0-9]+_legacy$/)
  const check = await mysql.createConnection({ ...storage, connectTimeout: 5000 })
  try { await check.query(`DROP DATABASE IF EXISTS ${migrationDb}`) } finally { await check.end() }
})

test('normalization: fresh questions may omit nullable error details; paired updates and clearing are explicit', () => {
  const omitted = normalizeNewQuestion(base)
  assert.equal(omitted.wrongAnswer, null)
  assert.equal(omitted.errorReason, null)
  assert.deepEqual(omitted.knowledgePoints, base.knowledgePoints)
  const explicitNull = normalizeNewQuestion({ ...base, wrongAnswer: null, errorReason: null })
  assert.equal(explicitNull.wrongAnswer, null)
  assert.equal(explicitNull.errorReason, null)
  for (const partial of [{ wrongAnswer: '2/3' }, { errorReason: '计算错误' }, { wrongAnswer: '2/3', errorReason: null }, { wrongAnswer: null, errorReason: '计算错误' }]) {
    assert.throws(() => normalizeNewQuestion({ ...base, ...partial }), /错误答案|错误原因/)
  }
  for (const field of ['question', 'correctAnswer', 'analysis']) {
    assert.throws(() => normalizeNewQuestion({ ...base, [field]: '   ' }), /不能为空/)
    assert.throws(() => normalizeNewQuestion({ ...base, [field]: null }), /必须是字符串/)
  }
  // The retired singular field is rejected, and the required replacement must
  // be a nonempty array of existing positive integer dictionary IDs.
  assert.throws(() => normalizeNewQuestion({ question: base.question, correctAnswer: base.correctAnswer, analysis: base.analysis, knowledgePoint: 'old' }), /不支持的字段.*knowledgePoint/)
  const { knowledgePoints: _requiredPoints, ...withoutPoints } = base
  assert.throws(() => normalizeNewQuestion(withoutPoints), /knowledgePoints/)
  const invalidArrays = [
    null, undefined, '1', '1,2', '定积分计算', 123, {}, { 0: 1 },
    [null], [undefined], [''], ['1'], ['定积分计算'], [{ id: 1 }], [true], [1, '2'], [1, null],
    [0], [0, 1], [-1], [1.5], [NaN], [Infinity], [4294967296], [Number.MAX_SAFE_INTEGER + 1], [], Array(11).fill(1),
  ]
  for (const bad of invalidArrays) {
    assert.throws(() => normalizeKnowledgePoints(bad), /knowledgePoints|考点|1 到 10|正整数 ID|不能是名称|1–4294967295/)
  }
  assert.deepEqual(normalizeKnowledgePoints([2, 1, 2, 1]), [1, 2])
  assert.ok(Object.isFrozen(normalizeKnowledgePoints([2, 1])))
  assert.deepEqual(normalizeKnowledgePoints([4294967295]), [4294967295])
  assert.deepEqual(normalizeKnowledgePoints(Array.from({ length: 10 }, () => 7)), [7])
  // Only the standalone creation operation trims one canonical name.
  assert.equal(normalizeKnowledgePointName({ name: '  定积分计算  ' }), '定积分计算')
  assert.equal(normalizeKnowledgePointName({ name: 'R²' }), 'R²')
  const name255 = '考'.repeat(253) + '😀'
  assert.equal(name255.length, 255)
  assert.equal(normalizeKnowledgePointName({ name: ` ${name255} ` }), name255)
  assert.throws(() => normalizeKnowledgePointName({ name: '   ' }), /不能为空/)
  assert.throws(() => normalizeKnowledgePointName({ name: 'x'.repeat(256) }), /255/)
  for (const bad of [null, undefined, [], '新考点', 12, {}, { name: 3 }, { name: ['新考点'] }, { name: null }, { name: '新考点', id: 2 }, { name: '新考点', knowledgePoints: [1] }]) {
    assert.throws(() => normalizeKnowledgePointName(bad), /新建考点|name|不支持/)
  }
  for (const bad of [null, [], 'query', 1, { query: 3 }, { query: '积分' }, { limit: 0 }, { limit: 101 }, { limit: '10' }, { limit: 1.5 }, { offset: -1 }, { offset: 1.5 }, { offset: '0' }, { offset: null }, { other: 1 }]) {
    assert.throws(() => normalizeKnowledgePointList(bad), /考点列表|offset|limit|不支持/)
  }
  assert.deepEqual(normalizeKnowledgePointList(), { limit: 50, offset: 0 })
  assert.deepEqual(normalizeKnowledgePointList({ limit: 1, offset: 0 }), { limit: 1, offset: 0 })
  assert.deepEqual(normalizeKnowledgePointList({ limit: 100, offset: 123456 }), { limit: 100, offset: 123456 })
  assert.throws(() => normalizeQuestionUpdate({ id: 1, knowledgePoint: '旧字段' }), /不支持的字段/)
  assert.throws(() => normalizeQuestionUpdate({ id: 1, knowledgePoints: '单个名称或1,2' }), /数组/)
  assert.deepEqual(normalizeQuestionUpdate({ id: 1, knowledgePoints: [2, 1, 2] }), { id: 1, patch: { knowledgePoints: [1, 2] } })
  assert.equal(KNOWLEDGE_POINT_LIMITS.perQuestion, 10)
  assert.throws(() => normalizeNewQuestion({ ...base, question: 'x'.repeat(100_001) }), /100000/)
  assert.throws(() => normalizeNewQuestion({ ...base, errorTime: 'now' }), /不支持的字段/)
  assert.deepEqual(normalizeQuestionUpdate({ id: 1, wrongAnswer: 'w', errorReason: 'r' }), { id: 1, patch: { wrongAnswer: 'w', errorReason: 'r' } })
  assert.deepEqual(normalizeQuestionUpdate({ id: 1, wrongAnswer: null, errorReason: null }), { id: 1, patch: { wrongAnswer: null, errorReason: null } })
  assert.throws(() => normalizeQuestionUpdate({ id: 1, wrongAnswer: '' }), /同时提供/)
  assert.throws(() => normalizeQuestionUpdate({ id: 1 }), /至少提供/)
  for (const id of [0, -1, 1.5, '1', null]) assert.throws(() => normalizeQuestionUpdate({ id, analysis: 'x' }), /id/)
})

test('inserts, appends mistake details, updates a single row, and stores true SQL NULLs', async () => {
  // The first save lazily creates only the remaining two tables. The dictionary
  // and its two IDs were inserted explicitly in before; saves insert no rows there.
  const secondPoint = (await store.createKnowledgePoint({ name: '等价无穷小' })).knowledgePoint
  const dictionaryBeforeSave = await admin.query(`SELECT * FROM ${testDb}.knowledge_points ORDER BY id`)
  const first = await store.saveQuestion({ ...base, question: '  ' + base.question + '  ' })
  const second = await store.saveQuestion({ ...base, question: '第二题：求 $\\lim_{x\\to 0}\\frac{\\sin x}{x}$。', correctAnswer: '1', analysis: '利用等价无穷小。', knowledgePoints: [secondPoint.id] })
  assert.deepEqual((await admin.query(`SELECT * FROM ${testDb}.knowledge_points ORDER BY id`))[0], dictionaryBeforeSave[0], 'saving questions never inserts/modifies dictionary rows')
  await store.ensureSchema()
  const [allTables] = await admin.query(`SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`, [dbConfig.database])
  assert.deepEqual(allTables.map(t => t.TABLE_NAME), ['error_reason', 'knowledge_points', 'math_questions', 'question_knowledge_points'])
  const [schema] = await admin.query(`SELECT TABLE_COLLATION, ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'math_questions'`, [dbConfig.database])
  assert.equal(schema[0].ENGINE, 'InnoDB')
  assert.match(schema[0].TABLE_COLLATION, /^utf8mb4/)
  const [columns] = await admin.query(`SELECT COLUMN_NAME, IS_NULLABLE, COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'math_questions' ORDER BY ORDINAL_POSITION`, [dbConfig.database])
  assert.deepEqual(columns.map(c => c.COLUMN_NAME), ['id', 'question', 'correct_answer', 'analysis', 'error_time', 'wrong_answer', 'error_reason_id', 'created_at', 'updated_at'])
  const [oldIndex] = await admin.query(`SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'math_questions' AND INDEX_NAME = 'idx_math_questions_knowledge_point'`, [dbConfig.database])
  assert.equal(Number(oldIndex[0].n), 0)
  assert.ok(first.knowledgePoints.length === 2 && second.knowledgePoints.length === 1)
  assert.deepEqual(first.knowledgePoints, basePoints)
  assert.deepEqual(second.knowledgePoints, [secondPoint])
  assert.ok(first.knowledgePoints.every(point => Number.isSafeInteger(point.id) && point.id > 0))
  assert.deepEqual(await linkRows(first.id), first.knowledgePoints)
  assert.deepEqual(await linkRows(second.id), second.knowledgePoints)
  assert.equal(second.knowledgePoints[0].id, 3)
  const [pointColumns] = await admin.query(`SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'knowledge_points' ORDER BY ORDINAL_POSITION`, [dbConfig.database])
  assert.deepEqual(pointColumns.map(c => c.COLUMN_NAME), ['id', 'name'])
  assert.equal(pointColumns[0].COLUMN_TYPE, 'int unsigned')
  assert.equal(pointColumns[1].COLUMN_TYPE, 'varchar(255)')
  assert.equal(pointColumns[1].IS_NULLABLE, 'NO')
  assert.equal(pointColumns[0].EXTRA, 'auto_increment')
  const [linkColumns] = await admin.query(`SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, EXTRA FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'question_knowledge_points' ORDER BY ORDINAL_POSITION`, [dbConfig.database])
  assert.deepEqual(linkColumns.map(c => [c.COLUMN_NAME, c.COLUMN_TYPE, c.IS_NULLABLE, c.EXTRA]), [
    ['question_id', 'bigint unsigned', 'NO', ''], ['knowledge_point_id', 'int unsigned', 'NO', ''],
  ])
  const [linkIndexes] = await admin.query(`SELECT INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'question_knowledge_points' ORDER BY INDEX_NAME, SEQ_IN_INDEX`, [dbConfig.database])
  assert.deepEqual(linkIndexes.map(i => [i.INDEX_NAME, i.NON_UNIQUE, Number(i.SEQ_IN_INDEX), i.COLUMN_NAME]).sort(), [
    ['PRIMARY', 0, 1, 'question_id'], ['PRIMARY', 0, 2, 'knowledge_point_id'],
    ['idx_qkp_knowledge_point', 1, 1, 'knowledge_point_id'], ['idx_qkp_knowledge_point', 1, 2, 'question_id'],
  ].sort())
  const [kpFks] = await admin.query(`SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'question_knowledge_points' AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY CONSTRAINT_NAME`, [dbConfig.database])
  assert.deepEqual(kpFks.map(f => [f.CONSTRAINT_NAME, f.COLUMN_NAME, f.REFERENCED_TABLE_NAME, f.REFERENCED_COLUMN_NAME]), [
    ['fk_qkp_knowledge_point', 'knowledge_point_id', 'knowledge_points', 'id'], ['fk_qkp_question', 'question_id', 'math_questions', 'id'],
  ])
  const [kpRules] = await admin.query(`SELECT CONSTRAINT_NAME, DELETE_RULE, UPDATE_RULE FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'question_knowledge_points' ORDER BY CONSTRAINT_NAME`, [dbConfig.database])
  assert.deepEqual(kpRules.map(r => [r.CONSTRAINT_NAME, r.DELETE_RULE, r.UPDATE_RULE]), [
    ['fk_qkp_knowledge_point', 'RESTRICT', 'RESTRICT'], ['fk_qkp_question', 'RESTRICT', 'RESTRICT'],
  ])
  const [kpUnique] = await admin.query(`SELECT CONSTRAINT_NAME, CONSTRAINT_TYPE FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'knowledge_points' ORDER BY CONSTRAINT_NAME`, [dbConfig.database])
  assert.deepEqual(kpUnique.map(c => [c.CONSTRAINT_NAME, c.CONSTRAINT_TYPE]), [['PRIMARY', 'PRIMARY KEY'], ['uq_knowledge_points_name', 'UNIQUE']])
  assert.equal(columns.find(c => c.COLUMN_NAME === 'wrong_answer').IS_NULLABLE, 'YES')
  assert.equal(columns.find(c => c.COLUMN_NAME === 'error_reason_id').IS_NULLABLE, 'YES')
  assert.equal(columns.find(c => c.COLUMN_NAME === 'error_reason_id').COLUMN_TYPE, 'int')
  const [questionFk] = await admin.query('SELECT CONSTRAINT_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL', [dbConfig.database, 'math_questions', 'error_reason_id'])
  assert.deepEqual(questionFk.map(row => [row.CONSTRAINT_NAME, row.REFERENCED_TABLE_NAME, row.REFERENCED_COLUMN_NAME]), [['fk_math_questions_error_reason', 'error_reason', 'id']])
  const [deleteRule] = await admin.query('SELECT DELETE_RULE FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ? AND CONSTRAINT_NAME = ?', [dbConfig.database, 'fk_math_questions_error_reason'])
  assert.equal(deleteRule[0].DELETE_RULE, 'RESTRICT')
  assert.match(columns.find(c => c.COLUMN_NAME === 'error_time').COLUMN_TYPE, /^datetime\(3\)/i)
  assert.ok(first.ok && first.id > 0 && first.hasErrorDetails === false)
  assert.ok(second.id > first.id)
  const [before] = await admin.query(`SELECT * FROM ${testDb}.math_questions WHERE id IN (?, ?) ORDER BY id`, [first.id, second.id])
  assert.equal(before.length, 2)
  assert.equal(before[0].question, base.question)
  assert.equal(before[0].correct_answer, '1/6')
  assert.equal(before[0].wrong_answer, null)
  assert.equal(before[0].error_reason_id, null)
  assert.equal(before[1].wrong_answer, null)
  assert.equal(before[1].error_reason_id, null)
  // Verify both the raw driver result and SQL IS NULL; an empty string would fail these checks.
  const [nullCheck] = await admin.query(`SELECT SUM(wrong_answer IS NULL) AS nullWrong, SUM(error_reason_id IS NULL) AS nullReason FROM ${testDb}.math_questions WHERE id IN (?, ?)`, [first.id, second.id])
  assert.equal(Number(nullCheck[0].nullWrong), 2)
  assert.equal(Number(nullCheck[0].nullReason), 2)

  await new Promise(resolve => setTimeout(resolve, 25))
  const appended = await store.updateQuestion({ id: first.id, wrongAnswer: '1/3', errorReason: '把交点纵坐标直接当作积分上限' })
  assert.deepEqual(appended, { ok: true, id: first.id, errorTime: before[0].error_time, hasErrorDetails: true, errorReasonId: 1, knowledgePoints: first.knowledgePoints })
  const [after] = await admin.query(`SELECT * FROM ${testDb}.math_questions WHERE id = ?`, [first.id])
  assert.equal(after.length, 1)
  assert.equal(after[0].wrong_answer, '1/3')
  assert.equal(after[0].error_reason_id, appended.errorReasonId)
  assert.equal(Number(after[0].error_reason_id), 1)
  const [dictionary] = await admin.query(`SELECT id, reason FROM ${testDb}.error_reason WHERE id = ?`, [appended.errorReasonId])
  assert.equal(dictionary[0].reason, '把交点纵坐标直接当作积分上限')
  assert.equal(after[0].correct_answer, before[0].correct_answer)
  assert.equal(after[0].analysis, before[0].analysis)
  assert.deepEqual(await linkRows(first.id), first.knowledgePoints, 'adding mistake details and editing analysis leaves links unchanged')
  const [dictionaryAfter] = await admin.query(`SELECT reason FROM ${testDb}.error_reason WHERE id = ?`, [appended.errorReasonId])
  assert.equal(dictionaryAfter[0].reason, '把交点纵坐标直接当作积分上限')
  assert.equal(after[0].error_time instanceof Date ? after[0].error_time.getTime() : after[0].error_time, before[0].error_time instanceof Date ? before[0].error_time.getTime() : before[0].error_time)
  const [count] = await admin.query(`SELECT COUNT(*) AS count FROM ${testDb}.math_questions`)
  assert.equal(Number(count[0].count), 2)

  // No-op patch succeeds; id not found does not create a row.
  const noop = await store.updateQuestion({ id: first.id, analysis: base.analysis })
  assert.equal(noop.ok, true)
  await assert.rejects(() => store.updateQuestion({ id: 2147483647, analysis: 'x' }), error => error.name === 'QuestionNotFoundError')
  const [countAgain] = await admin.query(`SELECT COUNT(*) AS count FROM ${testDb}.math_questions`)
  assert.equal(Number(countAgain[0].count), 2)
})

test('preserves UTF-8, emoji, LaTeX backslashes, line breaks, quotes and NULL clearing; rejects injection safely', async () => {
  const trickyNames = ['不定积分', '定积分的计算', "引号'与\\反斜杠；😀"]
  // The new canonical dictionary names are created explicitly, separate from saving.
  const trickyPoints = []
  for (const name of trickyNames) trickyPoints.push((await store.createKnowledgePoint({ name })).knowledgePoint)
  const tricky = {
    question: "设 $f'(x)=x^2$，求 $\\int_0^1 f(x)\\,dx$。\n注意：'单引号' 与 \"双引号\" 均属于题面；😀",
    correctAnswer: '$\\frac{1}{12}+C$',
    analysis: '第一行：求原函数。\n第二行：代入上下限。\r\n保留制表符\t。',
    knowledgePoints: trickyPoints.map(point => point.id),
    wrongAnswer: '$-1$；符号写反',
    errorReason: "漏写任意常数 C 的同类错误？不是；应为 '符号错误'。",
  }
  const stored = await store.saveQuestion(tricky)
  const [rows] = await admin.query(`SELECT * FROM ${testDb}.math_questions WHERE id = ?`, [stored.id])
  assert.equal(rows[0].question, tricky.question)
  assert.equal(rows[0].correct_answer, tricky.correctAnswer)
  assert.equal(rows[0].analysis, tricky.analysis)
  assert.deepEqual(await linkRows(stored.id), stored.knowledgePoints)
  assert.deepEqual(stored.knowledgePoints, trickyPoints)
  assert.equal(rows[0].wrong_answer, tricky.wrongAnswer)
  assert.equal(rows[0].error_reason_id, stored.errorReasonId)
  const cleared = await store.updateQuestion({ id: stored.id, wrongAnswer: null, errorReason: null })
  assert.equal(cleared.hasErrorDetails, false)
  assert.equal(cleared.errorReasonId, null)
  assert.deepEqual(cleared.knowledgePoints, stored.knowledgePoints)
  const [again] = await admin.query(`SELECT wrong_answer, error_reason_id FROM ${testDb}.math_questions WHERE id = ?`, [stored.id])
  assert.equal(again[0].wrong_answer, null)
  assert.equal(again[0].error_reason_id, null)
  // Attempt SQL injection only as bound data, and confirm the schema is unharmed.
  const inject = "x'); DROP TABLE math_questions; --"
  const safePointNames = [inject, "另一个'); DELETE FROM question_knowledge_points; --"]
  const safePoints = []
  for (const name of safePointNames) safePoints.push((await store.createKnowledgePoint({ name })).knowledgePoint)
  const value = await store.saveQuestion({ ...base, question: '注入文本只当数据', knowledgePoints: safePoints.map(point => point.id), wrongAnswer: inject, errorReason: inject })
  const [check] = await admin.query(`SELECT wrong_answer, error_reason_id FROM ${testDb}.math_questions WHERE id = ?`, [value.id])
  assert.equal(check[0].wrong_answer, inject)
  assert.deepEqual(value.knowledgePoints, safePoints)
  assert.deepEqual((await linkRows(value.id)).map(p => p.name).sort(), [...safePointNames].sort())
  assert.equal(value.knowledgePoints.length, 2)
  assert.equal(check[0].error_reason_id, value.errorReasonId)
  assert.equal(value.errorReasonId !== null, true)
  const [injectReason] = await admin.query(`SELECT reason FROM ${testDb}.error_reason WHERE id = ?`, [value.errorReasonId])
  assert.equal(injectReason[0].reason, inject)
  const [table] = await admin.query(`SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('math_questions', 'knowledge_points', 'question_knowledge_points')`, [dbConfig.database])
  assert.equal(Number(table[0].n), 3)
})

test('tool layer writes only in a matching workspace and returns real persisted id/time', async () => {
  const isAllowed = agent => workspaces.some(w => w.title.startsWith('math') && w.sessionIds.includes(agent?.session?.id))
  const tools = createQuestionTools(store, isAllowed, 'math')
  assert.deepEqual(tools.map(t => t.name), [SAVE_QUESTION_TOOL, UPDATE_QUESTION_TOOL, LIST_KNOWLEDGE_POINTS_TOOL, CREATE_KNOWLEDGE_POINT_TOOL])
  for (const tool of tools) {
    await assert.rejects(() => tool.execute({}, execFor(deniedAgent)), /仅在名称以 math 开头的工作区/)
  }
  const [save, update, listPoints] = tools
  const value = await save.execute({ ...base, analysis: '模型这次只要求记录；无错误解法。' }, execFor(allowedAgent))
  assert.equal(value.hasErrorDetails, false)
  const rendered = save.output.render({}, value)[0].text
  assert.match(rendered, new RegExp(`#${value.id}`))
  assert.match(rendered, /NULL/)
  assert.match(rendered, /\d{4}-\d{2}-\d{2}/)
  assert.match(rendered, /考点：/)
  assert.match(rendered, /定积分求平面图形面积/)
  const [rows] = await admin.query(`SELECT wrong_answer, error_reason_id FROM ${testDb}.math_questions WHERE id = ?`, [value.id])
  assert.equal(rows[0].wrong_answer, null)
  assert.equal(rows[0].error_reason_id, null)
  const updated = await update.execute({ id: value.id, wrongAnswer: '1/12', errorReason: '漏乘系数 1/2' }, execFor(allowedAgent))
  assert.equal(updated.id, value.id)
  assert.equal(updated.errorTime, value.errorTime)
  assert.equal(updated.hasErrorDetails, true)
  assert.match(update.output.render({}, updated)[0].text, /错误答案与错误原因/)
  const [finalRows] = await admin.query(`SELECT wrong_answer, error_reason_id FROM ${testDb}.math_questions WHERE id = ?`, [value.id])
  assert.equal(finalRows[0].wrong_answer, '1/12')
  assert.equal(finalRows[0].error_reason_id, updated.errorReasonId)
  const [finalReason] = await admin.query(`SELECT reason FROM ${testDb}.error_reason WHERE id = ?`, [finalRows[0].error_reason_id])
  assert.equal(finalReason[0].reason, '漏乘系数 1/2')
  assert.deepEqual(updated.knowledgePoints, value.knowledgePoints)
  // The two base entries, three tricky names and two SQL-like names are already
  // present: save/update above added no canonical entries.
  const beforeLookup = await count('knowledge_points')
  assert.equal(beforeLookup, 8)
  const listResult = await listPoints.execute({}, execFor(allowedAgent))
  assert.equal(listResult.total, 8)
  assert.deepEqual(listResult.knowledgePoints.map(point => point.id), [1, 2, 3, 4, 5, 6, 7, 8])
  assert.deepEqual(listResult.knowledgePoints.slice(0, 3), [...basePoints, { id: 3, name: '等价无穷小' }])
  assert.equal(listResult.hasMore, false)
  assert.equal(listResult.nextOffset, null)
  assert.match(listPoints.output.render({}, listResult)[0].text, /共 8 条/)
  const page = await listPoints.execute({ limit: 3, offset: 0 }, execFor(allowedAgent))
  assert.deepEqual(page.knowledgePoints.map(point => point.id), [1, 2, 3])
  assert.equal(page.total, 8)
  assert.equal(page.count, 3)
  assert.equal(page.hasMore, true)
  assert.equal(page.nextOffset, 3)
  assert.match(listPoints.output.render({}, page)[0].text, /hasMore=true.*offset=3/)
  const tail = await listPoints.execute({ limit: 3, offset: page.nextOffset }, execFor(allowedAgent))
  assert.deepEqual(tail.knowledgePoints.map(point => point.id), [4, 5, 6])
  assert.equal(tail.nextOffset, 6)
  const last = await listPoints.execute({ limit: 3, offset: tail.nextOffset }, execFor(allowedAgent))
  assert.deepEqual(last.knowledgePoints.map(point => point.id), [7, 8])
  assert.equal(last.hasMore, false)
  assert.equal(last.nextOffset, null)
  const emptyTail = await listPoints.execute({ limit: 5, offset: 99 }, execFor(allowedAgent))
  assert.deepEqual(emptyTail.knowledgePoints, [])
  assert.equal(emptyTail.total, 8)
  assert.equal(emptyTail.count, 0)
  assert.equal(emptyTail.hasMore, false)
  assert.equal(emptyTail.nextOffset, null)
  // Listing never changes the dictionary. A text name submitted as an existing-ID list is rejected.
  await assert.rejects(() => listPoints.execute({ query: '积分' }, execFor(deniedAgent)), /仅在名称以 math 开头的工作区/)
  const createPoint = tools.find(tool => tool.name === CREATE_KNOWLEDGE_POINT_TOOL)
  await assert.rejects(() => createPoint.execute({ name: '不允许在范围外创建' }, execFor(deniedAgent)), /仅在名称以 math 开头的工作区/)
  assert.equal(await count('knowledge_points'), beforeLookup)
})

test('knowledge-point dictionary and junction: explicit single-name creation, ID-only reuse, dedupe, 255-char names, fidelity, replacement, isolation and restrictions', async () => {
  const beforeDictionary = await count('knowledge_points')
  const created = []
  for (const name of ['  定积分的几何应用 ', '定积分的物理应用', '换元积分法', '牛顿-莱布尼茨公式']) {
    const result = await store.createKnowledgePoint({ name })
    assert.equal(result.created, true)
    assert.equal(result.knowledgePoint.name, name.trim())
    assert.equal(result.ok, true)
    created.push(result.knowledgePoint)
  }
  const [calc, application, substitution, newton] = created
  assert.deepEqual(created.map(point => point.id), [9, 10, 11, 12])
  assert.equal(await count('knowledge_points'), beforeDictionary + 4)
  // Only explicit create resolves names. Saving accepts IDs and never mutates the dictionary.
  const p1 = await store.saveQuestion({ ...base, question: '多考点题一', knowledgePoints: [application.id, calc.id, application.id] })
  assert.deepEqual(p1.knowledgePoints, [calc, application])
  const p2 = await store.saveQuestion({ ...base, question: '多考点题二', knowledgePoints: [substitution.id, calc.id, substitution.id] })
  const p3 = await store.saveQuestion({ ...base, question: '多考点题三', knowledgePoints: [newton.id] })
  assert.notEqual(p1.id, p2.id)
  assert.equal(await count('knowledge_points'), beforeDictionary + 4, 'saves do not add duplicate or alias dictionary rows')
  assert.deepEqual(p1.knowledgePoints.map(point => point.id), [calc.id, application.id])
  assert.deepEqual(p2.knowledgePoints.map(point => point.id), [calc.id, substitution.id])
  assert.deepEqual(await linkRows(p1.id), p1.knowledgePoints)
  assert.deepEqual(await linkRows(p2.id), p2.knowledgePoints)
  assert.deepEqual(await linkRows(p3.id), p3.knowledgePoints)
  assert.equal((await admin.query(`SELECT COUNT(*) AS n FROM ${testDb}.question_knowledge_points WHERE question_id = ?`, [p1.id]))[0][0].n, 2, 'duplicate IDs never create duplicate links')
  const originalLinksP1 = await linkRows(p1.id)
  const originalLinksP2 = await linkRows(p2.id)
  const originalLinksP3 = await linkRows(p3.id)
  const originalBefore = (await admin.query(`SELECT * FROM ${testDb}.math_questions WHERE id = ?`, [p1.id]))[0][0]
  for (const [bad, pattern] of [
    ['  定积分计算 ', /数组/], ['8', /数组/], ['8,9', /数组/], [null, /数组/], [[], /1 到 10/],
    [[8, null], /正整数 ID/], [['8'], /正整数 ID/], [[8, '9'], /正整数 ID/], [[8, {}], /正整数 ID/],
    [[8, 2_000_000_000], /不存在于 knowledge_points/], [[2_000_000_000, 2_000_000_001], /不存在于/],
    [[0], /正整数 ID/], [[-8], /正整数 ID/], [[8.5], /正整数 ID/], [[4_294_967_296], /正整数 ID/], [Array(11).fill(8), /1 到 10/],
  ]) {
    await assert.rejects(() => store.saveQuestion({ ...base, question: '不应保存的错误考点引用', knowledgePoints: bad }), pattern)
    await assert.rejects(() => store.updateQuestion({ id: p1.id, analysis: '不应写入的部分更新', knowledgePoints: bad }), pattern)
  }
  assert.equal(await count('knowledge_points'), beforeDictionary + 4, 'failed saves/updates create no dictionary entries')
  assert.equal(await count('math_questions'), 8, 'rejected saves add no question')
  assert.deepEqual(await linkRows(p1.id), originalLinksP1)
  assert.deepEqual(await linkRows(p2.id), originalLinksP2)
  assert.deepEqual(await linkRows(p3.id), originalLinksP3)
  assert.equal((await admin.query(`SELECT analysis FROM ${testDb}.math_questions WHERE id = ?`, [p1.id]))[0][0].analysis, originalBefore.analysis)

  // The canonical name operation trims only the edges, says created=false for
  // existing collation-equivalent names and returns the already stored spelling/ID.
  const cased = (await store.createKnowledgePoint({ name: 'Sign Error' })).knowledgePoint
  assert.equal(cased.id, 13)
  const lowerOnly = await store.createKnowledgePoint({ name: 'sign error' })
  assert.equal(lowerOnly.created, false)
  assert.deepEqual(lowerOnly.knowledgePoint, cased)
  assert.equal(await count('knowledge_points'), beforeDictionary + 5)
  const punct = (await store.createKnowledgePoint({ name: '定积分计算。' })).knowledgePoint
  assert.ok(punct.id !== calc.id)
  const fullWidth = await store.createKnowledgePoint({ name: '定积分计算（换序）' })
  const asciiWidth = await store.createKnowledgePoint({ name: '定积分计算(换序)' })
  assert.equal(fullWidth.created, true)
  assert.equal(asciiWidth.created, false)
  assert.deepEqual(asciiWidth.knowledgePoint, fullWidth.knowledgePoint)
  assert.equal(await count('knowledge_points'), beforeDictionary + 7)
  assert.equal((await store.createKnowledgePoint({ name: calc.name })).created, false)
  // A spelling variant does not rename or rewrite the existing dictionary row.
  assert.deepEqual((await admin.query(`SELECT id, name FROM ${testDb}.knowledge_points WHERE id = ?`, [calc.id]))[0][0], { id: calc.id, name: calc.name })

  // Exactly 255 UTF-16 code units is accepted; 256 is rejected before INSERT.
  const name255 = '考'.repeat(253) + '😀'
  assert.equal(name255.length, 255)
  const longName = await store.createKnowledgePoint({ name: ` ${name255} ` })
  assert.equal(longName.created, true)
  const [dbName] = await admin.query(`SELECT CHAR_LENGTH(name) AS chars, LENGTH(name) AS bytes FROM ${testDb}.knowledge_points WHERE id = ?`, [longName.knowledgePoint.id])
  assert.equal(Number(dbName[0].chars), 254)
  assert.ok(Number(dbName[0].bytes) > 255)
  const beforeRejected = await databaseSnapshot()
  for (const [input, pattern] of [[{ name: 'x'.repeat(256) }, /255/], [{ name: '   \n\t' }, /不能为空/], [{ name: '合法考点', id: 1 }, /不支持的字段/], [{ name: ['合法', '合规'] }, /字符串/], [{ name: null }, /字符串/], [{}, /name/], ['合法名称', /对象/]]) {
    await assert.rejects(() => store.createKnowledgePoint(input), pattern)
  }
  assert.deepEqual(await databaseSnapshot(), beforeRejected)

  // Reordering an existing set or repeating its IDs is the same set; update is ID-only.
  await new Promise(resolve => setTimeout(resolve, 15))
  const reordered = await store.updateQuestion({ id: p1.id, knowledgePoints: [application.id, calc.id, application.id] })
  assert.deepEqual(reordered.knowledgePoints, originalLinksP1)
  assert.deepEqual(await linkRows(p1.id), originalLinksP1)
  assert.equal((await admin.query(`SELECT updated_at FROM ${testDb}.math_questions WHERE id = ?`, [p1.id]))[0][0].updated_at, originalBefore.updated_at)
  // Update with no knowledgePoints keeps the whole set even when editing other fields.
  const otherEdit = await store.updateQuestion({ id: p1.id, analysis: '只更正解析，不改关联。', wrongAnswer: '新错解', errorReason: '新的错因' })
  assert.deepEqual(otherEdit.knowledgePoints, originalLinksP1)
  assert.deepEqual(await linkRows(p1.id), originalLinksP1)
  const questionAfterOther = (await admin.query(`SELECT * FROM ${testDb}.math_questions WHERE id = ?`, [p1.id]))[0][0]
  assert.equal(otherEdit.errorTime, originalBefore.error_time)
  assert.equal(questionAfterOther.created_at, originalBefore.created_at)
  assert.deepEqual(p2.knowledgePoints, await linkRows(p2.id))
  assert.deepEqual(p3.knowledgePoints, await linkRows(p3.id))
  // Replacement removes only old links for this question and inserts only IDs
  // supplied (never creates another canonical row, never edits unrelated questions).
  await new Promise(resolve => setTimeout(resolve, 15))
  const dictionaryBeforeReplace = await admin.query(`SELECT * FROM ${testDb}.knowledge_points ORDER BY id`)
  const replaced = await store.updateQuestion({ id: p1.id, knowledgePoints: [newton.id, substitution.id, application.id, application.id] })
  assert.deepEqual(replaced.knowledgePoints, [application, substitution, newton], 'returned IDs/names are sorted ascending and use existing rows')
  assert.equal(replaced.id, p1.id)
  assert.equal(replaced.errorTime, originalBefore.error_time)
  assert.equal(replaced.errorReasonId, otherEdit.errorReasonId)
  assert.deepEqual(await linkRows(p1.id), replaced.knowledgePoints)
  assert.deepEqual(await linkRows(p2.id), originalLinksP2)
  assert.deepEqual(await linkRows(p3.id), originalLinksP3)
  assert.deepEqual((await admin.query(`SELECT * FROM ${testDb}.knowledge_points ORDER BY id`))[0], dictionaryBeforeReplace[0])
  const questionAfterReplace = (await admin.query(`SELECT * FROM ${testDb}.math_questions WHERE id = ?`, [p1.id]))[0][0]
  assert.equal(questionAfterReplace.analysis, '只更正解析，不改关联。')
  assert.equal(questionAfterReplace.wrong_answer, '新错解')
  assert.equal(questionAfterReplace.created_at, originalBefore.created_at)
  assert.ok(questionAfterReplace.updated_at > questionAfterOther.updated_at)
  assert.deepEqual((await store.updateQuestion({ id: p1.id, knowledgePoints: [application.id, newton.id, substitution.id, calc.id] })).knowledgePoints, [calc, application, substitution, newton])
  // Same canonical IDs may link to many questions in different combinations.
  assert.ok((await linkRows(p2.id)).some(point => point.id === substitution.id))
  assert.ok((await linkRows(p3.id)).some(point => point.id === newton.id))
  assert.deepEqual(replaced.knowledgePoints.map(point => point.id), [application.id, substitution.id, newton.id])
  const replacedAgain = await store.updateQuestion({ id: p1.id, knowledgePoints: [calc.id, application.id, substitution.id] })
  assert.deepEqual(replacedAgain.knowledgePoints, [calc, application, substitution])

  // Raw DB guards remain: duplicate pair/dictionary key and unknown foreign keys.
  await assert.rejects(() => admin.execute(`INSERT INTO ${testDb}.question_knowledge_points (question_id, knowledge_point_id) VALUES (?, ?)`, [p2.id, calc.id]), /duplicate|1062/i)
  await assert.rejects(() => admin.execute(`INSERT INTO ${testDb}.question_knowledge_points (question_id, knowledge_point_id) VALUES (?, ?)`, [2_000_000_000, calc.id]), /foreign key|1452/i)
  await assert.rejects(() => admin.execute(`INSERT INTO ${testDb}.question_knowledge_points (question_id, knowledge_point_id) VALUES (?, ?)`, [p2.id, 4_000_000_000]), /foreign key|1452/i)
  await assert.rejects(() => admin.execute(`INSERT INTO ${testDb}.knowledge_points (name) VALUES (?)`, ['定积分计算']), /duplicate|1062/i)
  assert.equal((await store.createKnowledgePoint({ name: '定积分计算' })).created, false)
  await assert.rejects(() => admin.query(`DELETE FROM ${testDb}.knowledge_points WHERE id = ?`, [calc.id]), /foreign key|1451/i)
  await assert.rejects(() => admin.query(`DELETE FROM ${testDb}.math_questions WHERE id = ?`, [p1.id]), /foreign key|1451/i)
  // Retired column/index are really absent and fresh DDL remains idempotent.
  await store.ensureSchema()
  const [schemaState] = await admin.query(`SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'math_questions' AND COLUMN_NAME = 'knowledge_point'`, [dbConfig.database])
  assert.equal(Number(schemaState[0].n), 0)
  assert.deepEqual(replacedAgain.knowledgePoints, await linkRows(p1.id))
  await assert.rejects(() => store.updateQuestion({ id: 2_000_000_000, knowledgePoints: [calc.id] }), error => error.name === 'QuestionNotFoundError')
  await assert.rejects(() => store.updateQuestion({ id: 2_000_000_000, knowledgePoints: [2_000_000_001, calc.id] }), error => error.name === 'QuestionNotFoundError')
  assert.equal(await count('knowledge_points'), beforeDictionary + 8)
})
test('real window under MySQL local time, cancellation before write, and failed connection error', async () => {
  const [clock] = await admin.query('SELECT @@session.time_zone AS zone, NOW(3) AS nowStamp, UTC_TIMESTAMP(3) AS utcStamp')
  const saved = await store.saveQuestion({ ...base, question: '错误时间应为本地时间而不是错误解法时间。' })
  const [row] = await admin.query(`SELECT error_time FROM ${testDb}.math_questions WHERE id = ?`, [saved.id])
  const stored = row[0].error_time
  const delta = stored instanceof Date ? Math.abs(stored.getTime() - new Date(clock[0].nowStamp).getTime()) : Math.abs(Date.parse(String(stored).replace(' ', 'T')) - Date.parse(String(clock[0].nowStamp).replace(' ', 'T')))
  assert.ok(delta < 5000, 'DB default must use the MySQL session local NOW(3) rather than a model-supplied clock')
  assert.match(String(saved.errorTime), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/)
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(() => store.saveQuestion({ ...base, question: '不应写入：已中止。' }, aborted.signal), /abort/i)
  await assert.rejects(() => store.saveQuestion({ ...base, question: 'x'.repeat(100_001) }), /100000/)
  const [notWritten] = await admin.query(`SELECT COUNT(*) AS n FROM ${testDb}.math_questions WHERE question = ?`, ['不应写入：已中止。'])
  assert.equal(Number(notWritten[0].n), 0)

  const authErrorStore = createQuestionStore({ ...dbConfig, password: 'wrong-test-password' })
  try { await assert.rejects(() => authErrorStore.saveQuestion(base), /MySQL.*(初始化|写入|失败).*未确认成功/) }
  finally { await authErrorStore.close() }
  const badPortStore = createQuestionStore({ ...dbConfig, port: 65534 })
  try { await assert.rejects(() => badPortStore.saveQuestion(base), /MySQL.*(UNKNOWN|ECONNREFUSED|失败).*未确认成功/) }
  finally { await badPortStore.close() }
})

test('concurrent saves through a fresh pool both succeed and close is idempotent', async () => {
  const ephemeral = createQuestionStore(dbConfig)
  const [a, b] = await Promise.all([ephemeral.saveQuestion({ ...base, question: '并发写入一' }), ephemeral.saveQuestion({ ...base, question: '并发写入二' })])
  assert.notEqual(a.id, b.id)
  await ephemeral.close()
  await ephemeral.close()
  assert.equal(ephemeral.closed, true)
  await assert.rejects(() => ephemeral.saveQuestion(base), /已关闭/)
})

test('migration 002: maps every legacy text to error_reason.id, installs a RESTRICT FK, survives a failed run and is idempotent', async () => {
  await admin.query(`CREATE DATABASE ${migrationDb} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`)
  // Exact legacy 0.4.1 shape for the affected tables; all other tables are also
  // present so existing statistics with real FKs can be checked for preservation.
  await admin.query(`CREATE TABLE ${migrationDb}.\`error_reason\` (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    reason TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci AUTO_INCREMENT=32`)
  await admin.query(`CREATE TABLE ${migrationDb}.\`math_questions\` (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    question MEDIUMTEXT NOT NULL,
    correct_answer MEDIUMTEXT NOT NULL,
    analysis MEDIUMTEXT NOT NULL,
    knowledge_point VARCHAR(1024) NOT NULL,
    error_time DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    wrong_answer MEDIUMTEXT NULL,
    error_reason MEDIUMTEXT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    INDEX idx_math_questions_error_time (error_time),
    INDEX idx_math_questions_knowledge_point (knowledge_point(255))
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci AUTO_INCREMENT=401`)
  await admin.query(`CREATE TABLE ${migrationDb}.\`study_plans\` (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, title VARCHAR(255) NOT NULL,
    subject VARCHAR(16) NOT NULL DEFAULT '未指定', target_score SMALLINT UNSIGNED NULL DEFAULT NULL,
    stage VARCHAR(16) NOT NULL DEFAULT '未指定', plan_content MEDIUMTEXT NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT '草稿', created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`)
  await admin.query(`CREATE TABLE ${migrationDb}.\`study_statistics\` (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, plan_id BIGINT UNSIGNED NULL,
    question_id BIGINT UNSIGNED NOT NULL, error_reason_id INT NULL, note MEDIUMTEXT NULL,
    recorded_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    voided_at DATETIME(3) NULL DEFAULT NULL,
    CONSTRAINT fk_legacy_statistics_plan FOREIGN KEY (plan_id) REFERENCES study_plans (id) ON DELETE SET NULL,
    CONSTRAINT fk_legacy_statistics_question FOREIGN KEY (question_id) REFERENCES math_questions (id) ON DELETE RESTRICT,
    CONSTRAINT fk_legacy_statistics_reason FOREIGN KEY (error_reason_id) REFERENCES error_reason (id) ON DELETE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`)
  const seed = (id, reason) => admin.execute(`INSERT INTO ${migrationDb}.\`error_reason\` (id, reason) VALUES (?, ?)`, [id, reason])
  await seed(7, '已有复用错因')
  await seed(21, '已有复用错因') // duplicate dictionary text: migration picks MIN(id) = 7
  await seed(9, 'Case sensitive')
  await seed(10, 'case sensitive')
  await seed(11, null) // unrelated nullable dictionary row remains untouched
  await seed(12, '带尾随空格')
  const insertLegacyQuestion = (id, reason) => admin.execute(
    `INSERT INTO ${migrationDb}.\`math_questions\` (id, question, correct_answer, analysis, knowledge_point, error_time, wrong_answer, error_reason, created_at, updated_at)
     VALUES (?, ?, '答案', '解析', '考点', '2026-12-20 08:09:10.123', ?, ?, '2026-12-20 08:09:10.123', '2026-12-21 09:08:07.654')`,
    [id, `原题 ${id}`, id === 2 ? '1/3' : null, reason],
  )
  const newReason = '新错因 $\\frac{1}{2}$\n第二行含 \'单引号\' 和 "双引号" 😀\\'
  await insertLegacyQuestion(1, null)
  await insertLegacyQuestion(2, '已有复用错因')
  await insertLegacyQuestion(3, newReason)
  await insertLegacyQuestion(4, newReason)
  await insertLegacyQuestion(5, 'Case sensitive')
  await insertLegacyQuestion(6, 'case sensitive')
  await insertLegacyQuestion(7, '带尾随空格  ')
  await insertLegacyQuestion(8, '触发迁移失败的错因')
  await admin.execute(`INSERT INTO ${migrationDb}.\`study_plans\` (id, title, plan_content) VALUES (50, '保留计划', '保留正文')`)
  await admin.execute(`INSERT INTO ${migrationDb}.\`study_statistics\` (id, plan_id, question_id, error_reason_id, note, recorded_at) VALUES (60, 50, 2, 7, '保留统计备注', '2026-12-21 10:00:00.000')`)
  const dump = async () => {
    const q = (await admin.query(`SELECT * FROM ${migrationDb}.\`math_questions\` ORDER BY id`))[0]
    const r = (await admin.query(`SELECT * FROM ${migrationDb}.\`error_reason\` ORDER BY id`))[0]
    const p = (await admin.query(`SELECT * FROM ${migrationDb}.\`study_plans\` ORDER BY id`))[0]
    const s = (await admin.query(`SELECT * FROM ${migrationDb}.\`study_statistics\` ORDER BY id`))[0]
    return { q, r, p, s }
  }
  const before = await dump()
  const migration = readFileSync(migrationSql, 'utf8')

  // First attempt intentionally fails in the dictionary insert. The old text
  // column must remain (no destructive drop on failure).
  await admin.query(`CREATE TRIGGER ${migrationDb}.\`trg_fail_002_migration\` BEFORE INSERT ON ${migrationDb}.\`error_reason\` FOR EACH ROW
    BEGIN IF NEW.reason = '触发迁移失败的错因' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'injected migration failure'; END IF; END`)
  let failedRun
  try {
    failedRun = runMigrationSql(migrationDbName, migration)
  } finally {
    await admin.query(`DROP TRIGGER IF EXISTS ${migrationDb}.\`trg_fail_002_migration\``)
  }
  assert.notEqual(failedRun.status, 0)
  assert.match(`${failedRun.stderr}\n${failedRun.stdout}`, /injected migration failure|ERROR/i)
  const [afterFailureCols] = await admin.query(`SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'math_questions' ORDER BY ORDINAL_POSITION`, [migrationDbName])
  assert.ok(afterFailureCols.some(c => c.COLUMN_NAME === 'error_reason'))
  assert.ok(afterFailureCols.some(c => c.COLUMN_NAME === 'error_reason_id'))
  const dictionaryAfterFailure = await dump()
  const originalDictionaryAfterFailure = dictionaryAfterFailure.r.filter(row => row.id <= 21)
  assert.deepEqual(originalDictionaryAfterFailure, before.r)

  // Fix the obstruction and re-run the SAME script. It resumes without losing a row.
  const success = runMigrationSql(migrationDbName, migration)
  assert.equal(success.status, 0, `${success.stderr}\n${success.stdout}`)
  const after = await dump()
  // All question columns other than the replaced one survive byte-for-byte.
  const expectedRows = before.q.map(({ error_reason: _, ...rest }) => rest)
  const actualRows = after.q.map(({ error_reason_id: _, ...rest }) => rest)
  assert.deepEqual(actualRows, expectedRows)
  assert.deepEqual(after.p, before.p)
  assert.deepEqual(after.s, before.s)
  assert.deepEqual(after.r.filter(r => r.id <= 21), before.r)
  assert.equal(after.q[0].error_reason_id, null)
  assert.equal(after.q[1].error_reason_id, 7)
  assert.equal(after.q[4].error_reason_id, 9)
  assert.equal(after.q[5].error_reason_id, 10)
  assert.equal(after.q[2].error_reason_id, after.q[3].error_reason_id)
  const idOfNewReason = after.r.find(r => r.reason === newReason).id
  const idOfSpacedReason = after.r.find(r => r.reason === '带尾随空格  ').id
  const idOfRetriedReason = after.r.find(r => r.reason === '触发迁移失败的错因').id
  // A failed insert can consume an AUTO_INCREMENT value; compare dictionary
  // membership and the stored FK, not the absolute next ID.
  assert.equal(after.q[2].error_reason_id, idOfNewReason)
  assert.equal(after.q[6].error_reason_id, idOfSpacedReason)
  assert.equal(after.q[7].error_reason_id, idOfRetriedReason)
  assert.equal(after.r.length, before.r.length + 3)
  // Each legacy reason (recorded before changing the schema) maps to identical
  // binary text in the dictionary; legacy NULL stays NULL.
  const dictionaryByReason = new Map()
  for (const row of after.r) {
    if (row.reason !== null && !dictionaryByReason.has(row.reason)) dictionaryByReason.set(row.reason, row.id)
  }
  for (const [index, oldQuestion] of before.q.entries()) {
    const newQuestion = after.q[index]
    if (oldQuestion.error_reason === null) {
      assert.equal(newQuestion.error_reason_id, null)
    } else {
      assert.equal(newQuestion.error_reason_id, dictionaryByReason.get(oldQuestion.error_reason))
      const expectedReasonId = Math.min(...after.r.filter(r => r.reason === oldQuestion.error_reason).map(r => r.id))
      assert.equal(newQuestion.error_reason_id, expectedReasonId)
      assert.equal(after.r.find(r => r.id === newQuestion.error_reason_id).reason, oldQuestion.error_reason)
    }
  }
  const [schemaCols] = await admin.query(`SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_COMMENT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'math_questions' ORDER BY ORDINAL_POSITION`, [migrationDbName])
  assert.deepEqual(schemaCols.map(c => c.COLUMN_NAME), ['id', 'question', 'correct_answer', 'analysis', 'knowledge_point', 'error_time', 'wrong_answer', 'error_reason_id', 'created_at', 'updated_at'])
  assert.equal(schemaCols.find(c => c.COLUMN_NAME === 'error_reason_id').COLUMN_TYPE, 'int')
  assert.equal(schemaCols.find(c => c.COLUMN_NAME === 'error_reason_id').IS_NULLABLE, 'YES')
  assert.match(schemaCols.find(c => c.COLUMN_NAME === 'error_reason_id').COLUMN_COMMENT, /error_reason\.id/)
  const [fk] = await admin.query(`SELECT CONSTRAINT_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'math_questions' AND REFERENCED_TABLE_NAME IS NOT NULL`, [migrationDbName])
  assert.deepEqual(fk.map(row => [row.CONSTRAINT_NAME, row.REFERENCED_TABLE_NAME, row.REFERENCED_COLUMN_NAME]), [['fk_math_questions_error_reason', 'error_reason', 'id']])
  const [rule] = await admin.query(`SELECT DELETE_RULE FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ? AND CONSTRAINT_NAME = 'fk_math_questions_error_reason'`, [migrationDbName])
  assert.equal(rule[0].DELETE_RULE, 'RESTRICT')
  const [routines] = await admin.query(`SELECT COUNT(*) AS n FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? AND ROUTINE_NAME = '_math_002_migrate_error_reason_fk'`, [migrationDbName])
  assert.equal(Number(routines[0].n), 0)

  const again = runMigrationSql(migrationDbName, migration)
  assert.equal(again.status, 0, `${again.stderr}\n${again.stdout}`)
  assert.deepEqual(await dump(), after)

  // The FK is enforced for both directions and does not rely on statistics.
  await assert.rejects(() => admin.query(`INSERT INTO ${migrationDb}.\`math_questions\` (question, correct_answer, analysis, knowledge_point, error_reason_id) VALUES ('孤儿','a','p','k',?)`, [2_000_000_000]), /foreign key|1452/i)
  await assert.rejects(() => admin.query(`UPDATE ${migrationDb}.\`math_questions\` SET error_reason_id = ? WHERE id = 1`, [2_000_000_000]), /foreign key|1452/i)
  await assert.rejects(() => admin.query(`DELETE FROM ${migrationDb}.\`error_reason\` WHERE id = ?`, [idOfRetriedReason]), /foreign key|1451/i)
  assert.equal(Number((await admin.query(`SELECT COUNT(*) AS n FROM ${migrationDb}.\`math_questions\` WHERE error_reason_id = ?`, [idOfRetriedReason]))[0][0].n), 1)
  await admin.execute(`INSERT INTO ${migrationDb}.\`math_questions\` (question, correct_answer, analysis, knowledge_point, error_reason_id) VALUES ('新NULL题', 'a', 'p', 'k', NULL)`)

  // Migrated database works with current plugin writes and JOIN reads.
  const migratedStore = createQuestionStore({ ...dbConfig, database: migrationDbName })
  try {
    await assert.rejects(() => migratedStore.ensureSchema(), /0\.5\.0|0\.6\.0|旧版考点结构|003_knowledge_points/)
    const migration003 = readFileSync(new URL('../migrations/003_knowledge_points.sql', import.meta.url), 'utf8')
    // The extra rows in this historical fixture are unmapped text for 003 by design;
    // 003 refuses to drop the old column here. Mapping this historical 0.4 fixture
    // is verified separately below with the approved dataset, not silently invented.
    await assert.rejects(() => migratedStore.ensureSchema(), /003_knowledge_points/)
    const fixture003 = runMigrationSql(migrationDbName, migration003)
    assert.notEqual(fixture003.status, 0, '003 must refuse arbitrary legacy text instead of guessing mappings')
    const [stillLegacy] = await admin.query(`SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'math_questions' AND COLUMN_NAME = 'knowledge_point'`, [migrationDbName])
    assert.equal(Number(stillLegacy[0].n), 1)
    const [oldRowsAfter003] = await admin.query(`SELECT error_reason_id, wrong_answer FROM ${migrationDb}.math_questions WHERE id IN (1, 8) ORDER BY id`)
    assert.deepEqual(oldRowsAfter003, [{ error_reason_id: null, wrong_answer: null }, { error_reason_id: after.q[7].error_reason_id, wrong_answer: null }])
    // The 0.5.0 error dictionary and its FK remain fully usable (this is not a
    // 0.6 writer because this fixture lacks approved knowledge-point mappings).
    await admin.execute(`UPDATE ${migrationDb}.\`math_questions\` SET wrong_answer = '错误', error_reason_id = ? WHERE id = 3`, [idOfNewReason])
    const joined = await admin.query(`SELECT r.id, r.reason FROM ${migrationDb}.\`math_questions\` q JOIN ${migrationDb}.\`error_reason\` r ON r.id = q.error_reason_id WHERE q.id = 3`)
    assert.deepEqual(joined[0], [{ id: idOfNewReason, reason: newReason }])
  } finally {
    await migratedStore.close()
  }
  await admin.query(`DROP DATABASE ${migrationDb}`)
})
