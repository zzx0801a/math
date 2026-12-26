import { normalizeKnowledgePoints } from './knowledge-points.js'

/**
 * Validate and normalize untrusted tool arguments before they reach SQL.
 * Fields are trimmed only at the edges; mathematical text and its line breaks
 * are otherwise preserved exactly as submitted.
 */
export const QUESTION_LIMITS = Object.freeze({
  question: 100_000,
  correctAnswer: 100_000,
  analysis: 200_000,
  wrongAnswer: 20_000,
  errorReason: 20_000,
})

const REQUIRED_FIELDS = ['question', 'correctAnswer', 'analysis']
const ERROR_FIELDS = ['wrongAnswer', 'errorReason']
const SAVE_KEYS = new Set([...REQUIRED_FIELDS, 'knowledgePoints', ...ERROR_FIELDS])
const UPDATE_KEYS = new Set(['id', ...REQUIRED_FIELDS, 'knowledgePoints', ...ERROR_FIELDS])

const FIELD_LABELS = Object.freeze({
  question: '题目',
  correctAnswer: '正确答案',
  analysis: '解析',
  wrongAnswer: '错误答案',
  errorReason: '错误原因',
})

export class QuestionInputError extends Error {
  constructor(message) {
    super(message)
    this.name = 'QuestionInputError'
  }
}

function objectInput(input, allowed) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new QuestionInputError('错题参数必须是一个对象。')
  }
  const unknown = Object.keys(input).filter(key => !allowed.has(key))
  if (unknown.length > 0) {
    throw new QuestionInputError(`错题参数包含不支持的字段：${unknown.join('、')}。`)
  }
}

function text(value, field) {
  const label = FIELD_LABELS[field]
  if (typeof value !== 'string') throw new QuestionInputError(`${label}（${field}）必须是字符串。`)
  const normalized = value.trim()
  if (normalized.length === 0) throw new QuestionInputError(`${label}（${field}）不能为空。`)
  if (normalized.length > QUESTION_LIMITS[field]) {
    throw new QuestionInputError(`${label}（${field}）不能超过 ${QUESTION_LIMITS[field]} 个字符。`)
  }
  return normalized
}

function errorPair(input) {
  for (const field of ERROR_FIELDS) {
    if (Object.hasOwn(input, field) && input[field] !== null && typeof input[field] !== 'string') {
      throw new QuestionInputError(`${FIELD_LABELS[field]}（${field}）必须是字符串。`)
    }
  }
  const supplied = ERROR_FIELDS.filter(field => Object.hasOwn(input, field))
  if (supplied.length === 0) return undefined
  if (supplied.length !== ERROR_FIELDS.length) {
    throw new QuestionInputError('错误答案（wrongAnswer）和错误原因（errorReason）必须同时提供；没有错误解法时两者都省略。')
  }
  const values = {}
  for (const field of ERROR_FIELDS) {
    const value = input[field]
    values[field] = value === null || value.trim() === '' ? null : text(value, field)
  }
  if ((values.wrongAnswer === null) !== (values.errorReason === null)) {
    throw new QuestionInputError('错误答案和错误原因必须同时为非空文字，或同时为 null／空以清空；不能只清空一项。')
  }
  return values
}

/** Validate a new question. Missing or blank optional error fields are stored as NULL. */
export function normalizeNewQuestion(input) {
  objectInput(input, SAVE_KEYS)
  const record = Object.fromEntries(REQUIRED_FIELDS.map(field => [field, text(input[field], field)]))
  if (!Object.hasOwn(input, 'knowledgePoints')) throw new QuestionInputError('题目考点（knowledgePoints）不能为空，必须提供 1 到 10 个已有考点的正整数 ID。')
  record.knowledgePoints = normalizeKnowledgePoints(input.knowledgePoints)
  const pair = errorPair(input)
  record.wrongAnswer = pair?.wrongAnswer ?? null
  record.errorReason = pair?.errorReason ?? null
  return Object.freeze(record)
}

/** Validate a partial edit. Omitted columns stay unchanged; error fields are edited together. */
export function normalizeQuestionUpdate(input) {
  objectInput(input, UPDATE_KEYS)
  const id = input.id
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) {
    throw new QuestionInputError('更新错题时必须提供有效的正整数 id。')
  }
  const patch = {}
  for (const field of REQUIRED_FIELDS) {
    if (Object.hasOwn(input, field)) patch[field] = text(input[field], field)
  }
  if (Object.hasOwn(input, 'knowledgePoints')) patch.knowledgePoints = normalizeKnowledgePoints(input.knowledgePoints)
  if (Object.hasOwn(input, 'wrongAnswer') || Object.hasOwn(input, 'errorReason')) {
    const pair = errorPair(input)
    // Both fields were supplied (errorPair checks that); a pair of nulls clears
    // the mistake details while keeping the original question and error_time.
    patch.wrongAnswer = pair.wrongAnswer
    patch.errorReason = pair.errorReason
  }
  if (Object.keys(patch).length === 0) {
    throw new QuestionInputError('至少提供题目、正确答案、解析、考点或同时两项错因字段之一以供更新。')
  }
  return Object.freeze({ id, patch: Object.freeze(patch) })
}
