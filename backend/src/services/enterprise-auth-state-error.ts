/** Durable enterprise authentication state is required but unavailable. */
export class EnterpriseAuthStateUnavailableError extends Error {
  readonly code = "auth_state_unavailable";

  constructor(message = "Enterprise authentication state is unavailable") {
    super(message);
    this.name = "EnterpriseAuthStateUnavailableError";
  }
}
