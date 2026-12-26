export const PLAN_SUBJECTS = Object.freeze(['未指定', '数学一', '数学二', '数学三'])
export const PLAN_STAGES = Object.freeze(['未指定', '基础', '强化', '冲刺'])
export const PLAN_STATUSES = Object.freeze(['草稿', '进行中', '暂停', '已完成', '已归档'])
export const PLAN_LIMITS = Object.freeze({ title: 255, planContent: 100_000 })

const CREATE_KEYS = new Set(['title', 'subject', 'targetScore', 'stage', 'planContent', 'status'])
const UPDATE_KEYS = new Set(['id', ...CREATE_KEYS])
const LIST_KEYS = new Set(['status', 'limit'])

export class PlanInputError extends Error {
  constructor(message) {
    super(message)
    this.name = 'PlanInputError'
  }
}

function plainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new PlanInputError('学习计划参数必须是一个对象。')
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new PlanInputError('学习计划参数必须是一个对象。')
  }
}

function allowedObject(value, allowed) {
  plainObject(value)
  const unknown = Object.keys(value).filter(key => !allowed.has(key))
  if (unknown.length > 0) throw new PlanInputError(`学习计划参数包含不支持的字段：${unknown.join('、')}。`)
}

function textValue(value, field, label, limit) {
  if (typeof value !== 'string') throw new PlanInputError(`${label}（${field}）必须是字符串。`)
  const normalized = value.trim()
  if (normalized.length === 0) throw new PlanInputError(`${label}（${field}）不能为空。`)
  if (normalized.length > limit) throw new PlanInputError(`${label}（${field}）不能超过 ${limit} 个字符。`)
  return normalized
}

function oneOf(value, field, label, allowed) {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new PlanInputError(`${label}（${field}）必须是以下值之一：${allowed.join('、')}。`)
  }
  return value
}

function scoreValue(value) {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 150) {
    throw new PlanInputError('数学目标分（targetScore）必须是 1 到 150 的整数或 null。')
  }
  return value
}

function positiveId(value, label = 'id') {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new PlanInputError(`学习计划 ${label} 必须是正整数。`)
  }
  return value
}

export function normalizeNewPlan(input) {
  allowedObject(input, CREATE_KEYS)
  return Object.freeze({
    title: textValue(input.title, 'title', '计划标题', PLAN_LIMITS.title),
    subject: input.subject === undefined ? '未指定' : oneOf(input.subject, 'subject', '考型', PLAN_SUBJECTS),
    targetScore: input.targetScore === undefined ? null : scoreValue(input.targetScore),
    stage: input.stage === undefined ? '未指定' : oneOf(input.stage, 'stage', '当前阶段', PLAN_STAGES),
    planContent: textValue(input.planContent, 'planContent', '计划正文', PLAN_LIMITS.planContent),
    status: input.status === undefined ? '草稿' : oneOf(input.status, 'status', '计划状态', PLAN_STATUSES),
  })
}

export function normalizePlanUpdate(input) {
  allowedObject(input, UPDATE_KEYS)
  const id = positiveId(input.id)
  const patch = {}
  if (Object.hasOwn(input, 'title')) patch.title = textValue(input.title, 'title', '计划标题', PLAN_LIMITS.title)
  if (Object.hasOwn(input, 'subject')) patch.subject = oneOf(input.subject, 'subject', '考型', PLAN_SUBJECTS)
  if (Object.hasOwn(input, 'targetScore')) patch.targetScore = scoreValue(input.targetScore)
  if (Object.hasOwn(input, 'stage')) patch.stage = oneOf(input.stage, 'stage', '当前阶段', PLAN_STAGES)
  if (Object.hasOwn(input, 'planContent')) patch.planContent = textValue(input.planContent, 'planContent', '计划正文', PLAN_LIMITS.planContent)
  if (Object.hasOwn(input, 'status')) patch.status = oneOf(input.status, 'status', '计划状态', PLAN_STATUSES)
  if (Object.keys(patch).length === 0) {
    throw new PlanInputError('至少提供一个要修改的计划字段（id 除外）。')
  }
  return Object.freeze({ id, patch: Object.freeze(patch) })
}

export function normalizePlanId(input) {
  allowedObject(input, new Set(['id']))
  return positiveId(input.id)
}

export function normalizePlanList(input = {}) {
  allowedObject(input, LIST_KEYS)
  const limit = input.limit === undefined ? 10 : input.limit
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new PlanInputError('计划列表的 limit 必须是 1 到 50 的整数。')
  }
  const status = input.status === undefined || input.status === null ? null : oneOf(input.status, 'status', '计划状态', PLAN_STATUSES)
  return Object.freeze({ status, limit })
}
