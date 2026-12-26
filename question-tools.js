export const SAVE_QUESTION_TOOL = 'math_save_question'
export const UPDATE_QUESTION_TOOL = 'math_update_question'
export const LIST_KNOWLEDGE_POINTS_TOOL = 'math_list_knowledge_points'
export const CREATE_KNOWLEDGE_POINT_TOOL = 'math_create_knowledge_point'

const pointLabel = points => points.map(point => `${point.name}（#${point.id}）`).join('、')
const POINT_OBJECT = Object.freeze({
  type: 'object', additionalProperties: false,
  properties: { id: { type: 'integer' }, name: { type: 'string' } },
  required: ['id', 'name'],
})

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
  items: { type: 'integer', description: '一个已存在于 knowledge_points 字典的正整数考点 ID，来自实际查询结果。不能传名称、数字字符串或小数。' },
  description: '题目所属的多个已有考点的 ID 数组，1–10 项；重复 ID 会去重，返回按考点 ID 升序排列的规范 { id, name }。保存或更新题目不会自动新建考点；名称或逗号拼接字符串会被拒绝。如果字典没有合适概念，先用 math_create_knowledge_point 单独创建，再用返回的 ID。',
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
    description: '将新求解并核验过的一道考研数学题保存到本地 MySQL：题目、正确答案、解析、已有考点 ID 列表和错误时间（数据库写入时的本地时间）。只接受 knowledge_points 中已有的 ID；不存在任何自动按名称新增考点的行为。保存前先读完字典并用同一概念已有 ID，缺失考点须另调 math_create_knowledge_point。同一道题只调用一次；后续补充错因或更正字段使用 math_update_question。',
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
    description: '更新已保存的一道错题，尤其用于学生补充或更正错误解法、错因或已有考点的关联。只提供需要修改的字段；不会新建错题或考点，也不会修改最初的错误时间。传入 knowledgePoints 必须全是已有的正整数考点 ID；这些 ID 作为完整集合替换本题原关联（不是追加），重复 ID 去重，任一 ID 不存在则整次更新失败并回滚；省略则保持原考点，不影响其他题目。要新增缺失的规范考点请先调用 math_create_knowledge_point。',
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
    description: '按 ID 升序分页读取本地 math 库已有规范考点字典。每次保存或更新题目之前，先查全量：从 offset=0 开始，每次用返回的 nextOffset 继续，直到 hasMore=false；不能仅凭一页或一次搜索未命中就判断不存在。模型应判断同一概念并按已有 ID 复用，相关但不同粒度/不同方法不强行合并；只有确实缺少合适规范考点时才单独调用 math_create_knowledge_point。本工具只读，不创建或修改考点，也不提供题目或统计。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        limit: { type: 'integer', description: '每页返回多少条，1–100 的整数，默认 50。' },
        offset: { type: 'integer', description: '跳过多少条已按 ID 升序排列的记录，非负整数，默认 0。下一页用上次返回的 nextOffset。' },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          knowledgePoints: { type: 'array', items: POINT_OBJECT },
          count: { type: 'integer' },
          total: { type: 'integer' },
          nextOffset: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
          hasMore: { type: 'boolean' },
        },
        required: ['ok', 'knowledgePoints', 'count', 'total', 'nextOffset', 'hasMore'],
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.total === 0
          ? '考点字典目前为空，hasMore=false；本工具未创建考点。如确实没有合适规范考点，请单独调用 math_create_knowledge_point。'
          : `考点字典共 ${value.total} 条，本页 ${value.count} 条（按 ID 升序，仅名称和 ID；total 是字典条目数，不是题目数或统计）：\n${value.knowledgePoints.map(point => `#${point.id} ${point.name}`).join('\n')}\nhasMore=${value.hasMore}${value.hasMore ? `；下一页请传 offset=${value.nextOffset}` : '；已读完全部字典'}。`,
      }],
    },
    host: 'independent',
    async execute(args, exec) {
      if (!inMathWorkspace(exec.agent)) throw refuseOutsideWorkspace(prefix)
      return store.listKnowledgePoints(args, exec.signal)
    },
    presentCall: args => ({ card: 'generic', title: '查询本地 MySQL 考点字典', kind: 'other', rawInput: args }),
  }

  const createKnowledgePoint = {
    name: CREATE_KNOWLEDGE_POINT_TOOL,
    description: '在 knowledge_points 字典单独新增一个规范考点。仅当已读完当前字典、确认没有同一概念的已有考点（考虑同义表述与简称）时调用；如果只是已有考点的同义说法，应直接使用已有 ID。单次只创建一个名称；唯一约束下同名或排序规则等价的名称会复用已有条目，工具返回 created=false 和已有 ID，不制造重复行。不会自动把考点关联到任何题目，拿到 ID 后再用于 math_save_question 或 math_update_question。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        name: { type: 'string', description: '一个具体、简洁、规范的考点名称，例如“变限积分求导”；不能只写“高数”或把整段解析当名称。去除首尾空白后须为 1–255 字符且不能全空白。只传一个名称，不是数组。' },
      },
      required: ['name'],
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: { ok: { type: 'boolean' }, created: { type: 'boolean' }, knowledgePoint: POINT_OBJECT },
        required: ['ok', 'created', 'knowledgePoint'],
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.created
          ? `已在考点字典新建规范考点 #${value.knowledgePoint.id}：${value.knowledgePoint.name}。目前尚未关联任何题目；若用于题目请在 knowledgePoints 中传这个 ID。`
          : `考点字典已存在等价名称，未新增重复条目；请直接使用已有 ID #${value.knowledgePoint.id}（字典中的规范写作：${value.knowledgePoint.name}）。`,
      }],
    },
    host: 'independent',
    async execute(args, exec) {
      if (!inMathWorkspace(exec.agent)) throw refuseOutsideWorkspace(prefix)
      return store.createKnowledgePoint(args, exec.signal)
    },
    presentCall: args => ({ card: 'generic', title: '在本地 MySQL 新增规范考点', kind: 'other', rawInput: args }),
  }

  return Object.freeze([save, update, listKnowledgePoints, createKnowledgePoint])
}

/**
 * A live tool source for ctx.tools.include(). Visibility follows the
 * same scoped membership as the teacher prompt. Unscoped catalogs include all
 * definitions; each execution body enforces scope again.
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
