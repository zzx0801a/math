import {
  PLAN_SUBJECTS, PLAN_STAGES, PLAN_STATUSES, PLAN_LIMITS,
} from './study-plan-validation.js'
import { STATISTIC_GROUPS, STUDY_LIMITS } from './study-validation.js'

export const PLAN_TOOLS = Object.freeze({
  create: 'math_create_study_plan',
  update: 'math_update_study_plan',
  get: 'math_get_study_plan',
  list: 'math_list_study_plans',
})
export const STATISTIC_TOOLS = Object.freeze({
  record: 'math_record_study',
  update: 'math_update_study_record',
  void: 'math_void_study_record',
  list: 'math_list_study_records',
  summary: 'math_study_summary',
})

const nullableString = { oneOf: [{ type: 'string' }, { type: 'null' }] }
const nullableInteger = { oneOf: [{ type: 'integer' }, { type: 'null' }] }
const nullableReasonId = nullableInteger

const planFields = {
  id: { type: 'integer' },
  title: { type: 'string' },
  subject: { type: 'string', enum: [...PLAN_SUBJECTS] },
  targetScore: nullableInteger,
  stage: { type: 'string', enum: [...PLAN_STAGES] },
  planContent: { type: 'string' },
  status: { type: 'string', enum: [...PLAN_STATUSES] },
  createdAt: { type: 'string' },
  updatedAt: { type: 'string' },
}

const PLAN_OUTPUT = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: { ok: { type: 'boolean' }, plan: { type: 'object', additionalProperties: false, properties: planFields, required: Object.keys(planFields) } },
  required: ['ok', 'plan'],
})
const PLAN_LIST_OUTPUT = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    plans: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        properties: Object.fromEntries(Object.entries(planFields).filter(([key]) => key !== 'planContent')),
        required: Object.keys(planFields).filter(key => key !== 'planContent'),
      },
    },
    count: { type: 'integer' },
    total: { type: 'integer' },
  },
  required: ['ok', 'plans', 'count', 'total'],
})

const RECORD_FIELDS = Object.freeze({
  id: { type: 'integer' },
  planId: nullableInteger,
  questionId: { type: 'integer' },
  errorReasonId: nullableInteger,
  errorReason: nullableString,
  note: nullableString,
  recordedAt: { type: 'string' },
  updatedAt: { type: 'string' },
  voidedAt: nullableString,
})
const RECORD_OBJECT = Object.freeze({ type: 'object', additionalProperties: false, properties: RECORD_FIELDS, required: Object.keys(RECORD_FIELDS) })
const RECORD_OUTPUT = Object.freeze({
  type: 'object', additionalProperties: false,
  properties: { ok: { type: 'boolean' }, record: RECORD_OBJECT },
  required: ['ok', 'record'],
})
const RECORD_LIST_OUTPUT = Object.freeze({
  type: 'object', additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    records: { type: 'array', items: RECORD_OBJECT },
    count: { type: 'integer' },
    total: { type: 'integer' },
    includeVoided: { type: 'boolean' },
  },
  required: ['ok', 'records', 'count', 'total', 'includeVoided'],
})
const SUMMARY_OUTPUT = Object.freeze({
  type: 'object', additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    groupBy: { type: 'string' },
    totalRecords: { type: 'integer' },
    groups: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        properties: { key: nullableInteger, label: nullableString, count: { type: 'integer' } },
        required: ['key', 'label', 'count'],
      },
    },
    truncated: { type: 'boolean' },
  },
  required: ['ok', 'groupBy', 'totalRecords', 'groups', 'truncated'],
})

const idSchema = { type: 'integer', description: '正整数 ID。' }
const nullablePlanId = {
  ...nullableInteger,
  description: '可选的已有学习计划 ID；传 null 或省略表示不关联计划；不能编造。',
}
const errorReasonIdInput = {
  ...nullableInteger,
  description: `已有 error_reason.id；传 null 清除本记录关联的错因；不能与 errorReason 同时提供。`,
}
const errorReasonTextInput = {
  ...nullableString,
  description: `错因文字（最多 ${STUDY_LIMITS.errorReason} 字符），沿用或新增 error_reason 字典记录；传 null 或空字符串清除关联；不能与 errorReasonId 同时提供。只在有学生真实错因或用户明确更正时提供。`,
}
const noteInput = {
  ...nullableString,
  description: `可选的学习备注，最多 ${STUDY_LIMITS.note} 字符；null 或空字符串清除。`,
}

