export type CurtRole = 'user' | 'assistant' | 'system' | 'tool'

export interface CurtMessage {
  role: CurtRole
  content: string
  /** Epoch SECONDS (converter-side; emit.ts converts to ms for the envelope). */
  timestamp?: number
}

export interface CurtDoc {
  title: string
  /** ISO 8601 UTC string (e.g. new Date(...).toISOString()); absent = unknown. */
  createdAt?: string
  messages: CurtMessage[]
}

export const CURT_ROLES: readonly CurtRole[] = ['user', 'assistant', 'system', 'tool']

export function isCurtRole(role: string): role is CurtRole {
  return (CURT_ROLES as readonly string[]).includes(role)
}
