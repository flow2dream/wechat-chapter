export const workflowStates = [
  'created', 'planning', 'collecting', 'drafting', 'validating',
  'awaiting_approval', 'draft_ready', 'scheduled', 'publishing', 'reconciling',
  'succeeded', 'failed', 'cancelled', 'expired', 'unknown',
];

const transitions = {
  created: ['planning', 'cancelled'],
  planning: ['collecting', 'drafting', 'failed', 'cancelled'],
  collecting: ['drafting', 'failed', 'cancelled'],
  drafting: ['validating', 'failed', 'cancelled'],
  validating: ['awaiting_approval', 'draft_ready', 'failed', 'cancelled'],
  draft_ready: [],
  awaiting_approval: ['scheduled', 'publishing', 'cancelled'],
  scheduled: ['publishing', 'cancelled', 'expired'],
  publishing: ['reconciling', 'succeeded', 'failed', 'unknown'],
  reconciling: ['succeeded', 'failed', 'unknown'],
  unknown: ['reconciling', 'failed', 'cancelled'],
  succeeded: [], failed: [], cancelled: [], expired: [],
};

export function canTransition(from, to) {
  return transitions[from]?.includes(to) ?? false;
}

export function transitionWorkflow(workflow, nextState, now = new Date().toISOString()) {
  if (!canTransition(workflow.status, nextState)) {
    throw new Error(`Invalid workflow transition: ${workflow.status} -> ${nextState}`);
  }
  return { ...workflow, status: nextState, updatedAt: now };
}

export function normalizeTopic(topic) {
  return {
    ...topic,
    score: Math.max(0, Math.min(100, Number(topic.score) || 0)),
    sources: Array.isArray(topic.sources) ? topic.sources : [],
    tags: Array.isArray(topic.tags) ? topic.tags : [],
  };
}
