import type { BoardCore } from "./core";
import { ConnectionNotFoundError, ConnectionValidationError, NodeNotFoundError } from "./errors";

/** A directed relationship between two nodes, stored flat in `metadata.connections` (ADR 0017). */
export type BoardConnection = { id: string; source: string; target: string; kind?: string };
export type BoardConnectionCreateInput = { source: string; target: string; id?: string; kind?: string };

/** The metadata key that holds connections. Reserved by the SDK (ADR 0017). */
export const CONNECTIONS_METADATA_KEY = "connections";

const isConnection = (value: unknown): value is BoardConnection =>
  !!value && typeof value === "object" && !Array.isArray(value) &&
  typeof (value as BoardConnection).id === "string" &&
  typeof (value as BoardConnection).source === "string" &&
  typeof (value as BoardConnection).target === "string" &&
  ((value as BoardConnection).kind === undefined || typeof (value as BoardConnection).kind === "string");

/**
 * Reads connections from document metadata without validating endpoints.
 * Malformed entries are skipped, never thrown.
 */
export function readConnections(metadata: Record<string, unknown> | undefined): BoardConnection[] {
  const values = metadata?.[CONNECTIONS_METADATA_KEY];
  return Array.isArray(values)
    ? values.filter(isConnection).map(({ id, source, target, kind }) =>
        kind === undefined ? { id, source, target } : { id, source, target, kind },
      )
    : [];
}

/**
 * Connections as first-class document data (ADR 0017). Every write goes
 * through `document.patchMetadata`, so it joins the active transaction,
 * undo history and change events. Removing a node removes its connections.
 */
export class BoardConnectionsController {
  constructor(
    private readonly core: BoardCore,
    private readonly createId: (context?: { kind: "connection"; source: string; target: string }) => string,
  ) {}

  /** Connections whose endpoints both exist. */
  list(): BoardConnection[] {
    const nodes = new Set(this.core.nodes.list().map((node) => node.id));
    return this.raw().filter((edge) => nodes.has(edge.source) && nodes.has(edge.target));
  }

  get(id: string): BoardConnection | undefined {
    return this.list().find((edge) => edge.id === id);
  }

  incoming(nodeId: string): BoardConnection[] {
    return this.list().filter((edge) => edge.target === nodeId);
  }

  outgoing(nodeId: string): BoardConnection[] {
    return this.list().filter((edge) => edge.source === nodeId);
  }

  /**
   * Creates a connection. Both endpoints must exist and differ; an existing
   * connection with the same direction is returned instead of a duplicate.
   */
  create(input: BoardConnectionCreateInput): BoardConnection {
    const { source, target } = input;
    if (typeof source !== "string" || typeof target !== "string") {
      throw new ConnectionValidationError("Connection source and target must be node ids");
    }
    if (source === target) throw new ConnectionValidationError(`A connection cannot link node ${source} to itself`);
    if (!this.core.nodes.get(source)) throw new NodeNotFoundError(source);
    if (!this.core.nodes.get(target)) throw new NodeNotFoundError(target);
    const current = this.raw();
    const existing = current.find((edge) => edge.source === source && edge.target === target);
    if (existing) return { ...existing };
    if (input.kind !== undefined && (typeof input.kind !== "string" || !input.kind.trim())) {
      throw new ConnectionValidationError("Connection kind must be a non-empty string");
    }
    const id = input.id ?? this.createId({ kind: "connection", source, target });
    if (current.some((edge) => edge.id === id)) throw new ConnectionValidationError(`Connection id already exists: ${id}`);
    const edge: BoardConnection = input.kind === undefined ? { id, source, target } : { id, source, target, kind: input.kind };
    this.write([...current, edge]);
    return { ...edge };
  }

  remove(id: string): BoardConnection {
    const current = this.raw();
    const edge = current.find((item) => item.id === id);
    if (!edge) throw new ConnectionNotFoundError(id);
    this.write(current.filter((item) => item.id !== id));
    return { ...edge };
  }

  private raw(): BoardConnection[] {
    return readConnections(this.core.document.getMetadata());
  }

  private write(connections: BoardConnection[]): void {
    this.core.document.patchMetadata({ [CONNECTIONS_METADATA_KEY]: connections });
  }
}
