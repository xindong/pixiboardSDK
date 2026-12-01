export type CapabilityErrorCode =
  | "NODE_NOT_FOUND" | "NODE_TYPE_NOT_REGISTERED" | "NODE_VALIDATION" | "CONNECTION_NOT_FOUND"
  | "DOCUMENT_VALIDATION" | "TRANSACTION_CONFLICT"
  | "ASSET_UNAVAILABLE" | "PERMISSION_DENIED" | "BOARD_DESTROYED"
  | "ABORTED" | "CAPABILITY_UNAVAILABLE" | "INVALID_INPUT" | "INTERNAL_ERROR";

/**
 * Identifies a CapabilityError across duplicate copies of this class. The
 * published packages externalize their dependencies, but `pixiboardjs` inlines
 * capabilities into its own bundle, so an error thrown by a board and an error
 * class imported from `@pixi-board/capabilities` are not the same constructor.
 * Use isCapabilityError() rather than instanceof at those boundaries.
 */
const CAPABILITY_ERROR_BRAND = "@pixi-board/capabilities:CapabilityError";

export class CapabilityError extends Error {
  readonly name = "CapabilityError";
  readonly brand = CAPABILITY_ERROR_BRAND;
  readonly code: CapabilityErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;
  constructor(code: CapabilityErrorCode, message: string, details?: Readonly<Record<string, unknown>>) { super(message); this.code = code; this.details = details; }
}

/** instanceof, plus a brand check that survives a second copy of the class. */
export function isCapabilityError(value: unknown): value is CapabilityError {
  return value instanceof CapabilityError ||
    (value instanceof Error && (value as { brand?: unknown }).brand === CAPABILITY_ERROR_BRAND);
}

export class CapabilityUnavailableError extends CapabilityError {
  readonly capability: string;
  constructor(capability: string) { super("CAPABILITY_UNAVAILABLE", `Capability unavailable: ${capability}`, { capability }); this.capability = capability; }
}

export class AssetUnavailableError extends CapabilityError {
  constructor(assetId: string, variant?: string) { super("ASSET_UNAVAILABLE", `Asset unavailable: ${assetId}${variant ? ` (${variant})` : ""}`, { assetId, variant }); }
}

export class PermissionDeniedError extends CapabilityError {
  constructor(message = "Permission denied", details?: Readonly<Record<string, unknown>>) { super("PERMISSION_DENIED", message, details); }
}

export class BoardDestroyedError extends CapabilityError {
  constructor(message = "Board has been destroyed") { super("BOARD_DESTROYED", message); }
}

export function mapCoreError(error: unknown): CapabilityError {
  if (isCapabilityError(error)) return error;
  const { NodeNotFoundError, NodeTypeNotRegisteredError, NodeValidationError, DocumentValidationError, TransactionConflictError, ConnectionNotFoundError, ConnectionValidationError } = coreErrors;
  const message = error instanceof Error ? error.message : String(error);
  const code: CapabilityErrorCode = error instanceof NodeNotFoundError ? "NODE_NOT_FOUND"
    : error instanceof NodeTypeNotRegisteredError ? "NODE_TYPE_NOT_REGISTERED"
    : error instanceof ConnectionNotFoundError ? "CONNECTION_NOT_FOUND"
    : error instanceof ConnectionValidationError ? "INVALID_INPUT"
    : error instanceof NodeValidationError ? "NODE_VALIDATION"
    : error instanceof DocumentValidationError ? "DOCUMENT_VALIDATION"
    : error instanceof TransactionConflictError ? "TRANSACTION_CONFLICT"
    : error instanceof RangeError ? "INVALID_INPUT"
    : error instanceof AssetUnavailableError ? "ASSET_UNAVAILABLE"
    : error instanceof PermissionDeniedError ? "PERMISSION_DENIED"
    : error instanceof BoardDestroyedError ? "BOARD_DESTROYED"
    : error instanceof Error && error.name === "AssetUnavailableError" ? "ASSET_UNAVAILABLE"
    : error instanceof Error && error.name === "PermissionDeniedError" ? "PERMISSION_DENIED"
    : error instanceof Error && error.name === "BoardDestroyedError" ? "BOARD_DESTROYED"
    : "INTERNAL_ERROR";
  // Facts that let a caller (or an agent) correct the input without guessing.
  const details = error instanceof NodeTypeNotRegisteredError && error.available ? { available: [...error.available] } : undefined;
  return new CapabilityError(code, message, details);
}

import * as coreErrors from "@pixi-board/core";

export function aborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new CapabilityError("ABORTED", "The capability request was aborted");
}
