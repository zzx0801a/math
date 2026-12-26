import { normalizeNewQuestion, normalizeQuestionUpdate } from './question-validation.js'
import { createMathPool, databaseName, isPassThrough, mathStorageError } from './storage.js'
import { ensureQuestionSchema } from './schema.js'
import { findErrorReasonId, findOrCreateErrorReason } from './error-reason.js'
import { normalizeKnowledgePointName, normalizeKnowledgePointList, resolveExistingKnowledgePoints } from './knowledge-points.js'

const TABLE = 'math_questions'
const REASON_TABLE = 'error_reason'
const POINTS_TABLE = 'knowledge_points'
const LINKS_TABLE = 'question_knowledge_points'
const COLUMNS = Object.freeze({
  question: 'question',
  correctAnswer: 'correct_answer',
  analysis: 'analysis',
  wrongAnswer: 'wrong_answer',
})

export class QuestionNotFoundError extends Error {
  constructor(id) {
    super(`未找到 id=${id} 的错题记录。`)
    this.name = 'QuestionNotFoundError'
  }
}

/**
 * Own the connection pool and parameterized MySQL writes for one plugin instance.
 * Schema creation is lazy, single-flight, and retried after a failed attempt.
 */
export function createQuestionStore(config) {
  const db = databaseName(config)
  const qualifiedTable = `${db}.\`${TABLE}\``
  const reasonTable = `${db}.\`${REASON_TABLE}\``
  const pointsTable = `${db}.\`${POINTS_TABLE}\``
  const linksTable = `${db}.\`${LINKS_TABLE}\``
  const pool = createMathPool(config)
  let schemaReady
  let closed = false

  async function prepareSchema() {
    await ensureQuestionSchema(pool, config)
  }

  function ensureSchema() {
    if (closed) return Promise.reject(new Error('math 错题存储已关闭。'))
    if (schemaReady === undefined) {
      schemaReady = prepareSchema().catch(error => {
        schemaReady = undefined
        throw mathStorageError('错题', '初始化', error)
      })
    }
    return schemaReady
  }

  function savedResult(id, row, knowledgePoints) {
    return Object.freeze({
      ok: true,
      id,
      errorTime: row.errorTime,
      hasErrorDetails: Boolean(Number(row.hasErrorDetails)),
      errorReasonId: row.errorReasonId === null ? null : Number(row.errorReasonId),
      knowledgePoints,
    })
  }

  async function linkedKnowledgePoints(executor, id) {
    const [rows] = await executor.execute(
      `SELECT k.id, k.name
       FROM ${linksTable} qkp
       JOIN ${pointsTable} k ON k.id = qkp.knowledge_point_id
       WHERE qkp.question_id = ?
       ORDER BY k.id ASC`,
      [id],
    )
    return Object.freeze(rows.map(row => Object.freeze({ id: Number(row.id), name: String(row.name) })))
  }

  async function insertLinks(connection, id, points) {
    for (const point of points) {
      await connection.execute(
        `INSERT INTO ${linksTable} (question_id, knowledge_point_id) VALUES (?, ?)`,
        [id, point.id],
      )
    }
  }

  async function saveQuestion(input, signal) {
    const record = normalizeNewQuestion(input)
    signal?.throwIfAborted()
    await ensureSchema()
    signal?.throwIfAborted()
    let connection
    try {
      connection = await pool.getConnection()
      await connection.beginTransaction()
      // Saving a question references existing knowledge-point IDs only. A
      // missing canonical concept is added via the separate create operation.
      const points = await resolveExistingKnowledgePoints(connection, pointsTable, record.knowledgePoints)
      // Resolve (reuse or create) the error_reason dictionary row before
      // inserting the question; reading error-reason text is unchanged in 0.7.0.
      const errorReasonId = record.errorReason === null
        ? null
        : await findOrCreateErrorReason(connection, reasonTable, record.errorReason)
      const [result] = await connection.execute(
        `INSERT INTO ${qualifiedTable}
          (question, correct_answer, analysis, wrong_answer, error_reason_id)
         VALUES (?, ?, ?, ?, ?)`,
        [record.question, record.correctAnswer, record.analysis, record.wrongAnswer, errorReasonId],
      )
      const id = Number(result.insertId)
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('MySQL 返回了无效的记录 id。')
      await insertLinks(connection, id, points)
      const [rows] = await connection.execute(
        `SELECT error_time AS errorTime, (wrong_answer IS NOT NULL) AS hasErrorDetails,
                error_reason_id AS errorReasonId
         FROM ${qualifiedTable} WHERE id = ?`,
        [id],
      )
      if (rows.length === 0) throw new Error(`刚写入的错题 #${id} 无法读回。`)
      const storedPoints = await linkedKnowledgePoints(connection, id)
      if (storedPoints.length !== points.length) throw new Error(`刚写入的错题 #${id} 的考点关联数量不一致。`)
      await connection.commit()
      return savedResult(id, rows[0], storedPoints)
    } catch (error) {
      if (connection !== undefined) try { await connection.rollback() } catch { /* The original failure remains authoritative. */ }
      if (isPassThrough(error)) throw error
      throw mathStorageError('错题', '写入', error)
    } finally {
      connection?.release()
    }
  }

  async function updateQuestion(input, signal) {
    const { id, patch } = normalizeQuestionUpdate(input)
    signal?.throwIfAborted()
    await ensureSchema()
    signal?.throwIfAborted()
    let connection
    try {
      connection = await pool.getConnection()
      await connection.beginTransaction()
      const [existing] = await connection.execute(
        `SELECT id FROM ${qualifiedTable} WHERE id = ? FOR UPDATE`,
        [id],
      )
      if (existing.length === 0) throw new QuestionNotFoundError(id)
      const assignments = []
      const values = []
      let knowledgePoints
      for (const key of Object.keys(patch)) {
        if (key === 'knowledgePoints') {
          knowledgePoints = await resolveExistingKnowledgePoints(connection, pointsTable, patch.knowledgePoints)
          continue
        }
        if (key === 'errorReason') {
          assignments.push('`error_reason_id` = ?')
          values.push(patch.errorReason === null
            ? null
            : await findOrCreateErrorReason(connection, reasonTable, patch.errorReason))
          continue
        }
        const column = COLUMNS[key]
        if (column === undefined) throw new Error(`不支持的错题字段：${key}`)
        assignments.push(`\`${column}\` = ?`)
        values.push(patch[key])
      }
      if (assignments.length > 0) {
        // error_time is deliberately absent from SET: it remains the original query time.
        values.push(id)
        await connection.execute(
          `UPDATE ${qualifiedTable} SET ${assignments.join(', ')} WHERE id = ?`,
          values,
        )
      }
      if (knowledgePoints !== undefined) {
        const previous = await linkedKnowledgePoints(connection, id)
        const nextIds = knowledgePoints.map(point => point.id)
        const unchanged = previous.length === nextIds.length && previous.every((point, index) => point.id === nextIds[index])
        if (!unchanged) {
          // The question row is locked above; replacing only its links is atomic
          // with the existing-ID validation and the rest of this update.
          await connection.execute(`DELETE FROM ${linksTable} WHERE question_id = ?`, [id])
          await insertLinks(connection, id, knowledgePoints)
          await connection.execute(`UPDATE ${qualifiedTable} SET updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?`, [id])
        }
      }
      const [rows] = await connection.execute(
        `SELECT error_time AS errorTime, (wrong_answer IS NOT NULL) AS hasErrorDetails,
                error_reason_id AS errorReasonId
         FROM ${qualifiedTable} WHERE id = ?`,
        [id],
      )
      const storedPoints = await linkedKnowledgePoints(connection, id)
      await connection.commit()
      return savedResult(id, rows[0], storedPoints)
    } catch (error) {
      if (connection !== undefined) try { await connection.rollback() } catch { /* The original failure remains authoritative. */ }
      if (isPassThrough(error)) throw error
      throw mathStorageError('错题', '更新', error)
    } finally {
      connection?.release()
    }
  }

  async function listKnowledgePoints(input = {}, signal) {
    const { limit, offset } = normalizeKnowledgePointList(input)
    signal?.throwIfAborted()
    await ensureSchema()
    signal?.throwIfAborted()
    let connection
    try {
      connection = await pool.getConnection()
      await connection.beginTransaction()
      // Read total and page from one consistent snapshot. limit/offset are
      // validated integers, not user-supplied SQL fragments.
      const [counts] = await connection.execute(`SELECT COUNT(*) AS total FROM ${pointsTable}`)
      const [rows] = await connection.execute(
        `SELECT id, name FROM ${pointsTable} ORDER BY id ASC LIMIT ${limit} OFFSET ${offset}`,
      )
      await connection.commit()
      const total = Number(counts[0].total)
      const nextOffset = offset + rows.length
      const hasMore = nextOffset < total
      return Object.freeze({
        ok: true,
        knowledgePoints: Object.freeze(rows.map(row => Object.freeze({ id: Number(row.id), name: String(row.name) }))),
        count: rows.length,
        total,
        nextOffset: hasMore ? nextOffset : null,
        hasMore,
      })
    } catch (error) {
      if (connection !== undefined) try { await connection.rollback() } catch { /* The original failure remains authoritative. */ }
      if (isPassThrough(error)) throw error
      throw mathStorageError('考点字典', '读取', error)
    } finally {
      connection?.release()
    }
  }

  /**
   * Explicitly add one canonical dictionary name. This is the only question
   * store write that inserts a knowledge_points row; save/update never do.
   */
  async function createKnowledgePoint(input, signal) {
    const name = normalizeKnowledgePointName(input)
    signal?.throwIfAborted()
    await ensureSchema()
    signal?.throwIfAborted()
    let connection
    try {
      connection = await pool.getConnection()
      await connection.beginTransaction()
      // The unique index guards concurrent first insertions of a name. A
      // duplicate-key failure rolls back only this INSERT statement, not the
      // transaction, and lets us read the canonical row that already won.
      // INSERT IGNORE or affectedRows cannot distinguish a real insert when
      // the driver has CLIENT_FOUND_ROWS enabled; an explicit duplicate does.
      let id
      let created
      let row
      try {
        const [result] = await connection.execute(
          `INSERT INTO ${pointsTable} (name) VALUES (?)`,
          [name],
        )
        id = Number(result.insertId)
        if (!Number.isSafeInteger(id) || id < 1) throw new Error('MySQL 返回了无效的考点记录 id。')
        created = true
      } catch (error) {
        if (error?.code !== 'ER_DUP_ENTRY') throw error
        created = false
        const [existing] = await connection.execute(
          `SELECT id, name FROM ${pointsTable} WHERE name = ? ORDER BY id ASC LIMIT 1`,
          [name],
        )
        if (existing.length !== 1) throw new Error(`考点名称 ${name} 与唯一索引冲突，但无法读回规范记录。`, { cause: error })
        row = existing[0]
        id = Number(row.id)
        if (!Number.isSafeInteger(id) || id < 1) throw new Error('MySQL 返回了无效的考点记录 id。')
      }
      if (row === undefined) {
        const [rows] = await connection.execute(`SELECT id, name FROM ${pointsTable} WHERE id = ?`, [id])
        if (rows.length === 0) throw new Error(`刚解析的考点 #${id} 无法从字典读回。`)
        row = rows[0]
      }
      await connection.commit()
      return Object.freeze({
        ok: true,
        created,
        knowledgePoint: Object.freeze({ id: Number(row.id), name: String(row.name) }),
      })
    } catch (error) {
      if (connection !== undefined) try { await connection.rollback() } catch { /* The original failure remains authoritative. */ }
      if (isPassThrough(error)) throw error
      throw mathStorageError('考点字典', '创建', error)
    } finally {
      connection?.release()
    }
  }

  async function close() {
    if (closed) return
    closed = true
    schemaReady = undefined
    await pool.end()
  }

  return Object.freeze({ saveQuestion, updateQuestion, listKnowledgePoints, createKnowledgePoint, ensureSchema, close, qualifiedTable, get closed() { return closed } })
}
