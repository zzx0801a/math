import { normalizeNewPlan, normalizePlanUpdate, normalizePlanId, normalizePlanList } from './study-plan-validation.js'
import { createMathPool, databaseName, isPassThrough, mathStorageError } from './storage.js'
import { ensureStudyPlanSchema } from './schema.js'

const PLAN_COLUMNS = 'id, title, subject, target_score, stage, plan_content, status, created_at, updated_at'
const COLUMNS = Object.freeze({
  title: 'title',
  subject: 'subject',
  targetScore: 'target_score',
  stage: 'stage',
  planContent: 'plan_content',
  status: 'status',
})

export class PlanNotFoundError extends Error {
  constructor(id) {
    super(`未找到 id=${id} 的学习计划。`)
    this.name = 'PlanNotFoundError'
  }
}

function mapPlan(row) {
  return Object.freeze({
    id: Number(row.id),
    title: row.title,
    subject: row.subject,
    targetScore: row.target_score === null || row.target_score === undefined ? null : Number(row.target_score),
    stage: row.stage,
    planContent: row.plan_content,
    status: row.status,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  })
}

function mapSummary(row) {
  return Object.freeze({
    id: Number(row.id),
    title: row.title,
    subject: row.subject,
    targetScore: row.target_score === null || row.target_score === undefined ? null : Number(row.target_score),
    stage: row.stage,
    status: row.status,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  })
}

/** Own the lazy schema for study_plans. A plan is one self-contained row. */
export function createStudyPlanStore(config) {
  const db = databaseName(config)
  const table = `${db}.\`study_plans\``
  const pool = createMathPool(config)
  let schemaReady
  let closed = false

  function ensureSchema() {
    if (closed) return Promise.reject(new Error('math 学习计划存储已关闭。'))
    if (schemaReady === undefined) {
      schemaReady = ensureStudyPlanSchema(pool, config).catch(error => {
        schemaReady = undefined
        throw mathStorageError('学习计划', '初始化', error)
      })
    }
    return schemaReady
  }

  async function readPlan(executor, id) {
    const [rows] = await executor.execute(`SELECT ${PLAN_COLUMNS} FROM ${table} WHERE id = ?`, [id])
    if (rows.length === 0) throw new PlanNotFoundError(id)
    return mapPlan(rows[0])
  }

  async function createPlan(input, signal) {
    const plan = normalizeNewPlan(input)
    signal?.throwIfAborted()
    await ensureSchema()
    signal?.throwIfAborted()
    let connection
    try {
      connection = await pool.getConnection()
      await connection.beginTransaction()
      const [result] = await connection.execute(
        `INSERT INTO ${table} (title, subject, target_score, stage, plan_content, status) VALUES (?, ?, ?, ?, ?, ?)`,
        [plan.title, plan.subject, plan.targetScore, plan.stage, plan.planContent, plan.status],
      )
      const id = Number(result.insertId)
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('MySQL 返回了无效的计划 id。')
      const stored = await readPlan(connection, id)
      await connection.commit()
      return Object.freeze({ ok: true, plan: stored })
    } catch (error) {
      if (connection !== undefined) try { await connection.rollback() } catch { /* The original failure remains authoritative. */ }
      if (isPassThrough(error)) throw error
      throw mathStorageError('学习计划', '创建', error)
    } finally {
      connection?.release()
    }
  }

  async function updatePlan(input, signal) {
    const { id, patch } = normalizePlanUpdate(input)
    signal?.throwIfAborted()
    await ensureSchema()
    signal?.throwIfAborted()
    let connection
    try {
      connection = await pool.getConnection()
      await connection.beginTransaction()
      const [existing] = await connection.execute(`SELECT id FROM ${table} WHERE id = ? FOR UPDATE`, [id])
      if (existing.length === 0) throw new PlanNotFoundError(id)
      const assignments = []
      const values = []
      for (const key of Object.keys(patch)) {
        assignments.push(`\`${COLUMNS[key]}\` = ?`)
        values.push(patch[key])
      }
      values.push(id)
      await connection.execute(`UPDATE ${table} SET ${assignments.join(', ')} WHERE id = ?`, values)
      const plan = await readPlan(connection, id)
      await connection.commit()
      return Object.freeze({ ok: true, plan })
    } catch (error) {
      if (connection !== undefined) try { await connection.rollback() } catch { /* The original failure remains authoritative. */ }
      if (isPassThrough(error)) throw error
      throw mathStorageError('学习计划', '更新', error)
    } finally {
      connection?.release()
    }
  }

  async function getPlan(input, signal) {
    const id = normalizePlanId(input)
    signal?.throwIfAborted()
    await ensureSchema()
    signal?.throwIfAborted()
    try {
      return Object.freeze({ ok: true, plan: await readPlan(pool, id) })
    } catch (error) {
      if (isPassThrough(error)) throw error
      throw mathStorageError('学习计划', '读取', error)
    }
  }

  async function listPlans(input = {}, signal) {
    const { status, limit } = normalizePlanList(input)
    signal?.throwIfAborted()
    await ensureSchema()
    signal?.throwIfAborted()
    let connection
    try {
      connection = await pool.getConnection()
      await connection.beginTransaction()
      const where = status === null ? '' : 'WHERE status = ?'
      const filter = status === null ? [] : [status]
      const [rows] = await connection.execute(
        `SELECT id, title, subject, target_score, stage, status, created_at, updated_at
         FROM ${table} ${where}
         ORDER BY updated_at DESC, id DESC LIMIT ?`,
        [...filter, limit],
      )
      const [counts] = await connection.execute(`SELECT COUNT(*) AS total FROM ${table} ${where}`, filter)
      await connection.commit()
      return Object.freeze({
        ok: true, plans: Object.freeze(rows.map(mapSummary)), count: rows.length, total: Number(counts[0].total),
      })
    } catch (error) {
      if (connection !== undefined) try { await connection.rollback() } catch { /* The original failure remains authoritative. */ }
      if (isPassThrough(error)) throw error
      throw mathStorageError('学习计划', '读取', error)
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

  return Object.freeze({ createPlan, updatePlan, getPlan, listPlans, ensureSchema, close, get closed() { return closed } })
}
