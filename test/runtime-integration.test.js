import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as math from '../index.js'
import { SAVE_QUESTION_TOOL, UPDATE_QUESTION_TOOL, LIST_KNOWLEDGE_POINTS_TOOL, CREATE_KNOWLEDGE_POINT_TOOL } from '../question-tools.js'
import { PLAN_TOOLS, STATISTIC_TOOLS } from '../study-tools.js'

// Optional local check against the real installed Host prompt registry. It is
// not a runtime dependency of the bundle. Skip on machines without that install.
const installDir = process.env.DSH_INSTALL_DIR
const packagesDir = installDir === undefined ? undefined : join(installDir, '..')
const cordisEntry = packagesDir === undefined ? undefined : join(packagesDir, 'cordis', 'lib', 'index.js')
const promptEntry = packagesDir === undefined ? undefined : join(packagesDir, 'dsh-system-prompt', 'lib', 'index.js')
const toolsEntry = packagesDir === undefined ? undefined : join(packagesDir, 'dsh-tools', 'lib', 'index.js')
const pipelineEntry = packagesDir === undefined ? undefined : join(packagesDir, 'dsh-tools', 'lib', 'pipeline.js')
const available = cordisEntry !== undefined && existsSync(cordisEntry) && existsSync(promptEntry)
const toolsAvailable = available && existsSync(toolsEntry) && existsSync(pipelineEntry)

test('real SystemPrompt exports math only for a matching accounted workspace', { skip: !available && 'DSH installation not nearby' }, async () => {
  const { Context } = await import(pathToFileURL(cordisEntry).href)
  const { SystemPrompt, renderPrompt } = await import(pathToFileURL(promptEntry).href)

  const ctx = new Context()
  const emptyAdmission = { sections: [], complete: false, needsRebuild: false }
  const fakeProjections = {
    register: async () => ({
      stateOf: () => emptyAdmission,
      readerFor: () => () => emptyAdmission,
      dispose: async () => {},
    }),
  }
  const workspaces = [
    { title: 'mathlearning', sessionIds: ['session-in'] },
    { title: 'mathnotes', sessionIds: ['session-other-math'] },
    { title: 'writing', sessionIds: ['session-out'] },
  ]
  const registry = { list: () => workspaces }
  ctx.provide('sessionProjections', fakeProjections)
  ctx.provide('workspaceRegistry', registry)
  ctx.provide('tools', { include: () => () => {} })
  const promptFiber = await ctx.plugin(SystemPrompt, {
    includeHarnessIdentity: false,
    includeRuntimeContext: false,
  })
  const mathFiber = await ctx.plugin(math, { workspacePrefix: 'math', database: 'unused_by_this_prompt_test', password: 'fixture' })
  try {
    const read = async (id) => {
      const assembly = await ctx.systemPrompt.assemble({ session: { id }, scope: { id } })
      const block = assembly.sections.find(section => section.name === 'math:teacher-persona')
      return { assembly, block, prompt: renderPrompt(assembly) }
    }
    const active = await read('session-in')
    assert.ok(active.block)
    assert.match(active.block.text, /考研数学辅导老师/)
    assert.match(active.prompt, /考研数学辅导老师/)
    // Two different matching workspaces are both eligible.
    assert.match((await read('session-other-math')).prompt, /考研数学辅导老师/)

    for (const id of ['session-out', 'unknown']) {
      const inactive = await read(id)
      assert.equal(inactive.block?.text, '')
      assert.doesNotMatch(inactive.prompt, /考研数学辅导老师/)
    }

    workspaces[0].title = 'reading'
    assert.doesNotMatch((await read('session-in')).prompt, /考研数学辅导老师/)
    // Renaming one math workspace does not disable another eligible workspace.
    assert.match((await read('session-other-math')).prompt, /考研数学辅导老师/)
    workspaces[1].title = 'Mathnotes'
    assert.doesNotMatch((await read('session-other-math')).prompt, /考研数学辅导老师/)
    workspaces[1].title = 'mathnotes'
    assert.match((await read('session-other-math')).prompt, /考研数学辅导老师/)

    await mathFiber.dispose()
    const disabled = await read('session-other-math')
    assert.equal(disabled.block, undefined)
    assert.doesNotMatch(disabled.prompt, /考研数学辅导老师/)
  } finally {
    try { await mathFiber.dispose() } catch {}
    await promptFiber.dispose()
    await ctx.fiber.dispose()
  }
})

