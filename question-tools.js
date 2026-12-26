export const SAVE_QUESTION_TOOL = 'math_save_question'
export const UPDATE_QUESTION_TOOL = 'math_update_question'
export const LIST_KNOWLEDGE_POINTS_TOOL = 'math_list_knowledge_points'

const pointLabel = points => points.map(point => `${point.name}（#${point.id}）`).join('、')

const OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    id: { type: 'integer' },
    errorTime: { type: 'string' },
    hasErrorDetails: { type: 'boolean' },
    errorReasonId: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
    knowledgePoints: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { id: { type: 'integer' }, name: { type: 'string' } },
        required: ['id', 'name'],
      },
    },
  },
  required: ['ok', 'id', 'errorTime', 'hasErrorDetails', 'errorReasonId', 'knowledgePoints'],
})

const questionText = {
  type: 'string',
  description: '题目原文，保留条件、选项、分问及必要的数学记号。',
}
const answerText = { type: 'string', description: '经过核验的正确答案。' }
const analysisText = { type: 'string', description: '给出正确答案的完整关键解析与必要推导。' }
const knowledgePointsText = {
  type: 'array',
  items: { type: 'string', description: '一个规范、简洁的考点名称，如“二重积分交换积分次序”；去除首尾空白后 1–255 字符，不能为空白。' },
  description: '题目所属的多个考点名称，1–10 项。每项应是具体且规范、可复用的名称（例如“莱布尼茨判别法”“绝对收敛与条件收敛”“p 级数的敛散性”），不要只写“高数”或把整段长解析当作一个考点。只提交名称，不提交数字 ID 或逗号拼接的字符串。',
}
const wrongAnswerText = {
  type: 'string',
  description: '仅当学生实际给出自己的错误解法或明确做错的答案时填写该错误结论或关键错误式，并与 errorReason 同时提供；否则省略，不要用老师推测的错误或占位文本。',
}
const errorReasonText = {
  type: 'string',
  description: '仅当学生实际给出错误解法时，填写可定位的具体错误原因（如误用定理条件、漏项、计算错误），并与 wrongAnswer 同时提供；否则省略。',
}

function refuseOutsideWorkspace(prefix) {
  return new Error(`math 错题工具仅在名称以 ${prefix} 开头的工作区会话中可用；本次调用未写入 MySQL。`)
}

/**
 * Build plain DSH ToolDefinition-compatible objects without importing Host
 * internals. `inMathWorkspace(agent)` checks live workspace membership.
 */
