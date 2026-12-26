import { describe, expect, it } from 'bun:test'

import {
  aggregateLiveSessions,
  aggregateLiveSessionStatuses,
  areSessionListsEquivalent,
  areStatusMapsEquivalent,
  findLiveSession,
  findLiveSessionStatus,
} from '../live-aggregate.ts'
import {
  deriveRecentSessions,
  RECENT_SESSION_MAX_AGE_MS,
} from '../../components/session/sidebar/recent/activitySections.ts'

const session = (id, directory, updated, extra = {}) => ({
  id,
  title: `${id}-title`,
  time: { created: updated - 1, updated, archived: undefined },
  directory,
  ...extra,
})

describe('live aggregate', () => {
  it('observes Antigravity activity changes without changing timestamps or unrelated metadata', () => {
    const unknown = session('nag_f1033b7a-88c5-4b77-bbec-6d63ec3a1188', '/a', 10, {
      parentID: 'nag_parent', metadata: { openchamber: { native: { backend: 'antigravity', activityKnown: false } } },
    })
    const known = { ...unknown, metadata: { openchamber: { native: { backend: 'antigravity', activityKnown: true } } } }
    expect(areSessionListsEquivalent([unknown], [known])).toBe(false)
    expect(areSessionListsEquivalent([known], [unknown])).toBe(false)
    expect(areSessionListsEquivalent([unknown], [structuredClone(unknown)])).toBe(true)
    expect(areSessionListsEquivalent([unknown], [{ ...unknown, metadata: { ...unknown.metadata, unrelated: 'value' } }])).toBe(true)
  })
  it('detects model identity changes without a timestamp change', () => {
    const original = session('ses-1', '/a', 10, { model: { providerID: 'openai', id: 'gpt-6-astra' } })
    const withoutModel = session('ses-1', '/a', 10)

    expect(areSessionListsEquivalent([original], [{ ...original, model: { ...original.model } }])).toBe(true)
    expect(areSessionListsEquivalent([withoutModel], [original])).toBe(false)
    expect(areSessionListsEquivalent([original], [withoutModel])).toBe(false)
    expect(areSessionListsEquivalent([original], [{ ...original, model: { ...original.model, id: 'gpt-5.6-sol' } }])).toBe(false)
    expect(areSessionListsEquivalent([original], [{ ...original, model: { ...original.model, providerID: 'custom' } }])).toBe(false)
  })

  it('detects a metadata write, which leaves the timestamp alone', () => {
    const original = session('ses-1', '/a', 10, { metadata: { openchamber: { goal: { status: 'active' } } } })

    expect(areSessionListsEquivalent([original], [{ ...original, time: { ...original.time } }])).toBe(true)
    expect(areSessionListsEquivalent([original], [{ ...original, metadata: { openchamber: { goal: { status: 'complete' } } } }])).toBe(false)
  })

  it('detects a spend change, which leaves the timestamp alone', () => {
    const tokens = { input: 100, output: 50, reasoning: 0, cache: { read: 10, write: 0 } }
    const original = session('ses-1', '/a', 10, { cost: 0.5, tokens })
    const withoutSpend = session('ses-1', '/a', 10)

    expect(areSessionListsEquivalent([original], [{ ...original, tokens: { ...tokens, cache: { ...tokens.cache } } }])).toBe(true)
    expect(areSessionListsEquivalent([withoutSpend], [original])).toBe(false)
    expect(areSessionListsEquivalent([original], [{ ...original, cost: 0.75 }])).toBe(false)
    expect(areSessionListsEquivalent([original], [{ ...original, tokens: { ...tokens, output: 80 } }])).toBe(false)
    expect(areSessionListsEquivalent([original], [{ ...original, tokens: { ...tokens, cache: { read: 20, write: 0 } } }])).toBe(false)
  })

  it('compares rebuilt session lists field by field', () => {
    const list = [session('ses-1', '/a', 10), session('ses-2', '/b', 20, { parentID: 'ses-1' })]

    expect(areSessionListsEquivalent(list, [...list])).toBe(true)
    expect(areSessionListsEquivalent(list, list.map((item) => ({ ...item, time: { ...item.time } })))).toBe(true)
    expect(areSessionListsEquivalent(list, [list[0], { ...list[1], time: { ...list[1].time, updated: 21 } }])).toBe(false)
    expect(areSessionListsEquivalent(list, [list[0], { ...list[1], title: 'renamed' }])).toBe(false)
    expect(areSessionListsEquivalent(list, [list[0], { ...list[1], parentID: undefined }])).toBe(false)
    expect(areSessionListsEquivalent(list, [list[0], { ...list[1], directory: '/c' }])).toBe(false)
    expect(areSessionListsEquivalent(list, [list[0], { ...list[1], time: { ...list[1].time, archived: 30 } }])).toBe(false)
  })

  it('prefers the freshest live session snapshot across child stores', () => {
    const states = [
      {
        session: [session('ses-1', '/a', 10, { title: 'old' })],
        session_status: {},
      },
      {
        session: [session('ses-1', '/a', 25, { title: 'new' }), session('ses-2', '/b', 20)],
        session_status: {},
      },
    ]

    const sessions = aggregateLiveSessions(states)
    expect(sessions.map((item) => `${item.id}:${item.title}`)).toEqual(['ses-1:new', 'ses-2:ses-2-title'])
    expect(findLiveSession(states, 'ses-1')?.title).toBe('new')
    expect(findLiveSession([...states].reverse(), 'ses-1')?.title).toBe('new')
    const replacement = session('ses-1', '/a', 25, { title: 'tie' })
    const last = { session: [replacement], session_status: {} }
    expect(findLiveSession([...states, last], 'ses-1')).toBe(replacement)
    last.session = []
    expect(findLiveSession([...states, last], 'ses-1')?.title).toBe('new')
  })

  it('prefers busy/retry statuses over stale idle snapshots', () => {
    const states = [
      {
        session: [],
        session_status: {
          'ses-1': { type: 'idle' },
          'ses-2': { type: 'idle' },
        },
      },
      {
        session: [],
        session_status: {
          'ses-1': { type: 'busy' },
          'ses-2': { type: 'retry', message: 'retrying' },
        },
      },
    ]

    const statuses = aggregateLiveSessionStatuses(states)
    expect(statuses['ses-1']?.type).toBe('busy')
    expect(statuses['ses-2']?.type).toBe('retry')
    expect(findLiveSessionStatus(states, 'ses-2')?.type).toBe('retry')
  })

  it('lets a fresher idle snapshot override a stale busy status', () => {
    const states = [
      {
        session: [session('ses-1', '/a', 10)],
        session_status: {
          'ses-1': { type: 'busy' },
        },
      },
      {
        session: [session('ses-1', '/a', 30)],
        session_status: {
          'ses-1': { type: 'idle' },
        },
      },
    ]

    const statuses = aggregateLiveSessionStatuses(states)
    expect(statuses['ses-1']?.type).toBe('idle')
    expect(findLiveSessionStatus(states, 'ses-1')?.type).toBe('idle')
  })

  it('detects retry metadata changes in status maps', () => {
    const retryStatus = { type: 'retry', message: 'retrying|server|message', attempt: 1, next: 100 }

    expect(areStatusMapsEquivalent(
      { 'ses-1': retryStatus },
      { 'ses-1': { ...retryStatus } },
    )).toBe(true)

    expect(areStatusMapsEquivalent(
      { 'ses-1': retryStatus },
      { 'ses-1': { ...retryStatus, attempt: 2, next: 200 } },
    )).toBe(false)
  })

  it('derives recent sessions from the 48h window, excluding archived/subtasks', () => {
    const now = 1_000_000_000
    const sessions = [
      session('ses-1', '/a', now - 1_000),
      session('ses-2', '/b', now - 500),
      session('ses-3', '/c', now - 10, { time: { created: now - 11, updated: now - 10, archived: now - 5 } }),
      session('ses-4', '/d', now - 200, { parentID: 'ses-parent' }),
      session('ses-5', '/e', now - RECENT_SESSION_MAX_AGE_MS - 1),
    ]

    const recent = deriveRecentSessions(sessions, new Set(), now)

    // ses-3 archived, ses-4 subtask, ses-5 older than 48h -> excluded; caller owns ordering.
    expect(recent.map((item) => item.id)).toEqual(['ses-1', 'ses-2'])
  })

  it('admits currently active root sessions outside the metadata window', () => {
    const now = 1_000_000_000
    const sessions = [
      session('ses-recent', '/a', now - 100),
      session('ses-active', '/b', now - RECENT_SESSION_MAX_AGE_MS - 1),
      session('ses-old', '/c', now - RECENT_SESSION_MAX_AGE_MS - 2),
    ]

    const recent = deriveRecentSessions(sessions, new Set(['ses-active']), now)

    expect(recent.map((item) => item.id)).toEqual(['ses-recent', 'ses-active'])
  })

  it('excludes archived and child sessions even when they are active', () => {
    const now = 1_000_000_000
    const sessions = [
      session('ses-archived', '/a', now - 10, {
        time: { created: now - 20, updated: now - 10, archived: now - 5 },
      }),
      session('ses-child', '/b', now - 10, { parentID: 'ses-parent' }),
    ]

    const recent = deriveRecentSessions(
      sessions,
      new Set(['ses-archived', 'ses-child']),
      now,
    )

    expect(recent).toEqual([])
  })
})