test('real DSH tools accept only in-workspace calls and validate schemas without a database', { skip: !toolsAvailable && 'DSH tools modules not nearby' }, async () => {
  const sdkDir = mkdtempSync(join(tmpdir(), 'math-sdk-test-'))
  const sdkPath = name => pathToFileURL(join(sdkDir, name)).href
  const entries = {
    '@deepseek-ai/dsh-tools': sdkPath('tools.mjs'),
    'mysql2/promise': sdkPath('mysql.mjs'),
  }
  // Only test-owned files are written. The load hook sees only our marker URLs
  // and hands the exact bytes to the installed Node runtime; the workspace
  // package itself is never rewritten and its runtime continues using its own
  // actual mysql2 dependency.
  const facade = f => `import * as m from ${pathToFileURL(f).href}; export default m;`
  writeFileSync(join(sdkDir, 'tools.mjs'), facade(toolsEntry))
  writeFileSync(join(sdkDir, 'mysql.mjs'), 'export default { createPool() { throw new Error("database not expected in this schema test") } }')
  const { registerHooks } = await import('node:module')
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (entries[specifier] !== undefined) return { url: entries[specifier], shortCircuit: true }
      return nextResolve(specifier, context)
    },
  })
  let ctx
  let mathFiber
  let toolsFiber
  let promptFiber
  let rootFiber
  try {
    const plugin = await import('../index.js?real-dsh-tools=' + Date.now())
    const { Context } = await import(pathToFileURL(cordisEntry).href)
    const { SystemPrompt } = await import(pathToFileURL(promptEntry).href)
    const { ToolsService } = await import(pathToFileURL(toolsEntry).href)
    const { NativeToolRegistry } = await import(pathToFileURL(pipelineEntry).href)
    ctx = new Context()
    const emptyAdmission = { sections: [], complete: false, needsRebuild: false }
    ctx.provide('sessionProjections', { register: async () => ({ stateOf: () => emptyAdmission, readerFor: () => () => emptyAdmission, dispose: async () => {} }) })
    const workspaces = [
      { title: 'mathlearning', sessionIds: ['session-in'] },
      { title: 'writing', sessionIds: ['session-out'] },
    ]
    ctx.provide('workspaceRegistry', { list: () => workspaces })
    promptFiber = await ctx.plugin(SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: false })
    toolsFiber = await ctx.plugin(ToolsService)
    const native = new NativeToolRegistry()
    rootFiber = await ctx.plugin({ name: 'math-test-native', inject: ['tools'], apply: inner => { inner.tools.setRoot(native) } })
    const config = { workspacePrefix: 'math', database: 'unused_in_schema_test', password: 'fixture' }
    mathFiber = await ctx.plugin(plugin, config)
    const inAgent = { session: { id: 'session-in' } }
    const outAgent = { session: { id: 'session-out' } }
    const ids = [
      SAVE_QUESTION_TOOL, UPDATE_QUESTION_TOOL, LIST_KNOWLEDGE_POINTS_TOOL, CREATE_KNOWLEDGE_POINT_TOOL,
      PLAN_TOOLS.create, PLAN_TOOLS.update, PLAN_TOOLS.get, PLAN_TOOLS.list,
      STATISTIC_TOOLS.record, STATISTIC_TOOLS.update, STATISTIC_TOOLS.void, STATISTIC_TOOLS.list, STATISTIC_TOOLS.summary,
    ]
    assert.deepEqual(ctx.tools.getAll(inAgent).map(d => d.name).filter(n => n.startsWith('math_')), ids)
    assert.deepEqual(ctx.tools.getAll(outAgent).map(d => d.name).filter(n => n.startsWith('math_')), [])
    // The native parameter schemas expose nullable fields as real JSON null
    // branches, not only in their prose descriptions.
    const schemaOf = name => ctx.tools.getAll(inAgent).find(d => d.name === name).parameters
    const allowsNull = property => property.oneOf?.some(branch => branch.type === 'null') === true
    const planCreateSchema = schemaOf(PLAN_TOOLS.create)
    const questionSaveSchema = schemaOf(SAVE_QUESTION_TOOL)
    assert.ok(questionSaveSchema.properties.knowledgePoints)
    assert.equal(questionSaveSchema.properties.knowledgePoints.type, 'array')
    assert.equal(questionSaveSchema.properties.knowledgePoints.items.type, 'integer')
    assert.equal(questionSaveSchema.required.includes('knowledgePoints'), true)
    assert.ok(questionSaveSchema.required.includes('knowledgePoints'))
    assert.equal(Object.hasOwn(questionSaveSchema.properties, 'knowledgePoint'), false)
    const questionUpdateSchema = schemaOf(UPDATE_QUESTION_TOOL)
    assert.ok(questionUpdateSchema.properties.knowledgePoints)
    assert.equal(questionUpdateSchema.properties.knowledgePoints.items.type, 'integer')
    assert.equal(Object.hasOwn(questionUpdateSchema.properties, 'knowledgePoint'), false)
    assert.ok(!questionUpdateSchema.required.includes('knowledgePoints'))
    const pointListSchema = schemaOf(LIST_KNOWLEDGE_POINTS_TOOL)
    assert.deepEqual(Object.keys(pointListSchema.properties).sort(), ['limit', 'offset'])
    assert.equal(Object.hasOwn(pointListSchema.properties, 'query'), false)
    const pointCreateSchema = schemaOf(CREATE_KNOWLEDGE_POINT_TOOL)
    assert.deepEqual(Object.keys(pointCreateSchema.properties), ['name'])
    assert.equal(pointCreateSchema.required.includes('name'), true)
    assert.equal(pointCreateSchema.properties.name.type, 'string')
    assert.deepEqual(Object.keys(planCreateSchema.properties).sort(), ['planContent', 'stage', 'status', 'subject', 'targetScore', 'title'])
    assert.equal(allowsNull(planCreateSchema.properties.targetScore), true)
    assert.equal(allowsNull(schemaOf(PLAN_TOOLS.update).properties.targetScore), true)
    const recordSchema = schemaOf(STATISTIC_TOOLS.record)
    assert.deepEqual(Object.keys(recordSchema.properties).sort(), ['errorReason', 'errorReasonId', 'note', 'planId', 'questionId'])
    for (const field of ['errorReason', 'errorReasonId', 'note', 'planId']) assert.equal(allowsNull(recordSchema.properties[field]), true, field)
    const updateRecordSchema = schemaOf(STATISTIC_TOOLS.update)
    assert.deepEqual(Object.keys(updateRecordSchema.properties).sort(), ['errorReason', 'errorReasonId', 'id', 'note', 'planId'])
    for (const field of ['errorReason', 'errorReasonId', 'note', 'planId']) assert.equal(allowsNull(updateRecordSchema.properties[field]), true, field)
    for (const removed of ['studyDate', 'durationSeconds', 'activityType', 'answerResult', 'startDate', 'examDate', 'dailyAvailableMinutes']) {
      for (const schema of [planCreateSchema, recordSchema, updateRecordSchema, schemaOf(STATISTIC_TOOLS.list), schemaOf(STATISTIC_TOOLS.summary)]) {
        assert.equal(Object.hasOwn(schema.properties, removed), false, removed)
      }
    }
    const assembly = await ctx.systemPrompt.assemble({ session: inAgent.session, scope: inAgent })
    assert.match(assembly.sections.find(s => s.name === 'math:teacher-persona').text, /math_save_question/)
    assert.ok(assembly.tools.some(s => s.name === 'math_save_question'))
    assert.ok(ctx.tools.get('math_save_question', outAgent) === undefined)
    const execute = async (agent, name, args) => {
      const { results } = await ctx.tools.execute({
        calls: [{ type: 'tool-call', id: 'call-' + Math.random().toString(16).slice(2), name, arguments: JSON.stringify(args) }],
        signal: new AbortController().signal,
        agent,
      })
      return results[0].result
    }
    // Hidden tools fail at the native root before reaching store code. Both
    // definitions also guard again inside execute as defense in depth.
    for (const name of ids) {
      const refused = await execute(outAgent, name, name === ids[0] ? { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: [1] } : name === ids[2] ? {} : name === ids[3] ? { name: '新规范考点' } : { id: 1, wrongAnswer: 'w', errorReason: 'r' })
      assert.equal(refused.isError, true)
      assert.match(refused.content[0].text, /unknown tool/)
      assert.doesNotMatch(refused.content[0].text, /mysql2|not expected/i)
    }
    for (const name of ids) {
      const definition = ctx.tools.get(name, outAgent) ?? native.getAll().find(entry => entry.name === name)
      assert.ok(definition)
      await assert.rejects(() => definition.execute(name === ids[0] ? { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: [1] } : name === ids[3] ? { name: '新规范考点' } : { id: 1, wrongAnswer: 'w', errorReason: 'r' }, { agent: outAgent, signal: new AbortController().signal }), /仅在名称以 math 开头的工作区/)
    }
    for (const name of ids.slice(2)) {
      const definition = ctx.tools.get(name, outAgent) ?? native.getAll().find(entry => entry.name === name)
      assert.ok(definition)
      await assert.rejects(() => definition.execute({}, { agent: outAgent, signal: new AbortController().signal }), /仅在名称以 math 开头的工作区/)
    }
    // Native DSH schema validation rejects missing, unknown, or mismatched fields.
    for (const args of [
      { question: 'q' },
      { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: [1], wrongAnswer: 'only one side' },
      { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: [1], errorReason: 'only one side' },
      { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: [1], errorTime: '2026-01-01' },
      { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoint: 'old singular field' },
      { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: 'not an array' },
      { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: '1,2' },
      { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: [] },
      { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: [1, '2'] },
      { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: [1, 2.5] },
      { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: [{ id: 1 }] },
      { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: Array.from({ length: 11 }, (_, i) => i + 1) },
      { question: 'q', correctAnswer: 'a', analysis: 'p' },
    ]) {
      const invalid = await execute(inAgent, ids[0], args)
      assert.equal(invalid.isError, true)
      assert.match(invalid.error.message, /错题参数|题目|正确答案|错误答案|不支持的字段|考点参数|knowledgePoints|1 到 10 个考点|at most|between/)
    }
    for (const args of [{ question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: [0] }, { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: [-1] }, { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: [1.5] }, { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: [4294967296] }]) {
      const invalid = await execute(inAgent, ids[0], args)
      assert.equal(invalid.isError, true)
      assert.match(invalid.content[0].text, /正整数 ID|不超过|1–4294967295|knowledgePoints/)
    }
    const invalidUpdate = await execute(inAgent, ids[1], { id: 0, analysis: 'p' })
    assert.equal(invalidUpdate.isError, true)
    assert.match(invalidUpdate.content[0].text, /id/)
    // New tools use the same native schema validation and never reach MySQL
    // when required fields are missing, unknown fields are supplied, or IDs
    // have the wrong JSON type.
    const invalidCalls = [
      [PLAN_TOOLS.create, { title: '缺少正文' }, /planContent/],
      [PLAN_TOOLS.create, { title: 'x', planContent: 'x', startDate: '2026-01-01' }, /startDate/],
      [PLAN_TOOLS.update, { id: 1, status: '完成' }, /status/],
      [PLAN_TOOLS.get, {}, /id/],
      [PLAN_TOOLS.list, { limit: '10' }, /limit/],
      [STATISTIC_TOOLS.record, {}, /questionId/],
      [STATISTIC_TOOLS.record, { questionId: 1, durationSeconds: 300 }, /durationSeconds/],
      [STATISTIC_TOOLS.update, { id: 1, errorReasonId: 1, errorReason: '不能同时提供' }, /不能同时提供/],
      [STATISTIC_TOOLS.void, { id: '1' }, /id/],
      [STATISTIC_TOOLS.list, { answerResult: '正确' }, /answerResult/],
      [STATISTIC_TOOLS.summary, { groupBy: 'activity' }, /groupBy/],
      [LIST_KNOWLEDGE_POINTS_TOOL, { query: '积分' }, /query/],
      [LIST_KNOWLEDGE_POINTS_TOOL, { id: 1 }, /id/],
      [LIST_KNOWLEDGE_POINTS_TOOL, { limit: '10' }, /limit/],
      [LIST_KNOWLEDGE_POINTS_TOOL, { offset: -1 }, /offset/],
      [LIST_KNOWLEDGE_POINTS_TOOL, { offset: 1.5 }, /offset/],
      [LIST_KNOWLEDGE_POINTS_TOOL, { limit: 0 }, /limit|minimum/],
      [LIST_KNOWLEDGE_POINTS_TOOL, { limit: 101 }, /limit|maximum/],
      [CREATE_KNOWLEDGE_POINT_TOOL, {}, /name/],
      [CREATE_KNOWLEDGE_POINT_TOOL, { name: ['一条', '两条'] }, /name|string/],
      [CREATE_KNOWLEDGE_POINT_TOOL, { name: 'x', id: 1 }, /id/],
      [CREATE_KNOWLEDGE_POINT_TOOL, { name: 123 }, /name|string/],
    ]
    for (const [name, args, pattern] of invalidCalls) {
      const invalid = await execute(inAgent, name, args)
      assert.equal(invalid.isError, true, `${name} rejects invalid args`)
      assert.match(invalid.content[0].text, pattern)
      assert.doesNotMatch(invalid.content[0].text, /MySQL|not expected/i)
    }
    // A live title change withdraws both tool visibility and tool availability.
    workspaces[0].title = 'reading'
    assert.deepEqual(ctx.tools.getAll(inAgent).filter(d => d.name.startsWith('math_')), [])
    const changed = await execute(inAgent, ids[0], { question: 'q', correctAnswer: 'a', analysis: 'p', knowledgePoints: [1] })
    assert.match(changed.content[0].text, /unknown tool|MySQL|database/i)
    workspaces[0].title = 'mathematics'
    assert.equal(ctx.tools.getAll(inAgent).filter(d => d.name.startsWith('math_')).length, 13)
    await mathFiber.dispose()
    assert.equal(ctx.tools.get('math_save_question', inAgent), undefined)
  } finally {
    try { await mathFiber?.dispose() } catch {}
    try { await rootFiber?.dispose() } catch {}
    try { await toolsFiber?.dispose() } catch {}
    try { await promptFiber?.dispose() } catch {}
    try { await ctx?.fiber.dispose() } catch {}
    hook.deregister()
    rmSync(sdkDir, { recursive: true, force: true })
  }
})
