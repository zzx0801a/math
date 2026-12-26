import { QUESTION_LIMITS } from './question-validation.js'

export const STUDY_LIMITS = Object.freeze({
  errorReason: QUESTION_LIMITS.errorReason,
  note: 20_000,
  listLimit: 50,
  groupLimit: 100,
})
export const STATISTIC_GROUPS = Object.freeze(['none', 'question', 'error_reason', 'plan'])
const INT_SIGNED_MAX = 2_147_483_647
const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/

const RECORD_KEYS = new Set(['questionId', 'planId', 'errorReasonId', 'errorReason', 'note'])
const UPDATE_KEYS = new Set(['id', 'planId', 'errorReasonId', 'errorReason', 'note'])
const FILTER_KEYS = ['questionId', 'errorReasonId', 'planId', 'from', 'to']
const LIST_KEYS = new Set([...FILTER_KEYS, 'includeVoided', 'limit'])
const SUMMARY_KEYS = new Set([...FILTER_KEYS, 'groupBy'])
const VOID_KEYS = new Set(['id'])

export class StudyInputError extends Error {
  constructor(message) {
    super(message)
    this.name = 'StudyInputError'
  }
}

export class StudyReferenceError extends Error {
  constructor(message) {
    super(message)
    this.name = 'StudyReferenceError'
  }
}

export class StatisticNotFoundError extends Error {
  constructor(id) {
    super(`未找到 id=${id} 的学习统计记录。`)
    this.name = 'StatisticNotFoundError'
  }
}

function allowedObject(value, allowed) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new StudyInputError('学习统计参数必须是一个对象。')
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new StudyInputError('学习统计参数必须是一个对象。')
  }
  const unknown = Object.keys(value).filter(key => !allowed.has(key))
  if (unknown.length > 0) throw new StudyInputError(`学习统计参数包含不支持的字段：${unknown.join('、')}。`)
}

function idValue(value, label, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new StudyInputError(`${label} 必须是 1 到 ${max} 的整数。`)
  }
  return value
}

function optionalReference(value, label, max = Number.MAX_SAFE_INTEGER) {
  if (value === null) return null
  return idValue(value, label, max)
}

function optionalText(value, field, label, limit) {
  if (value === null) return null
  if (typeof value !== 'string') throw new StudyInputError(`${label}（${field}）必须是字符串或 null。`)
  const normalized = value.trim()
  if (normalized.length === 0) return null
  if (normalized.length > limit) throw new StudyInputError(`${label}（${field}）不能超过 ${limit} 个字符。`)
  return normalized
}

function timestampValue(value, label) {
  if (typeof value !== 'string') throw new StudyInputError(`${label} 必须是 YYYY-MM-DD HH:MM:SS[.mmm] 格式的时间字符串。`)
  const match = TIMESTAMP.exec(value)
  if (match === null) throw new StudyInputError(`${label} 必须是 YYYY-MM-DD HH:MM:SS[.mmm] 格式的时间字符串（入库时间，不早于 1000 年）。`)
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number)
  if (year < 1000 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
    throw new StudyInputError(`${label} 不是有效的入库时间。`)
  }
  const calendar = new Date(Date.UTC(year, month - 1, day))
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) {
    throw new StudyInputError(`${label} 不是有效的日历日期。`)
  }
  const fraction = (match[7] ?? '').padEnd(3, '0')
  return `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}:${match[6]}.${fraction}`
}

/** Reject ambiguity instead of letting ID and text disagree about the same error reason. */
function suppliedReason(input) {
  const hasId = Object.hasOwn(input, 'errorReasonId')
  const hasText = Object.hasOwn(input, 'errorReason')
  if (hasId && hasText) {
    throw new StudyInputError('errorReasonId 与 errorReason 不能同时提供；提供错因文字或已有错因 ID 其中之一即可。')
  }
  if (hasId) return { kind: 'id', value: optionalReference(input.errorReasonId, '错因 ID（errorReasonId）', INT_SIGNED_MAX) }
  if (hasText) {
    if (input.errorReason === null) return { kind: 'clear' }
    const value = optionalText(input.errorReason, 'errorReason', '错误原因', STUDY_LIMITS.errorReason)
    return value === null ? { kind: 'clear' } : { kind: 'text', value }
  }
  return undefined
}

