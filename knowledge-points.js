/**
 * Validate knowledge-point tool arguments. Saving a question accepts only
 * existing integer dictionary IDs; a missing canonical concept is created by
 * the separate createKnowledgePoint operation after a complete dictionary read.
 */
export const KNOWLEDGE_POINT_LIMITS = Object.freeze({
  name: 255,
  perQuestion: 10,
  listDefault: 50,
  listMax: 100,
  idMax: 4_294_967_295, // knowledge_points.id is INT UNSIGNED
})

export class KnowledgePointInputError extends Error {
  constructor(message) {
    super(message)
    this.name = 'KnowledgePointInputError'
  }
}

export class KnowledgePointReferenceError extends Error {
  constructor(message) {
    super(message)
    this.name = 'KnowledgePointReferenceError'
  }
}

function plainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Validate the sole canonical name of a new dictionary entry. */
export function normalizeKnowledgePointName(input) {
  if (!plainObject(input)) throw new KnowledgePointInputError('新建考点参数必须是一个对象，只包含规范考点名称 name。')
  const unknown = Object.keys(input).filter(key => key !== 'name')
  if (unknown.length > 0) throw new KnowledgePointInputError(`新建考点参数包含不支持的字段：${unknown.join('、')}。`)
  if (typeof input.name !== 'string') throw new KnowledgePointInputError('规范考点名称（name）必须是字符串。')
  const name = input.name.trim()
  if (name.length === 0) throw new KnowledgePointInputError('规范考点名称（name）不能为空或纯空白。')
  if (name.length > KNOWLEDGE_POINT_LIMITS.name) {
    throw new KnowledgePointInputError(`规范考点名称（name）不能超过 ${KNOWLEDGE_POINT_LIMITS.name} 个字符。`)
  }
  return name
}

/**
 * Validate a question's knowledgePoints: a nonempty array (1–10 items) of
 * existing dictionary IDs. Names, numeric strings, null, unknown structures,
 * fractional numbers and out-of-range integers are rejected. Duplicate valid
 * IDs are removed and the result is sorted in dictionary ID order.
 */
export function normalizeKnowledgePoints(input) {
  if (!Array.isArray(input)) {
    throw new KnowledgePointInputError('考点参数 knowledgePoints 必须是已有考点的正整数 ID 数组；名称请用 math_list_knowledge_points 查询或 math_create_knowledge_point 单独创建。')
  }
  if (input.length < 1 || input.length > KNOWLEDGE_POINT_LIMITS.perQuestion) {
    throw new KnowledgePointInputError(`每道题必须提供 1 到 ${KNOWLEDGE_POINT_LIMITS.perQuestion} 个考点 ID。`)
  }
  const ids = new Set()
  for (let index = 0; index < input.length; index += 1) {
    const id = input[index]
    if (!Number.isSafeInteger(id) || id < 1 || id > KNOWLEDGE_POINT_LIMITS.idMax) {
      throw new KnowledgePointInputError(`knowledgePoints[${index}] 必须是已存在考点的正整数 ID（1–${KNOWLEDGE_POINT_LIMITS.idMax}），不能传名称、数字字符串或小数。`)
    }
    ids.add(id)
  }
  return Object.freeze([...ids].sort((a, b) => a - b))
}

/** Validate the stable ID-ordered pagination used to read the full dictionary. */
export function normalizeKnowledgePointList(input = {}) {
  if (!plainObject(input)) throw new KnowledgePointInputError('考点列表参数必须是一个对象。')
  const unknown = Object.keys(input).filter(key => key !== 'limit' && key !== 'offset')
  if (unknown.length > 0) throw new KnowledgePointInputError(`考点列表参数包含不支持的字段：${unknown.join('、')}。`)
  const limit = input.limit === undefined ? KNOWLEDGE_POINT_LIMITS.listDefault : input.limit
  if (!Number.isInteger(limit) || limit < 1 || limit > KNOWLEDGE_POINT_LIMITS.listMax) {
    throw new KnowledgePointInputError(`考点列表 limit 必须是 1 到 ${KNOWLEDGE_POINT_LIMITS.listMax} 的整数。`)
  }
  const offset = input.offset === undefined ? 0 : input.offset
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new KnowledgePointInputError('考点列表 offset 必须是非负整数。')
  }
  return Object.freeze({ limit, offset })
}

/**
 * Read all requested IDs from the dictionary without creating any rows.
 * The caller validates that the number of returned rows matches the distinct
 * requested IDs; any missing ID rejects the entire question write.
 */
export async function resolveExistingKnowledgePoints(connection, pointsTable, ids) {
  if (!Array.isArray(ids) || ids.length === 0) throw new KnowledgePointInputError('至少需要一个已有考点 ID。')
  const placeholders = ids.map(() => '?').join(', ')
  const [rows] = await connection.execute(
    `SELECT id, name FROM ${pointsTable} WHERE id IN (${placeholders}) ORDER BY id ASC`,
    ids,
  )
  const known = new Set(rows.map(row => Number(row.id)))
  const missing = ids.filter(id => !known.has(id))
  if (missing.length > 0) {
    throw new KnowledgePointReferenceError(`考点 ID ${missing.join('、')} 不存在于 knowledge_points 字典，本次操作未写入任何数据。请先用 math_list_knowledge_points 查询已有考点；确定缺失时再用 math_create_knowledge_point 单独创建，保存题目不会自动新增考点。`)
  }
  return Object.freeze(rows.map(row => Object.freeze({ id: Number(row.id), name: String(row.name) })))
}