export function createQuestionTools(store, inMathWorkspace, prefix) {
  const output = {
    schema: OUTPUT_SCHEMA,
    render: (_args, value) => {
      const detail = value.hasErrorDetails
        ? '已包含学生的错误答案与错误原因。'
        : '未提供学生的错误解法，错误答案和错误原因均为空（NULL）。'
      const reason = value.errorReasonId === null ? '' : `错因字典 ID：${value.errorReasonId}。`
      return [{ type: 'text', text: `本地 MySQL 已保存错题记录 #${value.id}，错误时间：${value.errorTime}。${detail}${reason}考点：${pointLabel(value.knowledgePoints)}。` }]
    },
  }

  const save = {
    name: SAVE_QUESTION_TOOL,
    description: '将新求解并核验过的一道考研数学题保存到本地 MySQL：题目、正确答案、解析、多个考点名称和错误时间（数据库写入时的本地时间）。各考点按名称存入字典，题目通过中间表关联其 ID。同一道题只调用一次；后续补充错因或更正字段使用 math_update_question。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        question: { ...questionText, description: `${questionText.description}（必填）` },
        correctAnswer: { ...answerText, description: `${answerText.description}（必填）` },
        analysis: { ...analysisText, description: `${analysisText.description}（必填）` },
        knowledgePoints: { ...knowledgePointsText, description: `${knowledgePointsText.description}（必填）` },
        wrongAnswer: wrongAnswerText,
        errorReason: errorReasonText,
      },
      required: ['question', 'correctAnswer', 'analysis', 'knowledgePoints'],
    },
    output,
    host: 'independent',
    async execute(args, exec) {
      if (!inMathWorkspace(exec.agent)) throw refuseOutsideWorkspace(prefix)
      return store.saveQuestion(args, exec.signal)
    },
    presentCall: args => ({ card: 'generic', title: '保存错题到本地 MySQL', kind: 'other', rawInput: args }),
  }

  const update = {
    name: UPDATE_QUESTION_TOOL,
    description: '更新已保存的一道错题，尤其用于学生补充或更正错误解法、错因或考点。只提供需要修改的字段；不会新建记录，也不会修改最初的错误时间。传入 knowledgePoints 时完整替换该题的考点集合，省略则保持原考点；不影响其他题目的关联。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'integer', description: '此前 math_save_question 返回的错题记录 id。' },
        question: questionText,
        correctAnswer: answerText,
        analysis: analysisText,
        knowledgePoints: knowledgePointsText,
        wrongAnswer: wrongAnswerText,
        errorReason: errorReasonText,
      },
      required: ['id'],
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{
        type: 'text',
        text: `本地 MySQL 已更新错题记录 #${value.id}，错误时间保持为：${value.errorTime}。${value.hasErrorDetails ? `该记录当前包含学生的错误答案与错误原因。${value.errorReasonId === null ? '' : `错因字典 ID：${value.errorReasonId}。`}` : '该记录当前没有错误答案和错误原因（均为 NULL）。'}当前考点：${pointLabel(value.knowledgePoints)}。`,
      }],
    },
    host: 'independent',
    async execute(args, exec) {
      if (!inMathWorkspace(exec.agent)) throw refuseOutsideWorkspace(prefix)
      return store.updateQuestion(args, exec.signal)
    },
    presentCall: args => ({ card: 'generic', title: '更新本地 MySQL 错题记录', kind: 'other', rawInput: args }),
  }

  const listKnowledgePoints = {
    name: LIST_KNOWLEDGE_POINTS_TOOL,
    description: '查询本地 math 库已有的规范考点字典，用于保存或更新错题前优先复用已有名称，避免建立近似的重复考点。只读，不创建或修改考点。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        query: { type: 'string', description: '可选的名称片段，按原文子串筛选（不区分拉丁字母大小写），如“积分”；省略或 null 列出全部已有考点。最多 255 字符。' },
        limit: { type: 'integer', description: '最多返回多少条，1–50，默认 20。' },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          knowledgePoints: {
            type: 'array',
            items: { type: 'object', additionalProperties: false, properties: { id: { type: 'integer' }, name: { type: 'string' } }, required: ['id', 'name'] },
          },
          count: { type: 'integer' },
          total: { type: 'integer' },
        },
        required: ['ok', 'knowledgePoints', 'count', 'total'],
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.total === 0
          ? '考点字典中没有符合条件的已有记录（查询不创建考点）。'
          : `共 ${value.total} 个符合条件的已有考点，显示 ${value.count} 个（仅名称和 ID，不涉及任何统计）：\n${value.knowledgePoints.map(point => `#${point.id} ${point.name}`).join('\n')}`,
      }],
    },
    host: 'independent',
    async execute(args, exec) {
      if (!inMathWorkspace(exec.agent)) throw refuseOutsideWorkspace(prefix)
      return store.listKnowledgePoints(args, exec.signal)
    },
    presentCall: args => ({ card: 'generic', title: '查询本地 MySQL 考点字典', kind: 'other', rawInput: args }),
  }

  return Object.freeze([save, update, listKnowledgePoints])
}

/**
 * A live, read-only tool source for ctx.tools.include(). Visibility follows the
 * same scoped membership as the teacher prompt. DSH resolves unscoped listings
 * for catalogs; actual execution is guarded again in each tool body.
 */
export function createWorkspaceToolSource(definitions, isAllowedScope) {
  const byName = new Map(definitions.map(definition => [definition.name, definition]))
  return Object.freeze({
    get(name, scope) {
      if (scope !== undefined && !isAllowedScope(scope)) return undefined
      return byName.get(name)
    },
    getAll(scope) {
      if (scope !== undefined && !isAllowedScope(scope)) return []
      return [...byName.values()]
    },
  })
}