export function normalizeNewStatistic(input) {
  allowedObject(input, RECORD_KEYS)
  if (!Object.hasOwn(input, 'questionId')) throw new StudyInputError('记录学习统计必须提供题目 ID（questionId），请先保存题目再记录学习。')
  const record = {
    questionId: idValue(input.questionId, '题目 ID（questionId）'),
    planId: Object.hasOwn(input, 'planId') ? optionalReference(input.planId, '计划 ID（planId）') : null,
    note: Object.hasOwn(input, 'note') ? optionalText(input.note, 'note', '备注', STUDY_LIMITS.note) : null,
  }
  const reason = suppliedReason(input)
  record.reason = reason === undefined || reason.kind === 'clear' ? { kind: 'clear' } : reason
  return Object.freeze(record)
}

export function normalizeStatisticUpdate(input) {
  allowedObject(input, UPDATE_KEYS)
  const id = idValue(input.id, '学习统计记录 ID（id）')
  const patch = {}
  if (Object.hasOwn(input, 'planId')) {
    patch.planId = optionalReference(input.planId, '计划 ID（planId）')
  }
  if (Object.hasOwn(input, 'note')) {
    patch.note = optionalText(input.note, 'note', '备注', STUDY_LIMITS.note)
  }
  const reason = suppliedReason(input)
  if (reason !== undefined) patch.reason = reason
  if (Object.keys(patch).length === 0) {
    throw new StudyInputError('更正学习统计时至少提供一个要修改的字段（planId、errorReasonId、errorReason 或 note）。')
  }
  return Object.freeze({ id, patch: Object.freeze(patch) })
}

export function normalizeStatisticId(input) {
  allowedObject(input, VOID_KEYS)
  return idValue(input.id, '学习统计记录 ID（id）')
}

function filters(input, allowVoided) {
  const result = {}
  if (Object.hasOwn(input, 'questionId')) {
    result.questionId = input.questionId === null ? null : idValue(input.questionId, '题目 ID（questionId）')
  }
  if (Object.hasOwn(input, 'planId')) {
    result.planId = optionalReference(input.planId, '计划 ID（planId）')
  }
  if (Object.hasOwn(input, 'errorReasonId')) {
    result.errorReasonId = optionalReference(input.errorReasonId, '错因 ID（errorReasonId）', INT_SIGNED_MAX)
  }
  if (Object.hasOwn(input, 'from')) result.from = input.from === null ? null : timestampValue(input.from, 'from')
  if (Object.hasOwn(input, 'to')) result.to = input.to === null ? null : timestampValue(input.to, 'to')
  if (result.from && result.to && result.from > result.to) throw new StudyInputError('入库时间范围 from 不能晚于 to。')
  if (allowVoided) {
    result.includeVoided = input.includeVoided === true
    if (Object.hasOwn(input, 'includeVoided') && typeof input.includeVoided !== 'boolean') {
      throw new StudyInputError('includeVoided 必须是布尔值。')
    }
  }
  return result
}

export function normalizeStatisticList(input = {}) {
  allowedObject(input, LIST_KEYS)
  const result = filters(input, true)
  const limit = input.limit === undefined ? 10 : input.limit
  if (!Number.isInteger(limit) || limit < 1 || limit > STUDY_LIMITS.listLimit) {
    throw new StudyInputError(`记录列表的 limit 必须是 1 到 ${STUDY_LIMITS.listLimit} 的整数。`)
  }
  result.limit = limit
  return Object.freeze(result)
}

export function normalizeStatisticSummary(input = {}) {
  allowedObject(input, SUMMARY_KEYS)
  const result = filters(input, false)
  const groupBy = input.groupBy === undefined ? 'none' : input.groupBy
  if (!STATISTIC_GROUPS.includes(groupBy)) {
    throw new StudyInputError(`groupBy 必须是以下值之一：${STATISTIC_GROUPS.join('、')}。`)
  }
  result.groupBy = groupBy
  return Object.freeze(result)
}
