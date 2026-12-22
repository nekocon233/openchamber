export class DraftSendError extends Error {
  constructor(
    readonly sessionId: string,
    readonly directory: string,
    readonly sessionCreated: boolean,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
    this.name = "DraftSendError"
  }
}

export const materializedDraftSendError = (
  materialized: { sessionId: string; directory: string | null } | null,
  directory: string | null | undefined,
  error: unknown,
): DraftSendError | null => (
  !materialized || error instanceof DraftSendError
    ? null
    : new DraftSendError(materialized.sessionId, directory ?? materialized.directory ?? "", true, error)
)
