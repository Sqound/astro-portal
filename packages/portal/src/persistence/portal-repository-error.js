/** A package-level error that route adapters map to the v1 error envelope. */
export class PortalRepositoryError extends Error {
  constructor(code, message, { status = 400, ...details } = {}) {
    super(message);
    this.name = "PortalRepositoryError";
    this.code = code;
    this.status = status;
    Object.assign(this, details);
  }
}