function planSummary(plan) {
  return `#${plan.id}「${plan.title}」｜${plan.subject}｜目标 ${plan.targetScore ?? '未设置'}｜阶段 ${plan.stage}｜状态 ${plan.status}｜更新于 ${plan.updatedAt}`
}

function renderPlan(_args, value) {
  return [{
    type: 'text',
    text: `已保存学习计划 #${value.plan.id}\n${planSummary(value.plan)}\n${value.plan.planContent}\n（创建于 ${value.plan.createdAt}；更新于 ${value.plan.updatedAt}）`,
  }]
}

function renderPlanList(_args, value) {
  const lines = value.plans.length === 0
    ? ['没有符合条件的已保存学习计划。']
    : value.plans.map((plan, index) => `${index + 1}. ${planSummary(plan)}`)
  return [{
    type: 'text',
    text: `共 ${value.total} 份符合条件的计划，本页返回 ${value.count} 份（不含正文；查看完整计划请使用 ${PLAN_TOOLS.get}）：\n${lines.join('\n')}`,
  }]
}

function renderRecord(_args, value) {
  const record = value.record
  const state = record.voidedAt === null ? '有效' : `已作废于 ${record.voidedAt}`
  const reason = record.errorReasonId === null
    ? '未关联错因（不代表答对）'
    : `错因 #${record.errorReasonId}：${record.errorReason ?? '（字典中的文字缺失）'}`
  return [{
    type: 'text',
    text: `学习统计记录 #${record.id}（${state}）\n题目 #${record.questionId}｜计划 ${record.planId === null ? '未关联' : `#${record.planId}`}｜${reason}\n备注：${record.note ?? '无'}\n记录于 ${record.recordedAt}；更新于 ${record.updatedAt}`,
  }]
}

function renderRecordList(_args, value) {
  const heading = `共 ${value.total} 条匹配记录，本页返回 ${value.count} 条（${value.includeVoided ? '包含已作废记录' : '仅有效记录'}）。`
  if (value.records.length === 0) return [{ type: 'text', text: `${heading}没有可显示的学习统计记录。` }]
  const lines = value.records.map(record => {
    const state = record.voidedAt === null ? '有效' : `作废于 ${record.voidedAt}`
    const reason = record.errorReasonId === null ? '错因未关联' : `错因#${record.errorReasonId} ${record.errorReason ?? ''}`
    return `#${record.id} [${state}] 题目#${record.questionId} 计划${record.planId === null ? '未关联' : `#${record.planId}`} ${reason}；入库 ${record.recordedAt}${record.note === null ? '' : `；备注：${record.note}`}`
  })
  return [{ type: 'text', text: `${heading}\n${lines.join('\n')}` }]
}

