import { buildPrompt, normalizeConfig } from './prompt.js'
import { isInMathWorkspace } from './workspace.js'
import { createQuestionStore } from './question-store.js'
import { createQuestionTools, createWorkspaceToolSource } from './question-tools.js'
import { createStudyPlanStore } from './study-plan-store.js'
import { createStudyStatisticsStore } from './study-statistics-store.js'
import { createStudyTools } from './study-tools.js'

export const name = 'math'
export const inject = ['systemPrompt', 'workspaceRegistry', 'tools']

/**
 * Register a profile-wide section whose text is resolved separately for each
 * model step. Only sessions accounted to a workspace whose current title starts
 * with workspacePrefix receive the teacher brief; every other session gets
 * empty text, which the host prompt registry omits from its effective prompt.
 * systemPrompt.section() registers its own Cordis effect on this context, so
 * disabling the bundle removes the section and retires its guidance.
 */
export function apply(ctx, rawConfig = {}) {
  const config = normalizeConfig(rawConfig)
  const teacherPrompt = buildPrompt(config)
  const store = createQuestionStore(config)
  const planStore = createStudyPlanStore(config)
  const statisticsStore = createStudyStatisticsStore(config)
  ctx.effect(() => () => store.close(), 'math: question store')
  ctx.effect(() => () => planStore.close(), 'math: study plan store')
  ctx.effect(() => () => statisticsStore.close(), 'math: study statistics store')

  const isAgentInMathWorkspace = agent =>
    isInMathWorkspace(agent?.session, ctx.workspaceRegistry, config.workspacePrefix)
  const isAllowedScope = scope => scope?.session !== undefined && isAgentInMathWorkspace(scope)
  const registrations = [
    ...createQuestionTools(store, isAgentInMathWorkspace, config.workspacePrefix),
    ...createStudyTools(planStore, statisticsStore, isAgentInMathWorkspace, config.workspacePrefix),
  ]
  ctx.effect(() => ctx.tools.include(createWorkspaceToolSource(registrations, isAllowedScope)), 'math: question tools')

  ctx.systemPrompt.section({
    name: 'math:teacher-persona',
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 1,
    text: ({ session }) => isInMathWorkspace(session, ctx.workspaceRegistry, config.workspacePrefix)
      ? teacherPrompt
      : '',
    interpolate: false,
    replacement: '考研数学教师指令已更新。仅当当前会话属于匹配设定前缀的工作区时，以下教师角色与教学要求才生效；否则此前的教师角色指令不再适用，恢复默认助手。',
    retirement: '考研数学教师模式已停用，恢复默认助手行为。',
  })
}
