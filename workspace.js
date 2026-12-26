/**
 * Match the configured prefix literally against the workspace display title.
 * This is a case-sensitive prefix test, not a path check or a regular expression.
 */
export function matchesWorkspaceTitle(title, prefix) {
  return typeof title === 'string' && typeof prefix === 'string' && prefix.length > 0 && title.startsWith(prefix)
}

/**
 * Resolve eligibility from the live workspace registry on every prompt assembly.
 * Titles are mutable, so eligibility is never cached across model steps.
 */
export function isInMathWorkspace(session, workspaceRegistry, prefix) {
  if (session === undefined || session === null || workspaceRegistry === undefined || workspaceRegistry === null) {
    return false
  }
  return workspaceRegistry.list().some(workspace =>
    matchesWorkspaceTitle(workspace.title, prefix) && workspace.sessionIds.includes(session.id),
  )
}