function renderSummary(_args, value) {
  if (value.groupBy === 'none') {
    return [{ type: 'text', text: `统计口径：仅当前有效学习记录，按录入时间筛选（不是实际学习日期）。共 ${value.totalRecords} 条学习记录；每行是对一道题的一次记录，不包含时长、正确率或计划任务完成情况。` }]
  }
  const label = { question: '题目', error_reason: '错因', plan: '计划' }[value.groupBy]
  const lines = value.groups.map(group => `${label} ${group.key === null ? 'NULL（未关联）' : `#${group.key}`}：${group.count} 条${group.label === null || group.label === '' ? '' : `｜${group.label}`}`)
  const truncation = value.truncated ? `\n分组超过 ${STUDY_LIMITS.groupLimit} 个，只展示记录数最多的前 ${STUDY_LIMITS.groupLimit} 组；totalRecords 仍为全部匹配有效记录数。` : ''
  return [{
    type: 'text',
    text: `统计口径：仅有效记录，按入库时间筛选，分组键为 ${label}；共 ${value.totalRecords} 条。只列出至少有一条记录的组，未出现的键表示当前筛选下没有记录。不包含时长或正确率。\n${lines.join('\n') || '没有匹配的有效学习记录。'}${truncation}`,
  }]
}

function planProperty(name, label, limit) {
  return { type: 'string', description: `${label}，最多 ${limit} 个字符。` }
}

/**
 * Build plan and study-statistics tools. Every operation is model-driven and
 * checks live workspace membership before touching any store.
 */
export function createStudyTools(planStore, statisticsStore, inMathWorkspace, prefix) {
  const refuse = () => new Error(`math 学习工具仅在名称以 ${prefix} 开头的工作区会话中可用；本次调用未写入 MySQL。`)
  const presented = title => args => ({ card: 'generic', title, kind: 'other', rawInput: args })
  const planListParams = {
    type: 'object', additionalProperties: false,
    properties: {
      status: { type: 'string', enum: [...PLAN_STATUSES], description: '可选；只列该状态。' },
      limit: { type: 'integer', description: '返回最近更新的计划条数，1–50，默认 10。' },
    },
  }
  const planCreateProperties = {
    title: planProperty('title', '计划标题', PLAN_LIMITS.title),
    subject: { type: 'string', enum: [...PLAN_SUBJECTS], description: '考型；未确认时省略或填 未指定。' },
    targetScore: { ...nullableInteger, description: '数学单科目标分，1–150；未确认时省略或 null。' },
    stage: { type: 'string', enum: [...PLAN_STAGES], description: '当前备考阶段；未确认时省略或填 未指定。' },
    planContent: planProperty('planContent', '完整计划正文（含阶段建议、方法、注意事项）', PLAN_LIMITS.planContent),
    status: { type: 'string', enum: [...PLAN_STATUSES], description: '初始状态，默认 草稿。' },
  }
  const createPlan = {
    name: PLAN_TOOLS.create,
    description: '把一份完整学习计划作为 study_plans 主表的一行保存到本地 math 库。仅当用户明确要求保存计划或确认保存时调用；只讨论、未保存不算已建档。没有阶段或任务子表。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: planCreateProperties,
      required: ['title', 'planContent'],
    },
    output: { schema: PLAN_OUTPUT, render: renderPlan },
    host: 'independent',
    async execute(args, exec) {
      if (!inMathWorkspace(exec.agent)) throw refuse()
      return planStore.createPlan(args, exec.signal)
    },
    presentCall: presented('保存学习计划到本地 MySQL'),
  }
  const updatePlan = {
    name: PLAN_TOOLS.update,
    description: '修改已保存的学习计划，只传要改的字段；更新或归档直接改主表，不新建行、不记录变更历史。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'integer', description: '已有学习计划 ID。' },
        title: planProperty('title', '新的计划标题', PLAN_LIMITS.title),
        subject: { type: 'string', enum: [...PLAN_SUBJECTS], description: '新的考型。' },
        targetScore: { ...nullableInteger, description: '新的数学目标分，1–150；传 null 清除。' },
        stage: { type: 'string', enum: [...PLAN_STAGES], description: '新的当前阶段。' },
        planContent: planProperty('planContent', '新的完整计划正文', PLAN_LIMITS.planContent),
        status: { type: 'string', enum: [...PLAN_STATUSES], description: '新的计划状态；结束的计划用 已归档，不硬删除。' },
      },
      required: ['id'],
    },
    output: { schema: PLAN_OUTPUT, render: renderPlan },
    host: 'independent',
    async execute(args, exec) {
      if (!inMathWorkspace(exec.agent)) throw refuse()
      return planStore.updatePlan(args, exec.signal)
    },
    presentCall: presented('更新本地 MySQL 学习计划'),
  }
  const getPlan = {
    name: PLAN_TOOLS.get,
    description: '按 ID 读取一份已保存的完整学习计划，包括正文。',
    parameters: { type: 'object', additionalProperties: false, properties: { id: { type: 'integer', description: '已有学习计划 ID。' } }, required: ['id'] },
    output: { schema: PLAN_OUTPUT, render: renderPlan },
    host: 'independent',
    async execute(args, exec) {
      if (!inMathWorkspace(exec.agent)) throw refuse()
      return planStore.getPlan(args, exec.signal)
    },
    presentCall: presented('读取本地 MySQL 学习计划'),
  }
  const listPlans = {
    name: PLAN_TOOLS.list,
    description: '列出已保存的学习计划摘要（不含正文），可按状态筛选，最近更新在前。',
    parameters: planListParams,
    output: { schema: PLAN_LIST_OUTPUT, render: renderPlanList },
    host: 'independent',
    async execute(args, exec) {
      if (!inMathWorkspace(exec.agent)) throw refuse()
      return planStore.listPlans(args, exec.signal)
    },
    presentCall: presented('列出本地 MySQL 学习计划'),
  }

  const recordStudy = {
    name: STATISTIC_TOOLS.record,
    description: '向 study_statistics 新增一条实际学习记录：一行表示对一道已保存题目的一次学习或复盘。只记录用户明确汇报的学习；同一题多学一次可再记一行。老师讲解、仅保存新题不算学习记录。没有时长、活动类型、作答正确率或实际学习日期字段。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        questionId: { type: 'integer', description: '必填。要记录的学习所涉及的题目，必须是已经保存在 math_questions 的真实 id；可先调用 math_save_question 取得。' },
        planId: nullablePlanId,
        errorReasonId: errorReasonIdInput,
        errorReason: errorReasonTextInput,
        note: noteInput,
      },
      required: ['questionId'],
    },
    output: { schema: RECORD_OUTPUT, render: renderRecord },
    host: 'independent',
    async execute(args, exec) {
      if (!inMathWorkspace(exec.agent)) throw refuse()
      return statisticsStore.recordStudy(args, exec.signal)
    },
    presentCall: presented('记录一条学习统计'),
  }
  const updateRecord = {
    name: STATISTIC_TOOLS.update,
    description: '更正一条尚未作废的学习统计记录，只传要改的字段。不会改动入库时间；已作废的记录不能更正，只能重新记录。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'integer', description: '已有学习统计记录 ID。' },
        planId: nullablePlanId,
        errorReasonId: errorReasonIdInput,
        errorReason: errorReasonTextInput,
        note: noteInput,
      },
      required: ['id'],
    },
    output: { schema: RECORD_OUTPUT, render: renderRecord },
    host: 'independent',
    async execute(args, exec) {
      if (!inMathWorkspace(exec.agent)) throw refuse()
      return statisticsStore.updateStatistic(args, exec.signal)
    },
    presentCall: presented('更正本地学习统计记录'),
  }
  const voidRecord = {
    name: STATISTIC_TOOLS.void,
    description: '作废误录或重复的学习统计记录：保留行作为审计痕迹，但不再计入无 includeVoided 的查询和汇总。重复调用保持首次作废时间。仅用于确实误记或重复，不代替更正，也不删除题目或计划。',
    parameters: { type: 'object', additionalProperties: false, properties: { id: { type: 'integer', description: '要作废的学习统计记录 ID。' } }, required: ['id'] },
    output: { schema: RECORD_OUTPUT, render: renderRecord },
    host: 'independent',
    async execute(args, exec) {
      if (!inMathWorkspace(exec.agent)) throw refuse()
      return statisticsStore.voidStatistic(args, exec.signal)
    },
    presentCall: presented('作废学习统计记录'),
  }
  const filterProperties = {
    questionId: { type: 'integer', description: '可选；只查该题目 ID 的记录。' },
    errorReasonId: nullableReasonId,
    planId: nullableInteger,
    from: { type: 'string', description: '可选的入库时间下界，格式 YYYY-MM-DD HH:MM:SS[.mmm]，含边界，按数据库会话本地时区；不是实际学习日期。' },
    to: { type: 'string', description: '可选的入库时间上界，格式 YYYY-MM-DD HH:MM:SS[.mmm]，含边界；不能早于 from。' },
  }
  const listRecords = {
    name: STATISTIC_TOOLS.list,
    description: '按题目、计划、错因或入库时间读取学习统计明细，最新记录在前；默认只返回有效记录，可显式包含已作废记录。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        ...filterProperties,
        includeVoided: { type: 'boolean', description: '是否包含已作废记录，默认 false。' },
        limit: { type: 'integer', description: `返回最多条数，1–${STUDY_LIMITS.listLimit}，默认 10。` },
      },
    },
    output: { schema: RECORD_LIST_OUTPUT, render: renderRecordList },
    host: 'independent',
    async execute(args, exec) {
      if (!inMathWorkspace(exec.agent)) throw refuse()
      return statisticsStore.listStatistics(args, exec.signal)
    },
    presentCall: presented('读取本地学习统计记录'),
  }
  const summary = {
    name: STATISTIC_TOOLS.summary,
    description: '汇总有效学习统计记录的条数，可按题目、错因或计划分组，或按相同条件筛选。口径是入库记录数：一条=对一道题的一次记录；不是学习时长、题目总数、答对率或计划完成率，也不代表实际学习日期。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        ...filterProperties,
        groupBy: { type: 'string', enum: [...STATISTIC_GROUPS], description: 'none（仅总条数）、question（按题目）、error_reason（按错因，含 NULL 组）、plan（按计划，含 NULL 组）。' },
      },
    },
    output: { schema: SUMMARY_OUTPUT, render: renderSummary },
    host: 'independent',
    async execute(args, exec) {
      if (!inMathWorkspace(exec.agent)) throw refuse()
      return statisticsStore.summarizeStatistics(args, exec.signal)
    },
    presentCall: presented('汇总本地学习统计'),
  }

  return Object.freeze([createPlan, updatePlan, getPlan, listPlans, recordStudy, updateRecord, voidRecord, listRecords, summary])
}
