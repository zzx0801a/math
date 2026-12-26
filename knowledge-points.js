/**
 * Normalize model-supplied knowledge-point names and resolve them against the
 * shared dictionary. Names within a question are resolved first and deduplicated
 * by id, so collation-equivalent spellings do not create duplicate links.
 */
export const KNOWLEDGE_POINT_LIMITS = Object.freeze({
  name: 255,
  perQuestion: 10,
  listDefault: 20,
  listMax: 50,
})

export class KnowledgePointInputError extends Error {
  constructor(message) {
    super(message)
    this.name = 'KnowledgePointInputError'
  }
}

function plainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Return trimmed names in input order. Structural and blank values are rejected. */
export function normalizeKnowledgePoints(input) {
  if (!Array.isArray(input)) {
    throw new KnowledgePointInputError('考点参数 knowledgePoints 必须是考点名称数组，不能是字符串或单个 ID。')
  }
  if (input.length < 1 || input.length > KNOWLEDGE_POINT_LIMITS.perQuestion) {
    throw new KnowledgePointInputError(`每道题必须提供 1 到 ${KNOWLEDGE_POINT_LIMITS.perQuestion} 个考点名称。`)
  }
  return Object.freeze(input.map((value, index) => {
    if (typeof value !== 'string') {
      throw new KnowledgePointInputError(`knowledgePoints[${index}] 必须是考点名称字符串。`)
    }
    const name = value.trim()
    if (name.length === 0) throw new KnowledgePointInputError(`knowledgePoints[${index}] 不能为空或纯空白。`)
    if (name.length > KNOWLEDGE_POINT_LIMITS.name) {
      throw new KnowledgePointInputError(`knowledgePoints[${index}] 不能超过 ${KNOWLEDGE_POINT_LIMITS.name} 个字符。`)
    }
    return name
  }))
}

/** Validate the optional substring and page size of the dictionary listing. */
export function normalizeKnowledgePointList(input = {}) {
  if (!plainObject(input)) throw new KnowledgePointInputError('考点列表参数必须是一个对象。')
  const unknown = Object.keys(input).filter(key => key !== 'query' && key !== 'limit')
  if (unknown.length > 0) throw new KnowledgePointInputError(`考点列表参数包含不支持的字段：${unknown.join('、')}。`)
  let query = null
  if (Object.hasOwn(input, 'query') && input.query !== null) {
    if (typeof input.query !== 'string') throw new KnowledgePointInputError('query 必须是字符串。')
    query = input.query.trim()
    if (query.length > KNOWLEDGE_POINT_LIMITS.name) {
      throw new KnowledgePointInputError(`query 不能超过 ${KNOWLEDGE_POINT_LIMITS.name} 个字符。`)
    }
    if (query === '') query = null
  }
  const limit = input.limit === undefined ? KNOWLEDGE_POINT_LIMITS.listDefault : input.limit
  if (!Number.isInteger(limit) || limit < 1 || limit > KNOWLEDGE_POINT_LIMITS.listMax) {
    throw new KnowledgePointInputError(`考点列表 limit 必须是 1 到 ${KNOWLEDGE_POINT_LIMITS.listMax} 的整数。`)
  }
  return Object.freeze({ query, limit })
}

/**
 * Insert or reuse a unique name inside the caller's transaction. MySQL's
 * unique index on name serializes concurrent first insertions; LAST_INSERT_ID
 * returns the existing id when another transaction won the race.
 */
export async function findOrCreateKnowledgePoint(connection, pointsTable, name) {
  const [result] = await connection.execute(
    `INSERT INTO ${pointsTable} (name) VALUES (?)
     ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
    [name],
  )
  const id = Number(result.insertId)
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('MySQL 返回了无效的考点记录 id。')
  return id
}

/** Resolve a validated name array to distinct, persisted dictionary rows. */
export async function resolveKnowledgePoints(connection, pointsTable, names) {
  const ids = new Set()
  // Stable dictionary insertion order prevents avoidable lock cycles when two
  // transactions introduce the same set of new names in opposite orders.
  const uniqueNames = [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  for (const name of uniqueNames) ids.add(await findOrCreateKnowledgePoint(connection, pointsTable, name))
  const ordered = [...ids].sort((a, b) => a - b)
  const placeholders = ordered.map(() => '?').join(', ')
  const [rows] = await connection.execute(
    `SELECT id, name FROM ${pointsTable} WHERE id IN (${placeholders}) ORDER BY id ASC`,
    ordered,
  )
  if (rows.length !== ordered.length) throw new Error('部分已解析的考点无法从字典读回。')
  return Object.freeze(rows.map(row => Object.freeze({ id: Number(row.id), name: String(row.name) })))
}
