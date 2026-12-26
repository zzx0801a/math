import {
  normalizeNewStatistic, normalizeStatisticUpdate, normalizeStatisticId, normalizeStatisticList, normalizeStatisticSummary,
  StudyInputError, StudyReferenceError, StatisticNotFoundError, STUDY_LIMITS,
} from './study-validation.js'
import { createMathPool, databaseName, isPassThrough, mathStorageError } from './storage.js'
import { ensureStudyStatisticsSchema } from './schema.js'
import { findOrCreateErrorReason } from './error-reason.js'

const LABEL_LIMIT = 80

function mapRecord(row) {
  return Object.freeze({
    id: Number(row.id),
    planId: row.plan_id === null ? null : Number(row.plan_id),
    questionId: Number(row.question_id),
    errorReasonId: row.error_reason_id === null ? null : Number(row.error_reason_id),
    errorReason: row.error_reason === null || row.error_reason === undefined ? null : String(row.error_reason),
    note: row.note === undefined || row.note === null ? null : String(row.note),
    recordedAt: String(row.recorded_at),
    updatedAt: String(row.updated_at),
    voidedAt: row.voided_at === null || row.voided_at === undefined ? null : String(row.voided_at),
  })
}

function whereClause(filter, includeVoided) {
  const clauses = []
  const params = []
  if (!includeVoided) clauses.push('s.voided_at IS NULL')
  const equals = (column, value) => {
    if (value === undefined) return
    if (value === null) clauses.push(`${column} IS NULL`)
    else {
      clauses.push(`${column} = ?`)
      params.push(value)
    }
  }
  equals('s.question_id', filter.questionId)
  equals('s.plan_id', filter.planId)
  equals('s.error_reason_id', filter.errorReasonId)
  if (filter.from !== undefined && filter.from !== null) {
    clauses.push('s.recorded_at >= ?')
    params.push(filter.from)
  }
  if (filter.to !== undefined && filter.to !== null) {
    clauses.push('s.recorded_at <= ?')
    params.push(filter.to)
  }
  return { where: clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`, params }
}

/** Own lazy schema, parameterized writes and read-only aggregations for study_statistics. */
export function createStudyStatisticsStore(config) {
  const db = databaseName(config)
  const table = `${db}.\`study_statistics\``
  const reasonTable = `${db}.\`error_reason\``
  const questionTable = `${db}.\`math_questions\``
  const planTable = `${db}.\`study_plans\``
  const pool = createMathPool(config)
  let schemaReady
  let closed = false

  const selectRecord = `SELECT s.id, s.plan_id, s.question_id, s.error_reason_id,
      r.reason AS error_reason, s.note, s.recorded_at, s.updated_at, s.voided_at
    FROM ${table} s
    LEFT JOIN ${reasonTable} r ON r.id = s.error_reason_id`

  function ensureSchema() {
    if (closed) return Promise.reject(new Error('math 学习统计存储已关闭。'))
    if (schemaReady === undefined) {
      schemaReady = ensureStudyStatisticsSchema(pool, config).catch(error => {
        schemaReady = undefined
        throw mathStorageError('学习统计', '初始化', error)
      })
    }
    return schemaReady
  }

  async function readRecord(executor, id) {
    const [rows] = await executor.execute(`${selectRecord} WHERE s.id = ?`, [id])
    if (rows.length === 0) throw new StatisticNotFoundError(id)
    return mapRecord(rows[0])
  }

  async function assertReference(executor, sql, id, message) {
    const [rows] = await executor.execute(sql, [id])
    if (rows.length === 0) throw new StudyReferenceError(message)
  }

  async function resolveReason(executor, spec) {
    if (spec.kind === 'clear') return null
    if (spec.kind === 'id') {
      if (spec.value === null) return null
      await assertReference(executor, `SELECT id FROM ${reasonTable} WHERE id = ?`, spec.value, `错因 ID ${spec.value} 不存在于 error_reason 字典中，请先保存或更正真实错因，不要编造 ID。`)
      return spec.value
    }
    if (spec.kind === 'text') return findOrCreateErrorReason(executor, reasonTable, spec.value)
    throw new Error(`不支持的错因解析方式：${spec.kind}`)
  }

  async function recordStudy(input, signal) {
    const record = normalizeNewStatistic(input)
    signal?.throwIfAborted()
    await ensureSchema()
    signal?.throwIfAborted()
    let connection
    try {
      connection = await pool.getConnection()
      await connection.beginTransaction()
      await assertReference(connection, `SELECT id FROM ${questionTable} WHERE id = ?`, record.questionId,
        `题目 ID ${record.questionId} 尚未保存到 math_questions，请先调用 math_save_question 保存题目再记录学习。`)
      if (record.planId !== null) {
        await assertReference(connection, `SELECT id FROM ${planTable} WHERE id = ?`, record.planId,
          `学习计划 ID ${record.planId} 不存在，请先创建或选择已有计划。`)
      }
      const errorReasonId = await resolveReason(connection, record.reason)
      const [result] = await connection.execute(
        `INSERT INTO ${table} (plan_id, question_id, error_reason_id, note) VALUES (?, ?, ?, ?)`,
        [record.planId, record.questionId, errorReasonId, record.note],
      )
      const id = Number(result.insertId)
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('MySQL 返回了无效的学习统计 id。')
      const stored = await readRecord(connection, id)
      await connection.commit()
      return Object.freeze({ ok: true, record: stored })
    } catch (error) {
      if (connection !== undefined) try { await connection.rollback() } catch { /* The original failure remains authoritative. */ }
      if (isPassThrough(error)) throw error
      throw mathStorageError('学习统计', '录入', error)
    } finally {
      connection?.release()
    }
  }

  async function updateStatistic(input, signal) {
    const { id, patch } = normalizeStatisticUpdate(input)
    signal?.throwIfAborted()
    await ensureSchema()
    signal?.throwIfAborted()
    let connection
    try {
      connection = await pool.getConnection()
      await connection.beginTransaction()
      const [existing] = await connection.execute(
        `SELECT id, voided_at AS voidedAt FROM ${table} WHERE id = ? FOR UPDATE`,
        [id],
      )
      if (existing.length === 0) throw new StatisticNotFoundError(id)
      if (existing[0].voidedAt !== null) {
        throw new StudyInputError(`学习统计记录 #${id} 已作废，不能更正；如需重新记录，请录入一条新记录。`)
      }
      const assignments = []
      const values = []
      if (Object.hasOwn(patch, 'planId')) {
        if (patch.planId !== null) {
          await assertReference(connection, `SELECT id FROM ${planTable} WHERE id = ?`, patch.planId,
            `学习计划 ID ${patch.planId} 不存在，不能关联到学习统计。`)
        }
        assignments.push('plan_id = ?')
        values.push(patch.planId)
      }
      if (Object.hasOwn(patch, 'note')) {
        assignments.push('note = ?')
        values.push(patch.note)
      }
      if (Object.hasOwn(patch, 'reason')) {
        assignments.push('error_reason_id = ?')
        values.push(await resolveReason(connection, patch.reason))
      }
      values.push(id)
      await connection.execute(
        `UPDATE ${table} SET ${assignments.join(', ')} WHERE id = ? AND voided_at IS NULL`,
        values,
      )
      const stored = await readRecord(connection, id)
      await connection.commit()
      return Object.freeze({ ok: true, record: stored })
    } catch (error) {
      if (connection !== undefined) try { await connection.rollback() } catch { /* The original failure remains authoritative. */ }
      if (isPassThrough(error)) throw error
      throw mathStorageError('学习统计', '更正', error)
    } finally {
      connection?.release()
    }
  }

  async function voidStatistic(input, signal) {
    const id = normalizeStatisticId(input)
    signal?.throwIfAborted()
    await ensureSchema()
    signal?.throwIfAborted()
    let connection
    try {
      connection = await pool.getConnection()
      await connection.beginTransaction()
      const [rows] = await connection.execute(
        `SELECT voided_at AS voidedAt FROM ${table} WHERE id = ? FOR UPDATE`,
        [id],
      )
      if (rows.length === 0) throw new StatisticNotFoundError(id)
      const alreadyVoided = rows[0].voidedAt !== null
      if (!alreadyVoided) {
        await connection.execute(`UPDATE ${table} SET voided_at = CURRENT_TIMESTAMP(3) WHERE id = ? AND voided_at IS NULL`, [id])
      }
      const stored = await readRecord(connection, id)
      await connection.commit()
      return Object.freeze({ ok: true, record: stored, alreadyVoided })
    } catch (error) {
      if (connection !== undefined) try { await connection.rollback() } catch { /* The original failure remains authoritative. */ }
      if (isPassThrough(error)) throw error
      throw mathStorageError('学习统计', '作废', error)
    } finally {
      connection?.release()
    }
  }

  /** Read count and rows in one consistent snapshot. */
  async function readSnapshot(work) {
    let connection
    try {
      connection = await pool.getConnection()
      await connection.beginTransaction()
      const result = await work(connection)
      await connection.commit()
      return result
    } catch (error) {
      if (connection !== undefined) try { await connection.rollback() } catch { /* The original failure remains authoritative. */ }
      throw error
    } finally {
      connection?.release()
    }
  }

  async function listStatistics(input = {}, signal) {
    const filter = normalizeStatisticList(input)
    signal?.throwIfAborted()
    await ensureSchema()
    signal?.throwIfAborted()
    try {
      return await readSnapshot(async connection => {
        const { where, params } = whereClause(filter, filter.includeVoided)
        const [counts] = await connection.execute(`SELECT COUNT(*) AS total FROM ${table} s ${where}`, params)
        const [rows] = await connection.execute(
          `${selectRecord} ${where} ORDER BY s.recorded_at DESC, s.id DESC LIMIT ${filter.limit}`,
          params,
        )
        return Object.freeze({
          ok: true,
          records: Object.freeze(rows.map(mapRecord)),
          count: rows.length,
          total: Number(counts[0].total),
          includeVoided: filter.includeVoided,
        })
      })
    } catch (error) {
      if (isPassThrough(error)) throw error
      throw mathStorageError('学习统计', '读取', error)
    }
  }

  /**
   * Only non-voided rows contribute. With groupBy none, groups is empty and
   * totalRecords is the answer. Other groupings list only keys with at least
   * one matching row; an absent key is not the same as a zero count for a
   * key that exists in another table.
   */
  async function summarizeStatistics(input = {}, signal) {
    const filter = normalizeStatisticSummary(input)
    signal?.throwIfAborted()
    await ensureSchema()
    signal?.throwIfAborted()
    try {
      return await readSnapshot(async connection => {
        const { where, params } = whereClause(filter, false)
        const [counts] = await connection.execute(`SELECT COUNT(*) AS total FROM ${table} s ${where}`, params)
        const totalRecords = Number(counts[0].total)
        if (filter.groupBy === 'none') {
          return Object.freeze({ ok: true, groupBy: 'none', totalRecords, groups: Object.freeze([]), truncated: false })
        }
        let keyExpression
        let labelSelect
        if (filter.groupBy === 'question') {
          keyExpression = 's.question_id'
          // Questions are now linked to any number of knowledge points. A
          // question-group label is its own text (possibly truncated), not a
          // knowledge-point label; use GROUP BY knowledge_point for that.
          labelSelect = `LEFT(q.question, ${LABEL_LIMIT * 2})`
        } else if (filter.groupBy === 'error_reason') {
          keyExpression = 's.error_reason_id'
          labelSelect = `LEFT(r.reason, ${LABEL_LIMIT * 2})`
        } else {
          keyExpression = 's.plan_id'
          labelSelect = `LEFT(p.title, ${LABEL_LIMIT * 2})`
        }
        const [rows] = await connection.execute(
          `SELECT g.group_id AS groupId, g.record_count AS recordCount, ${labelSelect} AS label
           FROM (SELECT ${keyExpression} AS group_id, COUNT(*) AS record_count
                 FROM ${table} s ${where} GROUP BY ${keyExpression}) g
           LEFT JOIN ${{
             question: `${questionTable} q ON q.id = g.group_id`,
             error_reason: `${reasonTable} r ON r.id = g.group_id`,
             plan: `${planTable} p ON p.id = g.group_id`,
           }[filter.groupBy]}
           ORDER BY g.record_count DESC, (g.group_id IS NULL) ASC, g.group_id ASC
           LIMIT ${STUDY_LIMITS.groupLimit + 1}`,
          params,
        )
        const truncated = rows.length > STUDY_LIMITS.groupLimit
        const groups = rows.slice(0, STUDY_LIMITS.groupLimit).map(row => {
          const label = row.label === null || row.label === undefined ? null
            : (Array.from(String(row.label)).length > LABEL_LIMIT ? `${Array.from(String(row.label)).slice(0, LABEL_LIMIT).join('')}…` : String(row.label))
          return Object.freeze({
            key: row.groupId === null ? null : Number(row.groupId),
            label,
            count: Number(row.recordCount),
          })
        })
        return Object.freeze({
          ok: true,
          groupBy: filter.groupBy,
          totalRecords,
          groups: Object.freeze(groups),
          truncated,
        })
      })
    } catch (error) {
      if (isPassThrough(error)) throw error
      throw mathStorageError('学习统计', '汇总', error)
    }
  }

  async function close() {
    if (closed) return
    closed = true
    schemaReady = undefined
    await pool.end()
  }

  return Object.freeze({ recordStudy, updateStatistic, voidStatistic, listStatistics, summarizeStatistics, ensureSchema, close, get closed() { return closed } })
}
